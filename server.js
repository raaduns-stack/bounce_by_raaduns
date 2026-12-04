'use strict';

require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const db = require('./src/database');
const mysql = require('mysql2/promise');
const cron = require('node-cron');
const { scanInbox, scanAllEnabledInboxes } = require('./src/imap-scanner');
const { createMailboxRouter } = require('./src/mailbox-router');
const { createSenderAccountsRouter } = require('./src/sender-account-router');
const { createSenderDomainsRouter } = require('./src/sender-domain-router');
const { createSenderHealthRouter } = require('./src/sender-health-router');
const { createSenderBlacklistRouter } = require('./src/sender-blacklist-router');
const { runDailySenderReputation } = require('./src/sender-reputation');
const { runSeedMailboxTests } = require('./src/sender-seed-testing');
const { createSenderSeedRouter } = require('./src/sender-seed-router');
const { createCampaignRouter } = require('./src/campaign-router');
const { inspectSavedSubscriberDatabase } = require('./src/subscriber-suppression');
const { createBounceRecordsRouter } = require('./src/bounce-records');
const { createAdminPagesRouter } = require('./src/admin-pages');
const { createDashboardRouter } = require('./src/dashboard-router');
const { createLogRetentionRouter } = require('./src/log-retention-router');
const { executePolicy } = require('./src/log-retention');
const { renderSidebar } = require('./src/navigation');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.SERVICE_PORT || process.env.PORT || 3000);
const host = process.env.SERVICE_HOST || '0.0.0.0';

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET must be configured with at least 32 characters.');
}

const sessionStore = new MySQLStore({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  clearExpired: true,
  checkExpirationInterval: 15 * 60 * 1000,
  expiration: 8 * 60 * 60 * 1000,
  createDatabaseTable: false,
  schema: {
    tableName: 'admin_sessions',
    columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' }
  }
});

app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(express.json({ limit: '20kb' }));
app.use(session({
  name: 'bounce.sid',
  secret: process.env.SESSION_SECRET,
  store: sessionStore,
  proxy: true,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction ? 'auto' : false,
    sameSite: 'lax',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function csrfToken(req) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  return req.session.csrfToken;
}

function verifyCsrf(req, res, next) {
  const supplied = req.body && req.body._csrf;
  const expected = req.session.csrfToken;
  if (typeof supplied !== 'string' || typeof expected !== 'string') {
    return res.status(403).send('Your session expired. Refresh the page and try again.');
  }
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).send('Your session expired. Refresh the page and try again.');
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.session.adminId) return res.redirect('/login');
  next();
}

async function audit(req, action, details = {}) {
  await db.execute(
    'INSERT INTO audit_logs (admin_user_id, action, ip_address, user_agent, details) VALUES (?, ?, ?, ?, ?)',
    [req.session.adminId || null, action, (req.ip || '').slice(0, 45),
      (req.get('user-agent') || '').slice(0, 500), JSON.stringify(details)]
  );
}

app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.set('Cache-Control', 'no-store').json({ status: 'ok', service: 'bounce', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'degraded', service: 'bounce', database: 'unavailable' });
  }
});

app.get('/', (req, res) => res.redirect(req.session.adminId ? '/dashboard' : '/login'));

app.get('/login', async (req, res, next) => {
  try {
    if (req.session.adminId) return res.redirect('/dashboard');
    const token = csrfToken(req);
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.type('html').send(loginPage(token, ''));
  } catch (error) { next(error); }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10,
  standardHeaders: 'draft-7', legacyHeaders: false,
  message: 'Too many login attempts. Please try again later.'
});

app.post('/login', loginLimiter, verifyCsrf, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password || email.length > 254 || password.length > 200) {
      return res.status(400).send(loginPage(csrfToken(req), 'Enter a valid email and password.'));
    }
    const [rows] = await db.execute(
      'SELECT id, email, password_hash, role, is_active FROM admin_users WHERE email = ? LIMIT 1', [email]
    );
    const admin = rows[0];
    const valid = admin && admin.is_active && await bcrypt.compare(password, admin.password_hash);
    if (!valid) {
      await db.execute(
        'INSERT INTO audit_logs (admin_user_id, action, ip_address, user_agent, details) VALUES (NULL, ?, ?, ?, ?)',
        ['auth.login_failed', (req.ip || '').slice(0, 45), (req.get('user-agent') || '').slice(0, 500), JSON.stringify({ email })]
      );
      return res.status(401).send(loginPage(csrfToken(req), 'Email or password is incorrect.'));
    }
    await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
    req.session.adminId = admin.id;
    req.session.adminEmail = admin.email;
    req.session.adminRole = admin.role;
    csrfToken(req);
    await db.execute('UPDATE admin_users SET last_login_at = NOW() WHERE id = ?', [admin.id]);
    await audit(req, 'auth.login_success');
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    res.redirect('/dashboard');
  } catch (error) { next(error); }
});

app.post('/logout', requireAuth, verifyCsrf, async (req, res, next) => {
  try {
    await audit(req, 'auth.logout');
    req.session.destroy(error => {
      if (error) return next(error);
      res.clearCookie('bounce.sid');
      res.redirect('/login');
    });
  } catch (error) { next(error); }
});


