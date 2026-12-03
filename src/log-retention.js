'use strict';

const { ImapFlow } = require('imapflow');
const { decryptMailboxPassword } = require('./mailbox-crypto');

const activePolicies = new Set();
const UNITS = new Set(['day', 'week', 'month', 'year']);

function validatePolicy(input) {
  const name = String(input.name || '').trim().slice(0, 120);
  const ageValue = Number(input.age_value);
  const ageUnit = String(input.age_unit || '').toLowerCase();
  const captureStatus = String(input.capture_status || 'either');
  const mailboxIds = [...new Set((Array.isArray(input.mailbox_ids) ? input.mailbox_ids : [input.mailbox_ids])
    .map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!name) throw new Error('Enter a policy name.');
  if (!Number.isInteger(ageValue) || ageValue < 1 || ageValue > 3650) throw new Error('Age must be between 1 and 3650.');
  if (!UNITS.has(ageUnit)) throw new Error('Select a valid age unit.');
  if (!['captured', 'not_captured', 'either'].includes(captureStatus)) throw new Error('Select a valid capture status.');
  const scopeAllMailboxes = ['1','true','all'].includes(String(input.scope_all_mailboxes || '').toLowerCase());
  if (!scopeAllMailboxes && !mailboxIds.length) throw new Error('Select at least one mailbox.');
  return { name, ageValue, ageUnit, captureStatus, mailboxIds, scopeAllMailboxes };
}

async function createClient(inbox) {
  const client = new ImapFlow({
    host: inbox.imap_host, port: Number(inbox.imap_port),
    secure: (inbox.encryption || 'tls') === 'tls',
    doSTARTTLS: inbox.encryption === 'starttls',
    auth: { user: inbox.username, pass: decryptMailboxPassword(inbox.password_ciphertext) },
    logger: false, connectionTimeout: 15000, greetingTimeout: 10000,
    socketTimeout: 30000, tls: { rejectUnauthorized: true }
  });
  await client.connect();
  return client;
}

function cutoffSql(unit) {
  const sqlUnit = { day: 'DAY', week: 'WEEK', month: 'MONTH', year: 'YEAR' }[unit];
  if (!sqlUnit) throw new Error('Unsupported retention unit.');
  return sqlUnit;
}

async function getPolicy(db, policyId) {
  const [rows] = await db.execute('SELECT * FROM bounce_retention_policies WHERE id=? LIMIT 1', [policyId]);
  if (!rows.length) throw new Error('Retention policy not found.');
  const [mailboxes] = rows[0].scope_all_mailboxes
    ? await db.execute('SELECT * FROM bounce_inboxes WHERE is_enabled=1 ORDER BY id')
    : await db.execute(
      'SELECT i.* FROM bounce_retention_policy_mailboxes pm JOIN bounce_inboxes i ON i.id=pm.inbox_id WHERE pm.policy_id=? AND i.is_enabled=1 ORDER BY i.id',
      [policyId]
    );
  return { ...rows[0], mailboxes };
}

async function findCandidates(db, policy) {
  const unit = cutoffSql(policy.age_unit);
  const captureClause = policy.capture_status === 'captured' ? 'AND b.id IS NOT NULL'
    : policy.capture_status === 'not_captured' ? 'AND b.id IS NULL' : '';
  const ids = policy.mailboxes.map(m => Number(m.id));
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await db.execute(
    'SELECT p.id AS processing_id,p.inbox_id,p.uid_validity,p.message_uid,p.received_at,p.processing_status,p.source_deleted_at,' +
    'i.name AS mailbox_name,i.email_address,i.imap_host,i.imap_port,i.encryption,i.username,i.password_ciphertext,' +
    'b.id AS bounce_log_id,b.recipient_email,b.smtp_code,b.enhanced_code,b.classification,b.diagnostic,b.parser_result,b.classifier_result ' +
    'FROM bounce_processing p JOIN bounce_inboxes i ON i.id=p.inbox_id LEFT JOIN bounce_logs b ON b.processing_id=p.id ' +
    'WHERE p.inbox_id IN (' + placeholders + ') AND p.received_at IS NOT NULL AND p.received_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? ' + unit + ') ' +
    'AND p.processing_status IN (\'processed\',\'ignored\') ' + captureClause +
    ' ORDER BY p.inbox_id,p.received_at,p.id LIMIT 500',
    [...ids, Number(policy.age_value)]
  );
  return rows;
}

async function hydrateMissingDates(db, policy) {
  for (const inbox of policy.mailboxes) {
    const client = await createClient(inbox);
    try {
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const [pending] = await db.execute(
          'SELECT id,message_uid FROM bounce_processing WHERE inbox_id=? AND uid_validity=? AND received_at IS NULL AND source_deleted_at IS NULL AND processing_status IN (\'processed\',\'ignored\') ORDER BY message_uid LIMIT 500',
          [inbox.id, String(client.mailbox.uidValidity)]
        );
        for (const row of pending) {
          const message = await client.fetchOne(Number(row.message_uid), { uid: true, internalDate: true }, { uid: true });
          if (message && message.internalDate instanceof Date && !Number.isNaN(message.internalDate.getTime())) {
            await db.execute('UPDATE bounce_processing SET received_at=COALESCE(received_at,?) WHERE id=?', [message.internalDate,row.id]);
          }
        }
      } finally { lock.release(); }
    } finally { if (client.usable) await client.logout().catch(() => {}); }
  }
}

