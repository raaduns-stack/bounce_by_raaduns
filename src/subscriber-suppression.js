'use strict';

const crypto = require('crypto');
const mysql = require('mysql2/promise');

function integrationKey() {
  const raw = process.env.REMOTE_DB_ENCRYPTION_KEY || '';
  if (raw.length < 32) throw new Error('Remote database encryption key is not configured.');
  return crypto.createHash('sha256').update(raw).digest();
}

function decryptIntegrationConfig(envelope) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', integrationKey(), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64')),
    decipher.final()
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}

async function getRemoteConfig() {
  const db = require('./database');
  const [rows] = await db.execute(
    "SELECT setting_value FROM app_settings WHERE setting_key = 'subscriber_database' LIMIT 1"
  );
  if (!rows.length) return null;
  const envelope = typeof rows[0].setting_value === 'string'
    ? JSON.parse(rows[0].setting_value)
    : rows[0].setting_value;
  return decryptIntegrationConfig(envelope);
}

async function inspectSubscriberSchema(connection) {
  const [columns] = await connection.execute(
    'SELECT COLUMN_NAME, DATA_TYPE, COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    ['clients']
  );
  const byName = new Map(columns.map(row => [row.COLUMN_NAME, row]));
  const missing = ['id', 'email', 'email_status'].filter(name => !byName.has(name));
  if (byName.has('id') && byName.get('id').COLUMN_KEY !== 'PRI') missing.push('clients.id primary key');
  if (byName.has('id') && !['int', 'bigint'].includes(String(byName.get('id').DATA_TYPE).toLowerCase())) missing.push('clients.id integer column');
  if (byName.has('email') && !['varchar', 'char'].includes(String(byName.get('email').DATA_TYPE).toLowerCase())) missing.push('clients.email character column');
  if (byName.has('email_status') && !['varchar', 'char', 'enum'].includes(String(byName.get('email_status').DATA_TYPE).toLowerCase())) missing.push('clients.email_status character/status column');
  if (missing.length) return { valid: false, missing };
  const [indexes] = await connection.execute(
    'SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0 GROUP BY INDEX_NAME HAVING COUNT(*) = 1 AND SUM(COLUMN_NAME = ?) = 1',
    ['clients', 'email']
  );
  if (!indexes.length) missing.push('single-column unique index on clients.email');
  return { valid: missing.length === 0, missing };
}

async function openRemoteConnection() {
  const config = await getRemoteConfig();
  if (!config) return null;
  return mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectTimeout: 8000,
    ssl: config.ssl ? { rejectUnauthorized: true } : undefined
  });
}

async function inspectSavedSubscriberDatabase() {
  const connection = await openRemoteConnection();
  if (!connection) return { status: 'not_configured' };
  try {
    const schema = await inspectSubscriberSchema(connection);
    return schema.valid
      ? { status: 'verified', schema }
      : { status: 'schema_mismatch', schema };
  } finally {
    await connection.end();
  }
}

async function setLocalOutcome(db, bounceLogId, status, subscriberId, previousStatus, error = null) {
  await db.execute(
    'UPDATE bounce_logs SET suppression_status = ?, subscriber_id = ?, subscriber_previous_status = ?, suppression_checked_at = NOW(), suppression_error = ? WHERE id = ?',
    [status, subscriberId, previousStatus, error, bounceLogId]
  );
}