function integrationKey() {
  const raw = process.env.REMOTE_DB_ENCRYPTION_KEY || '';
  if (raw.length < 32) throw new Error('Remote database encryption key is not configured.');
  return crypto.createHash('sha256').update(raw).digest();
}
function encryptIntegrationConfig(config) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', integrationKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(config), 'utf8'), cipher.final()]);
  return { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: ciphertext.toString('base64') };
}
function decryptIntegrationConfig(envelope) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', integrationKey(), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}
function validateRemoteDbInput(body) {
  const config = {
    type: 'mysql', host: String(body.host || '').trim(), port: Number(body.port || 3306),
    database: String(body.database || '').trim(), user: String(body.username || '').trim(),
    password: String(body.password || ''), ssl: body.ssl === 'on'
  };
  if (!config.host || config.host.length > 255 || /[\s/]/.test(config.host)) throw new Error('Enter a valid database host or IP address.');
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Enter a valid TCP port.');
  if (!config.database || config.database.length > 64 || !/^[A-Za-z0-9_$-]+$/.test(config.database)) throw new Error('Enter a valid database name.');
  if (!config.user || config.user.length > 128 || !config.password || config.password.length > 512) throw new Error('Database username and password are required.');
  return config;
}
async function testRemoteDb(config) {
  const connection = await mysql.createConnection({
    host: config.host, port: config.port, user: config.user, password: config.password,
    database: config.database, connectTimeout: 8000,
    ssl: config.ssl ? { rejectUnauthorized: true } : undefined
  });
  try { await connection.query('SELECT 1 AS connection_ok'); }
  finally { await connection.end(); }
}
async function getRemoteDbMetadata() {
  const [rows] = await db.execute("SELECT setting_value FROM app_settings WHERE setting_key = 'subscriber_database' LIMIT 1");
  if (!rows.length) return null;
  const envelope = typeof rows[0].setting_value === 'string' ? JSON.parse(rows[0].setting_value) : rows[0].setting_value;
  const c = decryptIntegrationConfig(envelope);
  return { host: c.host, port: c.port, database: c.database, user: c.user, ssl: c.ssl };
}

