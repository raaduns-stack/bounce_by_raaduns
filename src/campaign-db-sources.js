'use strict';

const express = require('express');
const mysql = require('mysql2/promise');
const crypto = require('node:crypto');

function key() {
  const value = process.env.CAMPAIGN_SOURCE_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('CAMPAIGN_SOURCE_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.');
  return Buffer.from(value, 'hex');
}
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { v: 1, alg: 'A256GCM', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function decrypt(value) {
  const envelope = typeof value === 'string' ? JSON.parse(value) : value;
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'A256GCM') throw new Error('Unsupported campaign source credential envelope.');
  const iv = Buffer.from(envelope.iv || '', 'base64');
  const tag = Buffer.from(envelope.tag || '', 'base64');
  const data = Buffer.from(envelope.data || '', 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid campaign source credential envelope.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
function validateConfig(body) {
  const name = String(body.name || '').trim();
  const host = String(body.host || '').trim();
  const database = String(body.database || '').trim();
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const port = Number(body.port || 3306);
  const schemaAllowlist = [...new Set((Array.isArray(body.schemaAllowlist) ? body.schemaAllowlist : String(body.schemaAllowlist || '').split(',')).map(x => String(x).trim()).filter(Boolean))];
  const tableAllowlist = [...new Set((Array.isArray(body.tableAllowlist) ? body.tableAllowlist : String(body.tableAllowlist || '').split(',')).map(x => String(x).trim()).filter(Boolean))];
  if (!name || name.length > 160) throw new Error('Source name is required and must be 160 characters or fewer.');
  if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host) || host.startsWith('.') || host.endsWith('.')) throw new Error('Enter a valid database hostname or IP address.');
  if (!/^[a-zA-Z0-9_$-]{1,64}$/.test(database)) throw new Error('Enter a valid database/schema name.');
  if (!/^[a-zA-Z0-9_$.-]{1,128}$/.test(username)) throw new Error('Enter a valid database username.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Database port must be between 1 and 65535.');
  if (!password || password.length > 1024) throw new Error('A database password is required (maximum 1,024 characters).');
  if (!schemaAllowlist.length || schemaAllowlist.length > 20 || schemaAllowlist.some(x => !/^[a-zA-Z0-9_$-]{1,64}$/.test(x) || ['mysql','information_schema','performance_schema','sys'].includes(x.toLowerCase()))) throw new Error('Provide 1–20 valid application schema names; system schemas are prohibited.');
  if (!tableAllowlist.length || tableAllowlist.length > 100 || tableAllowlist.some(x => !/^[a-zA-Z0-9_$-]{1,64}$/.test(x))) throw new Error('Provide 1–100 valid allowed table names.');
  if (!schemaAllowlist.includes(database)) throw new Error('The selected database must be included in the schema allow-list.');
  return { name, host, port, database, username, password, schemaAllowlist, tableAllowlist, tls: true };
}
function createConnection(config, password) {
  return mysql.createConnection({
    host: config.host, port: config.port, user: config.username, password,
    database: config.database, connectTimeout: 8000, enableKeepAlive: true,
    ssl: { rejectUnauthorized: true }
  });
}
function createCampaignDbSourceRouter({ db, verifyCsrf, audit, csrfToken, escapeHtml: e, layout }) {
  const router = express.Router();
  function csrf(req, res, next) {
    const supplied = req.get('x-csrf-token') || '';
    const expected = req.session.csrfToken || '';
    const a = Buffer.from(supplied), b = Buffer.from(expected);
    if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'Session expired. Refresh and retry.' });
    next();
  }
  router.get('/standard/database', async (req, res, next) => {
    try {
      const [rows] = await db.execute("SELECT id,campaign_id,name,status,configuration,last_verified_at,last_error_summary,created_at FROM campaign_sources WHERE source_type='database' ORDER BY created_at DESC,id DESC LIMIT 200");
      const body = rows.map(row => {
        let config = {}; try { config = typeof row.configuration === 'string' ? JSON.parse(row.configuration) : (row.configuration || {}); } catch (_) {}
        return '<tr><td>' + e(row.name) + '<small>' + e(config.host || '') + ':' + Number(config.port || 3306) + '/' + e(config.database || '') + '</small></td><td>' + e(row.status) + '</td><td>' + e(row.last_verified_at || 'Not verified') + '</td><td>' + e(row.last_error_summary || '') + '</td></tr>';
      }).join('') || '<tr><td colspan="4">No registered database sources.</td></tr>';
      const [campaigns] = await db.execute("SELECT id,name FROM campaign_campaigns WHERE status IN ('draft','configured') ORDER BY name LIMIT 200");
      const options = campaigns.map(c => '<option value="' + Number(c.id) + '">' + e(c.name) + ' · #' + Number(c.id) + '</option>').join('');
      const token = csrfToken(req);
      const content = '<section class="campaign-module-panel"><h2>Register MySQL / MariaDB source</h2><p>Connections are stored disabled until explicitly verified. Use a dedicated read-only database account. TLS certificate validation is enforced.</p><form id="campaignDbSourceForm"><input type="hidden" name="_csrf" value="' + e(token) + '"><label>Campaign<select name="campaignId" required><option value="">Select campaign</option>' + options + '</select></label><div class="sender-form-grid"><label class="field">Source name<input name="name" maxlength="160" required></label><label class="field">Host<input name="host" maxlength="253" required></label><label class="field">Port<input name="port" type="number" min="1" max="65535" value="3306" required></label><label class="field">Database / schema<input name="database" maxlength="64" required></label><label class="field">Read-only username<input name="username" maxlength="128" required autocomplete="off"></label><label class="field">Password<input name="password" type="password" maxlength="1024" required autocomplete="new-password"></label><label class="field">Allowed schemas (comma-separated)<input name="schemaAllowlist" required placeholder="app_data"></label><label class="field">Allowed tables (comma-separated)<input name="tableAllowlist" required placeholder="customers,subscribers"></label></div><button class="button-primary" type="submit">Register and verify connection</button><p id="campaignDbSourceMessage" role="status"></p></form></section><section class="campaign-module-panel"><h2>Registered database sources</h2><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Source</th><th>Status</th><th>Last verified</th><th>Last error</th></tr></thead><tbody>' + body + '</tbody></table></div></section><script src="/assets/campaign-db-sources.js?v=20261202-1" defer></script>';
      res.set('Cache-Control', 'no-store').type('html').send(layout('Database Sources', '<main class="main settings-main campaign-main"><header class="topbar settings-topbar"><div><p class="eyebrow">CAMPAIGN MANAGEMENT / STANDARD CONFIGURATION</p><h1>Database sources</h1><p class="page-description">Register allow-listed read-only MySQL and MariaDB sources.</p></div></header>' + content + '</main>'));
    } catch (error) { next(error); }
  });
  router.post('/standard/database', csrf, async (req, res) => {
    let connection;
    let appConnection;
    let sourceId = null;
    let committed = false;
    try {
      const campaignId = Number(req.body.campaignId);
      if (!Number.isSafeInteger(campaignId) || campaignId < 1) throw new Error('Select a valid campaign.');
      const config = validateConfig(req.body);
      const [campaign] = await db.execute("SELECT id FROM campaign_campaigns WHERE id=? AND status IN ('draft','configured') LIMIT 1", [campaignId]);
      if (!campaign.length) throw new Error('Campaign not found or not configurable.');
      connection = await createConnection(config, config.password);
      await connection.query('SELECT 1');
      const [grantRows] = await connection.query('SHOW GRANTS FOR CURRENT_USER()');
      const grants = grantRows.map(row => Object.values(row).join(' ').toLowerCase());
      const safeGrant = grant => { const privilegeText = grant.replace(/^grant\s+/, '').split(/\s+on\s+/)[0]; const privileges = privilegeText.split(',').map(x => x.trim()); return privileges.length > 0 && privileges.every(x => x === 'select' || x === 'usage') && !/with grant option/.test(grant); };
      if (!grants.length || grants.some(grant => !safeGrant(grant))) throw new Error('The registered database account is not demonstrably read-only. Use a dedicated SELECT-only account without roles or grant option.');
      const [tables] = await connection.execute(
        'SELECT TABLE_SCHEMA,TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (' + config.schemaAllowlist.map(() => '?').join(',') + ') AND TABLE_NAME IN (' + config.tableAllowlist.map(() => '?').join(',') + ') ORDER BY TABLE_SCHEMA,TABLE_NAME',
        [...config.schemaAllowlist, ...config.tableAllowlist]
      );
      const visible = tables.map(t => ({ schema: t.TABLE_SCHEMA, table: t.TABLE_NAME, type: t.TABLE_TYPE }));
      const visibleNames = new Set(visible.map(t => t.table));
      const missing = config.tableAllowlist.filter(t => !visibleNames.has(t));
      const safeConfig = { host: config.host, port: config.port, database: config.database, username: config.username, schemaAllowlist: config.schemaAllowlist, tableAllowlist: config.tableAllowlist, tls: true, discoveredTables: visible };
      appConnection = await db.getConnection();
      await appConnection.beginTransaction();
      const [insert] = await appConnection.execute(
        "INSERT INTO campaign_sources (campaign_id,source_type,name,status,configuration,credential_reference,created_by) VALUES (?,'database',?,'verified',?,?,?)",
        [campaignId, config.name, JSON.stringify(safeConfig), 'campaign-source:' + crypto.randomUUID(), req.session.adminId || null]
      );
      sourceId = Number(insert.insertId);
      const envelope = JSON.stringify(encrypt(config.password));
      await appConnection.execute('INSERT INTO campaign_source_credentials (source_id,credential_type,key_version,encrypted_payload) VALUES (?,\'mysql_password\',1,?)', [sourceId, envelope]);
      await appConnection.execute('UPDATE campaign_sources SET last_verified_at=UTC_TIMESTAMP(),last_error_summary=? WHERE id=?', [missing.length ? 'Some allow-listed tables were not visible: ' + missing.join(', ') : null, sourceId]);
      await appConnection.commit();
      committed = true;
      let auditRecorded = true;
      try { await audit(req, 'campaign.database_source_registered', { campaignId, sourceId, name: config.name, host: config.host, database: config.database, tls: true, allowlistedSchemas: config.schemaAllowlist, allowlistedTables: config.tableAllowlist, visibleTables: visible.length }); } catch (_) { auditRecorded = false; }
      res.status(201).json({ ok: true, sourceId, status: 'verified', visibleTables: visible, missingTables: missing, auditRecorded, warning: auditRecorded ? 'Source registration does not enable recipient queries or imports.' : 'Source registration committed, but its audit event could not be recorded. Do not repeat registration; contact an administrator.' });
    } catch (error) {
      if (appConnection && !committed) await appConnection.rollback().catch(() => {});
      if (committed) return res.status(201).json({ ok: true, committed: true, sourceId, auditRecorded: false, warning: 'Source registration committed. Do not repeat registration; contact an administrator to reconcile the audit event.' });
      res.status(400).json({ error: error.message || 'Database source registration failed.' });
    } finally { if (appConnection) appConnection.release(); if (connection) await connection.end().catch(() => {}); }
  });
  return router;
}
module.exports = { createCampaignDbSourceRouter, validateCampaignDbSource: validateConfig, encryptCampaignDbCredential: encrypt, decryptCampaignDbCredential: decrypt };