async function previewPolicy(db, policyId) {
  const policy = await getPolicy(db, policyId);
  await hydrateMissingDates(db, policy);
  const candidates = await findCandidates(db, policy);
  return {
    policy: { id: policy.id, name: policy.name, enabled: Boolean(policy.is_enabled), scopeAllMailboxes: Boolean(policy.scope_all_mailboxes), ageValue: policy.age_value, ageUnit: policy.age_unit, captureStatus: policy.capture_status },
    candidates: candidates.length,
    sourceMessagesPending: candidates.filter(row => !row.source_deleted_at).length,
    databaseRecordsPending: candidates.filter(row => row.bounce_log_id).length,
    items: candidates.map(row => ({
      mailbox: row.mailbox_name, email: row.email_address, uid: Number(row.message_uid),
      receivedAt: row.received_at, captureStatus: row.bounce_log_id ? 'captured' : 'not captured',
      bounceRecordId: row.bounce_log_id || null, sourceDeleted: Boolean(row.source_deleted_at)
    }))
  };
}

async function executePolicy(db, policyId, triggerType = 'scheduled') {
  if (activePolicies.has(Number(policyId))) return { status: 'skipped_locked' };
  activePolicies.add(Number(policyId));
  let runId, lockConnection;
  const summary = { status: 'running', candidates: 0, sourceDeleted: 0, databaseDeleted: 0, failed: 0 };
  try {
    lockConnection = await db.getConnection();
    const lockName = 'bounce_retention_' + Number(policyId);
    const [lockRows] = await lockConnection.execute('SELECT GET_LOCK(?, 0) AS acquired', [lockName]);
    if (Number(lockRows[0].acquired) !== 1) { lockConnection.release(); lockConnection = null; return { status: 'skipped_locked' }; }
    const policy = await getPolicy(db, policyId);
    if (!policy.is_enabled && triggerType !== 'manual') throw new Error('Retention policy is disabled.');
    const [run] = await db.execute(
      'INSERT INTO bounce_retention_runs (policy_id,trigger_type,status,started_at) VALUES (?,?,?,UTC_TIMESTAMP())',
      [policyId, triggerType, 'running']
    );
    runId = run.insertId;
    await hydrateMissingDates(db, policy);
    const candidates = await findCandidates(db, policy);
    summary.candidates = candidates.length;
    const groups = new Map();
    for (const item of candidates) {
      if (!groups.has(Number(item.inbox_id))) groups.set(Number(item.inbox_id), []);
      groups.get(Number(item.inbox_id)).push(item);
    }
    for (const items of groups.values()) {
      let client, lock, connectionFailure = null;
      try {
        client = await createClient(items[0]);
        lock = await client.getMailboxLock('INBOX');
        if (String(client.mailbox.uidValidity) !== String(items[0].uid_validity)) throw new Error('UIDVALIDITY changed; source deletion refused.');
        if (!client.capabilities || !client.capabilities.has('UIDPLUS')) throw new Error('Server does not support UIDPLUS; safe UID-specific expunge unavailable.');
      } catch (error) { connectionFailure = error; }
      for (const item of items) {
        let sourceStatus = 'pending';
        let databaseStatus = item.bounce_log_id ? 'pending' : 'not_applicable';
        try {
          if (connectionFailure) throw connectionFailure;
          if (String(client.mailbox.uidValidity) !== String(item.uid_validity)) throw new Error('UIDVALIDITY changed during cleanup; source deletion refused.');
          const exists = await client.search({ uid: Number(item.message_uid) }, { uid: true });
          if (exists.includes(Number(item.message_uid))) {
            const deleted = await client.messageDelete(Number(item.message_uid), { uid: true });
            if (!deleted) throw new Error('IMAP server did not confirm UID-specific deletion.');
            summary.sourceDeleted++;
            sourceStatus = 'deleted';
          } else sourceStatus = 'already_absent';

          const connection = await db.getConnection();
          try {
            await connection.beginTransaction();
            if (item.bounce_log_id) {
              const [current] = await connection.execute('SELECT id FROM bounce_logs WHERE id=? AND processing_id=? FOR UPDATE', [item.bounce_log_id, item.processing_id]);
              if (current.length) {
                await connection.execute('DELETE FROM bounce_logs WHERE id=?', [item.bounce_log_id]);
                summary.databaseDeleted++;
                databaseStatus = 'deleted';
              } else databaseStatus = 'already_deleted';
            }
            await connection.execute('UPDATE bounce_processing SET source_deleted_at=COALESCE(source_deleted_at,UTC_TIMESTAMP()) WHERE id=?', [item.processing_id]);
            await connection.execute(
              'INSERT INTO bounce_retention_audit (run_id,policy_id,inbox_id,processing_id,message_uid,uid_validity,received_at,capture_status,source_delete_status,database_delete_status,source_bounce_snapshot,detail) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
              [runId,policyId,item.inbox_id,item.processing_id,item.message_uid,item.uid_validity,item.received_at,item.bounce_log_id?'captured':'not_captured',sourceStatus,databaseStatus,
                item.bounce_log_id ? JSON.stringify({ id:item.bounce_log_id,recipient:item.recipient_email,smtp:item.smtp_code,enhanced:item.enhanced_code,classification:item.classification,diagnostic:item.diagnostic,parser:item.parser_result,classifier:item.classifier_result }) : null,null]
            );
            await connection.commit();
          } catch (error) { await connection.rollback(); throw error; }
          finally { connection.release(); }
        } catch (error) {
          summary.failed++;
          const detail = String(error.message || 'Retention item failed').slice(0,1000);
          await db.execute(
            'INSERT INTO bounce_retention_audit (run_id,policy_id,inbox_id,processing_id,message_uid,uid_validity,received_at,capture_status,source_delete_status,database_delete_status,detail) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            [runId,policyId,item.inbox_id,item.processing_id,item.message_uid,item.uid_validity,item.received_at,item.bounce_log_id?'captured':'not_captured',sourceStatus,'failed',detail]
          ).catch(() => {});
        }
      }
      if (lock) lock.release();
      if (client && client.usable) await client.logout().catch(() => {});
    }
    summary.status = summary.failed ? 'completed_with_errors' : 'completed';
    await db.execute(
      'UPDATE bounce_retention_runs SET status=?,candidates=?,source_deleted=?,database_deleted=?,failed=?,finished_at=UTC_TIMESTAMP() WHERE id=?',
      [summary.status,summary.candidates,summary.sourceDeleted,summary.databaseDeleted,summary.failed,runId]
    );
    return { ...summary, runId };
  } catch (error) {
    summary.status = 'failed';
    await db.execute('UPDATE bounce_retention_runs SET status=?,finished_at=UTC_TIMESTAMP(),error_message=? WHERE id=?',
      [summary.status,String(error.message||'Retention run failed').slice(0,2000),runId]).catch(() => {});
    throw error;
  } finally {
    if (lockConnection) {
      await lockConnection.execute('SELECT RELEASE_LOCK(?)', ['bounce_retention_' + Number(policyId)]).catch(() => {});
      lockConnection.release();
    }
    activePolicies.delete(Number(policyId));
  }
}

module.exports = { validatePolicy, previewPolicy, executePolicy, getPolicy, findCandidates, hydrateMissingDates };