function subscriberDbPage(email, token, metadata, message, error) {
  const esc = escapeHtml;
  const val = (key, fallback) => esc(metadata && metadata[key] ? metadata[key] : fallback || '');
  const saved = metadata
    ? '<div class="connection-status"><span class="status-dot"></span><div><strong>Credentials saved</strong><span>Connection settings · ' + esc(metadata.host) + ' · ' + esc(metadata.database) + '</span></div><span class="status-tag">Saved</span></div>'
    : '<div class="connection-status empty"><span class="status-dot muted-dot"></span><div><strong>No database connected</strong><span>Add your remote subscriber database to continue</span></div></div>';
  const msg = message ? '<div class="notice success" role="status">' + esc(message) + '</div>' : '';
  const err = error ? '<div class="notice error" role="alert">' + esc(error) + '</div>' : '';
  const body = '<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a href="/dashboard">Overview</a><a href="/mailboxes">Mailbox Accounts</a><a href="/bounce-records">Bounce Records</a><a href="/suppression-list">Suppression List</a><a href="/scan-history">Scan History</a><a href="#">Activity Logs</a><div class="nav-section">CONFIGURATION</div><a class="active" aria-current="page" href="/settings/subscriber-database">Subscriber Database</a></nav><div class="sidebar-bottom">Bounce Management</div></aside><main class="main settings-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SETTINGS <span>/</span> INTEGRATIONS</p><h1>Subscriber database</h1><p class="page-description">Connect the database that stores your subscriber records.</p></div><div class="user-menu"><span class="user-avatar">R</span><span>' + esc(email) + '</span><a class="text-link" href="/dashboard">Dashboard</a></div></header><div class="settings-layout"><section class="settings-content"><div class="settings-section-heading"><div><h2>Database connection</h2><p>Manage the single remote MySQL or MariaDB database Bounce will update.</p></div></div>' + saved + msg + err + '<form class="settings-card" method="post"><input type="hidden" name="_csrf" value="' + token + '"><div class="card-heading"><div><h3>Connection details</h3><p>Your credentials are encrypted before they are stored.</p></div><span class="required-note">All fields required</span></div><div class="field-grid"><label class="field full">Database host or IP address<span class="field-hint">The hostname or IP address of your remote database server</span><input name="host" value="' + val('host') + '" placeholder="db.example.com" required maxlength="255" autocomplete="off"></label><label class="field">Port<input type="number" name="port" value="' + val('port','3306') + '" min="1" max="65535" required></label><label class="field">Database name<input name="database" value="' + val('database') + '" placeholder="subscriber_database" required maxlength="64" autocomplete="off"></label><label class="field full">Database username<input name="username" value="' + val('user') + '" placeholder="Database user" required maxlength="128" autocomplete="username"></label><label class="field full">Database password<input type="password" name="password" placeholder="' + (metadata ? 'Enter a new password only if you want to replace it' : 'Enter database password') + '" autocomplete="new-password" required maxlength="512"></label></div><div class="security-option"><div><strong>Secure connection (TLS)</strong><span>Require an encrypted connection to the remote database server.</span></div><label class="switch"><input type="checkbox" name="ssl" ' + (metadata && metadata.ssl ? 'checked' : '') + '><span class="switch-track"></span></label></div><div class="card-actions"><button type="submit" formaction="/settings/subscriber-database/test" class="button-secondary">Test connection</button><button type="submit" formaction="/settings/subscriber-database/save" class="button-primary">Save connection</button></div></form><form method="post" action="/settings/subscriber-database/inspect" class="settings-card"><input type="hidden" name="_csrf" value="' + token + '"><div class="card-actions"><button type="submit" class="button-secondary" ' + (metadata ? '' : 'disabled') + '>Verify subscriber schema (read-only)</button></div><p class="field-hint">Checks clients.id, clients.email, clients.email_status and the unique email index. No subscriber records are changed.</p></form><div class="security-note"><span class="note-icon">i</span><div><strong>Subscriber data is protected</strong><p>Saving connection details does not modify subscriber records. Bounce will inspect the remote schema in read-only mode first. Automatic status updates remain disabled until the subscriber table and status mapping are verified.</p></div></div></section><aside class="settings-aside"><div class="aside-card"><div class="aside-icon">✓</div><h3>Connection security</h3><ul><li>Credentials encrypted at rest</li><li>Password never shown after saving</li><li>Connection test before saving</li><li>Changes recorded in audit logs</li></ul></div><div class="aside-card"><h3>What happens next?</h3><ol><li>Test and save your connection</li><li>Inspect subscriber tables and columns</li><li>Confirm the email and status fields</li><li>Approve the update mapping</li></ol></div></aside></div><footer>Bounce · Internal administrative system</footer></main></div>';
  return layout('Subscriber database', body);
}
app.get('/settings/subscriber-database', requireAuth, async (req, res, next) => {
  try {
    const metadata = await getRemoteDbMetadata();
    const notice = req.session.integrationNotice || '';
    delete req.session.integrationNotice;
    res.set('Cache-Control', 'no-store').type('html').send(subscriberDbPage(req.session.adminEmail, csrfToken(req), metadata, notice, ''));
  } catch (error) { next(error); }
});
app.post('/settings/subscriber-database/test', requireAuth, verifyCsrf, async (req, res, next) => {
  try {
    const config = validateRemoteDbInput(req.body);
    await testRemoteDb(config);
    await audit(req, 'integration.subscriber_db.test_success', { host: config.host, database: config.database });
    const metadata = await getRemoteDbMetadata();
    req.session.integrationNotice = 'Connection test successful. Credentials have not been saved.';
    res.redirect(303, '/settings/subscriber-database');
  } catch (error) {
    if (error.message.startsWith('Enter ')) return res.status(400).send(subscriberDbPage(req.session.adminEmail, csrfToken(req), await getRemoteDbMetadata().catch(() => null), '', error.message));
    await audit(req, 'integration.subscriber_db.test_failed');
    res.status(400).type('html').send(subscriberDbPage(req.session.adminEmail, csrfToken(req), await getRemoteDbMetadata().catch(() => null), '', 'Connection failed. Verify host, port, database permissions and TLS settings.'));
  }
});
app.post('/settings/subscriber-database/inspect', requireAuth, verifyCsrf, async (req, res, next) => {
  try {
    const result = await inspectSavedSubscriberDatabase();
    await audit(req, 'integration.subscriber_db.schema_inspected', result);
    req.session.integrationNotice = result.status === 'verified'
      ? 'Read-only schema verification passed: clients.id, clients.email and clients.email_status are present; clients.email has a unique index.'
      : result.status === 'not_configured'
        ? 'Save the subscriber database connection before schema verification.'
        : 'Schema verification failed. Required fields or the unique email index are missing.';
    res.redirect(303, '/settings/subscriber-database');
  } catch (error) {
    await audit(req, 'integration.subscriber_db.schema_inspection_failed');
    req.session.integrationNotice = 'Schema verification could not complete. Check the database connection and server logs.';
    res.redirect(303, '/settings/subscriber-database');
  }
});

app.post('/settings/subscriber-database/save', requireAuth, verifyCsrf, async (req, res, next) => {
  try {
    const config = validateRemoteDbInput(req.body);
    await testRemoteDb(config);
    const envelope = encryptIntegrationConfig(config);
    await db.execute("INSERT INTO app_settings (setting_key, setting_value) VALUES ('subscriber_database', CAST(? AS JSON)) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [JSON.stringify(envelope)]);
    await audit(req, 'integration.subscriber_db.saved', { host: config.host, database: config.database, ssl: config.ssl });
    const metadata = await getRemoteDbMetadata();
    req.session.integrationNotice = 'Connection verified and credentials saved securely.';
    res.redirect(303, '/settings/subscriber-database');
  } catch (error) {
    if (error.message.startsWith('Enter ')) return res.status(400).send(subscriberDbPage(req.session.adminEmail, csrfToken(req), await getRemoteDbMetadata().catch(() => null), '', error.message));
    console.error('[subscriber-db-save] Connection or save failed.');
    res.status(400).type('html').send(subscriberDbPage(req.session.adminEmail, csrfToken(req), await getRemoteDbMetadata().catch(() => null), '', 'Connection failed or credentials could not be saved. Check connection permissions and server logs.'));
  }
});

app.use('/assets', express.static(require('path').join(__dirname, 'public'), {
  index: false, maxAge: isProduction ? '1h' : 0
}));

app.use('/mailboxes', requireAuth, createMailboxRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));
app.use(createAdminPagesRouter({ db, escapeHtml, layout, requireAuth }));
app.use(createLogRetentionRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));