async function evaluateSubscriberSuppression({ bounceLogId, recipient, eligible }) {
  const db = require('./database');
  if (!eligible || !recipient) {
    await setLocalOutcome(db, bounceLogId, 'not_eligible', null, null);
    return { status: 'not_eligible' };
  }

  let connection;
  let subscriberId = null;
  let previousStatus = null;
  try {
    connection = await openRemoteConnection();
    if (!connection) {
      await setLocalOutcome(db, bounceLogId, 'not_configured', null, null);
      return { status: 'not_configured' };
    }

    const schema = await inspectSubscriberSchema(connection);
    if (!schema.valid) {
      const detail = 'Subscriber schema verification failed: ' + schema.missing.join(', ');
      await setLocalOutcome(db, bounceLogId, 'schema_mismatch', null, null, detail);
      return { status: 'schema_mismatch' };
    }

    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT id, email, email_status FROM clients WHERE email = ? LIMIT 2 FOR UPDATE',
      [recipient]
    );
    if (rows.length !== 1) {
      await connection.rollback();
      const status = rows.length ? 'ambiguous_match' : 'subscriber_not_found';
      await setLocalOutcome(db, bounceLogId, status, null, null);
      return { status };
    }
    if (String(rows[0].email || '').trim().toLowerCase() !== recipient) {
      await connection.rollback();
      await setLocalOutcome(db, bounceLogId, 'normalized_address_mismatch', null, null);
      return { status: 'normalized_address_mismatch' };
    }

    subscriberId = rows[0].id;
    previousStatus = rows[0].email_status;
    if (previousStatus !== 'valid') {
      await connection.rollback();
      await setLocalOutcome(db, bounceLogId, 'status_not_valid', subscriberId, previousStatus);
      return { status: 'status_not_valid', subscriberId };
    }

    const [updated] = await connection.execute(
      "UPDATE clients SET email_status = 'bounce' WHERE id = ? AND email = ? AND email_status = 'valid'",
      [subscriberId, recipient]
    );
    if (updated.affectedRows !== 1) {
      await connection.rollback();
      await setLocalOutcome(db, bounceLogId, 'status_not_valid', subscriberId, previousStatus);
      return { status: 'status_not_valid', subscriberId };
    }
    await connection.commit();

    // Remote commit is authoritative. Local records are idempotent and retain the originating event.
    const local = await db.getConnection();
    try {
      await local.beginTransaction();
      await local.execute(
        "INSERT INTO bounce_suppressions (email_address, reason, source_bounce_id, is_active, suppressed_at) VALUES (?, ?, ?, 1, NOW()) ON DUPLICATE KEY UPDATE is_active = 1, reason = VALUES(reason), source_bounce_id = COALESCE(source_bounce_id, VALUES(source_bounce_id)), reinstated_at = NULL, reinstated_by = NULL",
        [recipient, 'Confirmed permanent recipient-address failure: ' + recipient, bounceLogId]
      );
      await local.execute(
        'UPDATE bounce_logs SET suppression_status = ?, subscriber_id = ?, subscriber_previous_status = ?, suppression_checked_at = NOW(), suppression_error = NULL WHERE id = ?',
        ['suppressed', subscriberId, previousStatus, bounceLogId]
      );
      await local.execute(
        'INSERT INTO audit_logs (action, details) VALUES (?, ?)',
        ['subscriber.suppression_applied', JSON.stringify({ bounceLogId, subscriberId, recipient, previousStatus: 'valid', newStatus: 'bounce' })]
      );
      await local.commit();
    } catch (localError) {
      await local.rollback();
      throw new Error('Subscriber status updated; local suppression audit requires reconciliation: ' + String(localError.message || 'local persistence failed').slice(0, 500));
    } finally {
      local.release();
    }
    return { status: 'suppressed', subscriberId };
  } catch (error) {
    const message = String(error.message || 'Subscriber suppression failed').slice(0, 4000);
    await setLocalOutcome(db, bounceLogId, 'apply_failed', subscriberId, previousStatus, message).catch(() => {});
    return { status: 'apply_failed', subscriberId };
  } finally {
    if (connection) await connection.end().catch(() => {});
  }
}

async function applyPendingSuppressions({ limit = 100 } = {}) {
  const db = require('./database');
  const boundedLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const [rows] = await db.execute(
    "SELECT id, recipient_email FROM bounce_logs WHERE suppression_status = 'dry_run_eligible' AND suppression_eligible = 1 AND recipient_email IS NOT NULL ORDER BY id ASC LIMIT ?",
    [boundedLimit]
  );
  const results = [];
  for (const row of rows) {
    results.push({ bounceLogId: row.id, ...(await evaluateSubscriberSuppression({
      bounceLogId: row.id, recipient: String(row.recipient_email).trim().toLowerCase(), eligible: true
    })) });
  }
  return results;
}

module.exports = {
  inspectSavedSubscriberDatabase, inspectSubscriberSchema,
  evaluateSubscriberSuppression, applyPendingSuppressions
};