app.post('/api/scans', requireAuth, verifyCsrf, async (req, res, next) => {
  try {
    const inboxId = req.body.inboxId ? Number(req.body.inboxId) : null;
    const result = inboxId ? await scanInbox(inboxId) : await scanAllEnabledInboxes();
    await audit(req, 'scan.manual_triggered', { inboxId, resultCount: Array.isArray(result) ? result.length : 1 });
    res.set('Cache-Control', 'no-store').json({ ok: true, result });
  } catch (error) { next(error); }
});


app.get('/scan-history', requireAuth, async (req, res, next) => {
  try {
    const [imports] = await db.query(
      `SELECT i.id, i.name, i.email_address, i.is_enabled, i.last_scan_at, i.last_scan_status,
              m.import_status, m.total_messages, m.processed_messages, m.failed_messages,
              m.last_uid, m.started_at, m.updated_at, m.completed_at,
              (SELECT COUNT(*) FROM bounce_processing p WHERE p.inbox_id=i.id AND p.processing_status IN ('pending','processing','failed')) AS outstanding_messages,
              mon.id AS monitoring_scan_id, mon.status AS monitoring_scan_status,
              mon.started_at AS monitoring_scan_started_at, mon.finished_at AS monitoring_scan_finished_at,
              mon.messages_seen AS monitoring_messages_seen, mon.messages_processed AS monitoring_messages_processed,
              mon.messages_failed AS monitoring_messages_failed, mon.error_message AS monitoring_error_message,
              (SELECT COUNT(*) FROM bounce_scan_records sr WHERE sr.scan_id=mon.id) AS monitoring_bounce_count
       FROM bounce_inboxes i
       LEFT JOIN bounce_mailbox_imports m ON m.inbox_id=i.id
       LEFT JOIN bounce_scan_logs mon ON mon.id = (
         SELECT s.id FROM bounce_scan_logs s
         WHERE s.inbox_id=i.id AND s.scan_type='incremental'
         ORDER BY s.id DESC LIMIT 1
       )
       ORDER BY i.id DESC`
    );
    const [scans] = await db.query(
      `SELECT s.id, s.inbox_id, COALESCE(i.name, 'Mailbox removed') AS mailbox_name,
              s.scan_type, s.status, s.started_at, s.finished_at, s.messages_seen,
              s.messages_processed, s.messages_failed, s.error_message,
              (SELECT COUNT(*) FROM bounce_scan_records sr WHERE sr.scan_id=s.id) AS bounce_count
       FROM bounce_scan_logs s
       LEFT JOIN bounce_inboxes i ON i.id=s.inbox_id
       ORDER BY s.started_at DESC LIMIT 30`
    );
    const e = escapeHtml;
    const fmt = value => Number(value || 0).toLocaleString();
    const mailboxRows = imports.length ? imports.map(row => {
      const total = Number(row.total_messages || 0);
      const processed = Number(row.processed_messages || 0);
      const failed = Number(row.failed_messages || 0);
      const outstanding = Number(row.outstanding_messages || 0);
      const importState = row.import_status || 'not_started';
      const importPct = importState === 'completed' ? 100 : total ? Math.min(100, Math.round(processed / total * 100)) : 0;
      const importLabel = importState === 'not_started' ? 'Not started' : importState.replaceAll('_', ' ');
      const importClass = importState === 'completed' ? 'good' : importState === 'running' ? 'running' : 'pending';
      const enabled = Boolean(Number(row.is_enabled));
      const latestStatus = row.monitoring_scan_status;
      let monitoringLabel = 'Waiting for import';
      let monitoringClass = 'pending';
      if (!enabled) { monitoringLabel = 'Paused'; monitoringClass = 'pending'; }
      else if (importState === 'completed' && !row.monitoring_scan_id) { monitoringLabel = 'Awaiting first check'; monitoringClass = 'pending'; }
      else if (importState === 'completed' && latestStatus === 'running') { monitoringLabel = 'Checking now'; monitoringClass = 'running'; }
      else if (importState === 'completed' && ['failed', 'completed_with_errors'].includes(latestStatus)) { monitoringLabel = 'Attention'; monitoringClass = 'warning'; }
      else if (importState === 'completed') { monitoringLabel = 'Active'; monitoringClass = 'good'; }
      const lastCheck = row.monitoring_scan_started_at;
      const latestResult = latestStatus || 'No incremental check yet';
      const monitorError = row.monitoring_error_message ? '<p class="mailbox-detail-error">' + e(row.monitoring_error_message) + '</p>' : '';
      const monitoringRunLink = row.monitoring_scan_id ? '<a href="/scan-history/' + Number(row.monitoring_scan_id) + '">Open latest monitoring run</a> <a href="/bounce-records?scanId=' + Number(row.monitoring_scan_id) + '">View its Bounce Records</a>' : '';
      return `<details class="mailbox-ops-item">
        <summary class="mailbox-ops-summary">
          <span class="mailbox-ops-identity"><strong>${e(row.name)}</strong><small>${e(row.email_address)}</small></span>
          <span class="mailbox-ops-status"><small>Historical import</small><span class="import-state ${importClass}">${e(importLabel)}</span></span>
          <span class="mailbox-ops-status"><small>Ongoing monitoring</small><span class="import-state ${monitoringClass}">${e(monitoringLabel)}</span></span>
          <span class="mailbox-ops-last"><small>Last check</small><strong>${lastCheck ? e(lastCheck) : 'Not checked yet'}</strong></span>
          <span class="mailbox-ops-chevron" aria-hidden="true">＋</span>
        </summary>
        <div class="mailbox-ops-details">
          <section class="mailbox-detail-section">
            <h3>Historical import</h3>
            <div class="mailbox-import-progress"><div><strong>${fmt(processed)} / ${fmt(total)}</strong><span>${importPct}%</span></div><div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${importPct}" aria-label="Historical import progress"><span style="width:${importPct}%"></span></div></div>
            <div class="mailbox-detail-stats"><div><strong>${fmt(total)}</strong><small>Discovered</small></div><div><strong>${fmt(processed)}</strong><small>Processed</small></div><div><strong>${fmt(failed)}</strong><small>Failed attempts</small></div><div><strong>${fmt(outstanding)}</strong><small>Pending / retry</small></div></div>
            <p>UID cursor: ${fmt(row.last_uid)} · Import started: ${row.started_at ? e(row.started_at) : 'Not started'}</p>
            <p>Completed: ${row.completed_at ? e(row.completed_at) : 'Not completed'}</p>
          </section>
          <section class="mailbox-detail-section">
            <h3>Ongoing monitoring</h3>
            <div class="mailbox-detail-stats"><div><strong>${fmt(row.monitoring_messages_seen)}</strong><small>Latest batch examined</small></div><div><strong>${fmt(row.monitoring_messages_processed)}</strong><small>Processed</small></div><div><strong>${fmt(row.monitoring_messages_failed)}</strong><small>Failed</small></div><div><strong>${fmt(row.monitoring_bounce_count)}</strong><small>Bounce records</small></div></div>
            <p>Mailbox: ${enabled ? 'Enabled' : 'Paused'} · Latest result: ${e(latestResult)}</p>
            <p>Last incremental check: ${row.monitoring_scan_started_at ? e(row.monitoring_scan_started_at) : 'No incremental check recorded'} · Finished: ${row.monitoring_scan_finished_at ? e(row.monitoring_scan_finished_at) : (latestStatus === 'running' ? 'In progress' : 'Not available')}</p>
            ${monitorError}<div class="mailbox-detail-links">${monitoringRunLink}<a href="/mailboxes?edit=${Number(row.id)}">Mailbox settings</a></div>
          </section>
        </div>
      </details>`;
    }).join('') : '<div class="panel">No mailboxes have been configured.</div>';
    const renderHistory = rows => rows.length ? rows.map(row => {
      const duration = row.finished_at ? Math.max(0, Math.round((new Date(row.finished_at) - new Date(row.started_at)) / 1000)) : null;
      const durationText = duration === null ? 'Still running' : duration >= 60 ? Math.floor(duration / 60) + 'm ' + (duration % 60) + 's' : duration + 's';
      const error = row.error_message ? '<p class="scan-error">' + e(row.error_message) + '</p>' : '';
      return '<tr><td><details class="scan-run"><summary><strong>Run #' + Number(row.id) + '</strong><span>' + e(row.started_at) + '</span><small>Expand</small></summary><div class="scan-run-detail"><div><small>Type</small><strong>' + e(row.scan_type || 'legacy') + '</strong></div><div><small>Duration</small><strong>' + durationText + '</strong></div><div><small>Messages examined</small><strong>' + Number(row.messages_seen || 0).toLocaleString() + '</strong></div><div><small>Processed</small><strong>' + Number(row.messages_processed || 0).toLocaleString() + '</strong></div><div><small>Failed</small><strong>' + Number(row.messages_failed || 0).toLocaleString() + '</strong></div><div><small>Bounce records</small><strong>' + Number(row.bounce_count || 0).toLocaleString() + '</strong></div>' + error + '<div class="scan-run-actions"><a href="/scan-history/' + Number(row.id) + '">Full run details</a><a href="/bounce-records?scanId=' + Number(row.id) + '">Associated Bounce Records</a></div></div></details></td><td>' + e(row.mailbox_name) + '</td><td>' + e(row.status) + '</td><td>' + Number(row.messages_seen).toLocaleString() + '</td><td>' + Number(row.messages_processed).toLocaleString() + '</td><td>' + Number(row.messages_failed).toLocaleString() + '</td><td>' + Number(row.bounce_count || 0).toLocaleString() + '</td></tr>';
    }).join('') : '<tr><td colspan="7">No scan runs recorded yet.</td></tr>';
    const historicalRuns = scans.filter(row => row.scan_type !== 'incremental');
    const incrementalRuns = scans.filter(row => row.scan_type === 'incremental');
    const historicalHistory = renderHistory(historicalRuns);
    const incrementalHistory = renderHistory(incrementalRuns);
    const historicalSection = historicalRuns.length ? `<section class="scan-section"><div class="settings-section-heading scan-history-heading"><h2>Historical import runs</h2><p>Initial backfill executions and legacy runs recorded before scan-type tracking. Expand each run for its duration, counts and linked Bounce Records.</p></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table"><thead><tr><th>Run / started</th><th>Mailbox</th><th>Status</th><th>Examined</th><th>Processed</th><th>Failed</th><th>Bounces</th></tr></thead><tbody>${historicalHistory}</tbody></table></div></div></section>` : '';
    const incrementalSection = incrementalRuns.length ? `<section class="scan-section"><div class="settings-section-heading scan-history-heading"><h2>Ongoing monitoring runs</h2><p>Incremental executions after historical import completion. Expand any run to inspect its duration, counts and associated Bounce Records.</p></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table"><thead><tr><th>Run / started</th><th>Mailbox</th><th>Status</th><th>Examined</th><th>Processed</th><th>Failed</th><th>Bounces</th></tr></thead><tbody>${incrementalHistory}</tbody></table></div></div></section>` : '';
    const body = `<meta http-equiv="refresh" content="15"><div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a href="/dashboard">Overview</a><a href="/mailboxes">Mailbox Accounts</a><a href="/bounce-records">Bounce Records</a><a href="/suppression-list">Suppression List</a><a class="active" aria-current="page" href="/scan-history">Scan History</a><a href="#">Activity Logs</a><div class="nav-section">CONFIGURATION</div><a href="/settings/subscriber-database">Subscriber Database</a></nav><div class="sidebar-bottom">Bounce Management</div></aside><main class="main settings-main"><header class="topbar settings-topbar"><div><p class="eyebrow">MONITORING / SCAN OPERATIONS</p><h1>Mailbox scan operations</h1><p class="page-description">Historical mailbox import and scheduled scan activity. This page refreshes every 15 seconds.</p></div><div class="user-menu"><span>${e(req.session.adminEmail || '')}</span><a class="text-link" href="/mailboxes">Mailboxes</a></div></header><div class="settings-section-heading mailbox-ops-heading"><h2>Mailbox operations</h2><p>Each mailbox keeps its historical import record and ongoing monitoring status. Expand a mailbox for processing details. Scheduled scans process up to 100 messages per mailbox per invocation.</p></div><section class="mailbox-ops-list">${mailboxRows}</section>${historicalSection}${incrementalSection}<footer>Bounce · Internal administrative system</footer></main></div>`;
    res.set('Cache-Control', 'no-store').type('html').send(layout('Scan history', body));
  } catch (error) { next(error); }
});


app.get('/scan-history/:id', requireAuth, async (req, res, next) => {
  try {
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1) return res.status(404).send('Scan run not found.');
    const [rows]=await db.query("SELECT s.*, COALESCE(i.name,'Mailbox removed') AS mailbox_name, i.email_address, TIMESTAMPDIFF(SECOND,s.started_at,s.finished_at) AS duration_seconds, (SELECT COUNT(*) FROM bounce_scan_records sr WHERE sr.scan_id=s.id) AS bounce_count FROM bounce_scan_logs s LEFT JOIN bounce_inboxes i ON i.id=s.inbox_id WHERE s.id=? LIMIT 1",[id]);
    const run=rows[0]; if(!run) return res.status(404).send('Scan run not found.');
    const e=escapeHtml, n=v=>Number(v||0).toLocaleString();
    const body='<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a href="/dashboard">Overview</a><a href="/mailboxes">Mailbox Accounts</a><a href="/bounce-records">Bounce Records</a><a href="/scan-history" class="active">Scan History</a></nav></aside><main class="main settings-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SCAN HISTORY / RUN #'+n(run.id)+'</p><h1>'+e(run.mailbox_name)+'</h1><p class="page-description">'+e(run.email_address||'Mailbox removed')+' · '+e(run.scan_type||'legacy')+'</p></div><a class="button-secondary action-link" href="/scan-history">Back to operations</a></header><div class="ops-detail-grid"><div class="metric"><span>Status</span><strong>'+e(run.status)+'</strong></div><div class="metric"><span>Duration</span><strong>'+(run.duration_seconds===null?'Running':n(run.duration_seconds)+'s')+'</strong></div><div class="metric"><span>Bounce records</span><strong>'+n(run.bounce_count)+'</strong></div><div class="metric"><span>Messages examined</span><strong>'+n(run.messages_seen)+'</strong></div><div class="metric"><span>Processed</span><strong>'+n(run.messages_processed)+'</strong></div><div class="metric"><span>Failed</span><strong>'+n(run.messages_failed)+'</strong></div></div><section class="panel"><h3>Execution timestamps</h3><p>Started: '+e(run.started_at)+'</p><p>Finished: '+(run.finished_at?e(run.finished_at):'Still running')+'</p>'+(run.error_message?'<p class="notice error">'+e(run.error_message)+'</p>':'')+'<a class="button-secondary action-link" href="/bounce-records?scanId='+id+'">View Bounce Records from this run</a></section></main></div>';
    res.set('Cache-Control','no-store').type('html').send(layout('Scan run details',body));
  } catch(error) { next(error); }
});
app.use('/bounce-records', requireAuth, createBounceRecordsRouter({ db, escapeHtml, layout }));

app.use(createDashboardRouter({ db, requireAuth, csrfToken, layout }));

app.use('/sender/accounts', createSenderAccountsRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));
app.use('/sender/domains', createSenderDomainsRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));
app.use('/sender/health', createSenderHealthRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));
app.use('/sender/blacklists', createSenderBlacklistRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));
app.use('/sender/seeds', createSenderSeedRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));

const senderWorkspacePaths = ['/sender', '/sender/seeds', '/sender/reports', '/sender/integrations'];
app.get(senderWorkspacePaths, requireAuth, async (req, res, next) => {
  try {
    const [[counts]] = await db.query('SELECT (SELECT COUNT(*) FROM sender_accounts) AS sender_accounts, (SELECT COUNT(*) FROM sender_domains) AS sender_domains, (SELECT COUNT(*) FROM sender_health_checks) AS health_checks');
    const sections = {
      '/sender': ['Sender overview', 'A consolidated view of registered outbound senders and their health evidence.'],
      '/sender/accounts': ['Sender accounts', 'Register outbound SMTP and supported provider identities independently from inbound Bounce mailboxes.'],
      '/sender/domains': ['Domains & IPs', 'Track sending domains, sending IPs and their verification evidence.'],
      '/sender/health': ['Health checks', 'Review DNS authentication, sender connectivity and deliverability diagnostic results.'],
      '/sender/blacklists': ['Blacklist monitoring', 'Review exact-match blacklist evidence for registered sender domains and IP addresses.'],
      '/sender/seeds': ['Seed mailboxes', 'Manage authorised test recipients used for controlled deliverability diagnostics.'],
      '/sender/reports': ['Health reports', 'Review immutable daily sender-health snapshots and historical check evidence.'],
      '/sender/integrations': ['Integrations', 'Configure approved third-party reputation and deliverability services.']
    };
    const selected = sections[req.path] || sections['/sender'];
    const heading = selected[0];
    const description = selected[1];
    const esc = escapeHtml;
    const body = '<div class="app-shell" data-nav-path="' + req.path + '"><main class="main settings-main sender-main">' +
      '<header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / ' + esc(heading.toUpperCase()) +
      '</p><h1>' + esc(heading) + '</h1><p class="page-description">' + esc(description) + '</p></div>' +
      '<div class="user-menu"><span class="user-avatar">S</span><span>' + esc(req.session.adminEmail || '') +
      '</span><a class="text-link" href="/dashboard">Bounce</a></div></header>' +
      '<section class="sender-intro"><div><span class="sender-kicker">OUTBOUND SENDER HEALTH</span>' +
      '<h2>Know the condition of every sending route.</h2>' +
      '<p>Sender Management is independent of inbound Bounce collection. It monitors sender accounts, domains, IP reputation and controlled delivery diagnostics.</p></div>' +
      '<span class="sender-status">Monitoring setup</span></section>' +
      '<section class="sender-metrics"><article class="metric"><span>Registered senders</span><strong>' +
      Number(counts.sender_accounts || 0).toLocaleString() + '</strong><small>Outbound identities</small></article>' +
      '<article class="metric"><span>Sending domains</span><strong>' + Number(counts.sender_domains || 0).toLocaleString() +
      '</strong><small>Registered domain assets</small></article><article class="metric"><span>Health checks</span><strong>' +
      Number(counts.health_checks || 0).toLocaleString() + '</strong><small>Recorded check executions</small></article></section>' +
      '<section class="sender-next"><div><p class="eyebrow">FOUNDATION STATUS</p><h3>Sender workspace is ready for configuration.</h3>' +
      '<p>Sender accounts, encrypted credentials, and domain/IP inventory are available. DNS, reputation and deliverability checks remain separate implementation stages.</p></div>' +
      '<ul><li>Separate outbound sender registry</li><li>Existing Bounce records remain read-only evidence</li>' +
      '<li>Blacklist enforcement remains dry-run</li><li>Diagnostics restricted to registered seed recipients</li></ul></section>' +
      '<footer>Sender Management · Raaduns operations</footer></main></div>';
    res.set('Cache-Control', 'no-store').type('html').send(layout(heading, body));
  } catch (error) { next(error); }
});

app.use('/campaigns', createCampaignRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }));

app.use((req, res) => res.status(404).send('Page not found.'));
app.use((error, req, res, next) => {
  console.error('[application-error]', error.message);
  if (res.headersSent) return next(error);
  res.status(500).send('An unexpected error occurred.');
});

function layout(title, body) {
  const activeTag = body.match(/<a\b(?=[^>]*\bclass="[^"]*\bactive\b[^"]*")[^>]*>/);
  const activeHref = activeTag && activeTag[0].match(/\bhref="([^"]+)"/);
  const explicitPath = body.match(/data-nav-path="([^"]+)"/);
  const titlePaths = { 'Subscriber database': '/settings/subscriber-database', 'Scan history': '/scan-history', 'Scan run details': '/scan-history', 'Campaign Management': '/campaigns' };
  const navPath = (explicitPath && explicitPath[1]) || (activeHref && activeHref[1]) || titlePaths[title] || '/dashboard';
  const sidebar = renderSidebar(navPath);
  if (/<aside class="sidebar">/.test(body)) body = body.replace(/<aside class="sidebar">[\s\S]*?<\/aside>/, sidebar);
  else if (/class="[^"]*\bapp-shell\b[^"]*"/.test(body)) body = body.replace(/(<div\b[^>]*class="[^"]*\bapp-shell\b[^"]*"[^>]*>)/, '$1' + sidebar);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)} · Bounce</title><link rel="stylesheet" href="/assets/app.css?v=20261204-01"></head><body>${body}</body></html>`;
}
function loginPage(token, message) {
  return layout('Administrator login', `<main class="auth-wrap"><section class="auth-card"><div class="brand-mark">B</div><p class="eyebrow">RAADUNS · EMAIL OPERATIONS</p><h1>Sign in to Bounce</h1><p class="muted">Administrator access only.</p>${message ? `<div class="alert">${escapeHtml(message)}</div>` : ''}<form method="post" action="/login"><input type="hidden" name="_csrf" value="${token}"><label>Email address<input type="email" name="email" autocomplete="username" required maxlength="254"></label><label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="200"></label><button type="submit">Sign in</button></form><p class="footnote">Access is provisioned by an administrator. Registration is disabled.</p></section></main>`);
}
function dashboardPage(email, counts, token) {
  return layout('Overview', `<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a class="active" href="/dashboard">Overview</a><a href="/mailboxes">Mailbox Accounts</a><a href="/bounce-records">Bounce Records</a><a href="/suppression-list">Suppression List</a><a href="/scan-history">Scan History</a><a href="#">Activity Logs</a><a href="/settings/subscriber-database">Subscriber Database</a></nav><div class="sidebar-bottom">Bounce Management</div></aside><main class="main"><header class="topbar"><div><p class="eyebrow">WORKSPACE / OVERVIEW</p><h1>Dashboard</h1></div><div class="user-menu"><span>${escapeHtml(email)}</span><form method="post" action="/logout"><input type="hidden" name="_csrf" value="${token}"><button class="button-secondary" type="submit">Sign out</button></form></div></header><section class="welcome"><div><p class="eyebrow">SYSTEM STATUS</p><h2>Email delivery intelligence, in one place.</h2><p class="muted">Mailbox monitoring and bounce processing will appear here as modules are enabled.</p></div><span class="status-pill">Foundation online</span></section><section class="metrics"><article class="metric"><span>Active inboxes</span><strong>${Number(counts.active_inboxes || 0)}</strong><small>Configured for monitoring</small></article><article class="metric"><span>Bounce records</span><strong>${Number(counts.total_bounces || 0)}</strong><small>Recorded events</small></article><article class="metric"><span>Suppressed addresses</span><strong>${Number(counts.suppressed_addresses || 0)}</strong><small>Currently active suppressions</small></article></section><section class="panel"><div><p class="eyebrow">NEXT IMPLEMENTATION</p><h3>Mailbox monitoring</h3><p class="muted">Manage IMAP accounts, verify TLS connectivity, and enable or pause scheduled bounce scans.</p></div></section><footer>Bounce · Internal administrative system</footer></main></div>`);
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

const scanSchedule = cron.schedule(process.env.SCAN_CRON || '*/5 * * * *', async () => {
  try { const results = await scanAllEnabledInboxes(); console.log('[scheduled-scan]', JSON.stringify(results)); }
  catch (error) { console.error('[scheduled-scan] Failed:', error.message); }
}, { timezone: process.env.TZ || 'UTC' });

const senderSeedSchedule = cron.schedule(process.env.SENDER_SEED_CRON || '45 2 * * *', async () => {
  try {
    const result = await runSeedMailboxTests({ db, logger: console, trigger: 'daily_schedule' });
    console.log('[sender-seed-daily]', JSON.stringify(result));
  } catch (error) { console.error('[sender-seed-daily] Failed:', error.message); }
}, { timezone: process.env.TZ || 'UTC' });

const senderReputationSchedule = cron.schedule(process.env.SENDER_REPUTATION_CRON || '30 2 * * *', async () => {
  try {
    const result = await runDailySenderReputation({ db, logger: console, trigger: 'daily_schedule' });
    console.log('[sender-reputation-daily]', JSON.stringify({ eligibleIps: result.eligibleIps, providerChecks: result.results.length, mxToolboxQuota: result.mxToolboxQuota }));
  } catch (error) { console.error('[sender-reputation-daily] Failed:', error.message); }
}, { timezone: process.env.TZ || 'UTC' });

const retentionSchedule = cron.schedule(process.env.RETENTION_CRON || '17 2 * * *', async () => {
  try {
    const [policies] = await db.query('SELECT id FROM bounce_retention_policies WHERE is_enabled=1 ORDER BY id');
    for (const policy of policies) {
      try { const result = await executePolicy(db, policy.id, 'scheduled'); console.log('[retention-run]', JSON.stringify({ policyId: policy.id, ...result })); }
      catch (error) { console.error('[retention-run] Policy failed:', policy.id, error.message); }
    }
    const [purged] = await db.execute("DELETE a FROM bounce_retention_audit a JOIN bounce_retention_policies p ON p.id=a.policy_id WHERE p.audit_retention_days IS NOT NULL AND a.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL p.audit_retention_days DAY)");
    if (purged.affectedRows) await db.execute('INSERT INTO audit_logs (action,details) VALUES (?,?)', ['retention.audit_pruned', JSON.stringify({ deletedEntries: purged.affectedRows })]);
  } catch (error) { console.error('[retention-scheduler] Failed:', error.message); }
}, { timezone: process.env.TZ || 'UTC' });

const server = app.listen(port, host, () => console.log(`Bounce listening on ${host}:${port}`));
async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down.`);
  scanSchedule.stop();
  retentionSchedule.stop();
  senderReputationSchedule.stop();
  server.close(async () => {
    try { await sessionStore.close(); await db.end(); }
    finally { process.exit(0); }
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
