'use strict';

const express = require('express');
const crypto = require('crypto');
const { ImapFlow } = require('imapflow');
const { encryptMailboxPassword, decryptMailboxPassword } = require('./mailbox-crypto');

function fingerprint(config) {
  return crypto.createHash('sha256').update([config.imap_host, String(config.imap_port), config.encryption || 'tls', config.username, config.password].join('\0')).digest('hex');
}

function createMailboxRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }) {
  const router = express.Router();

  function validate(body, passwordRequired) {
    const config = {
      name: String(body.name || '').trim(),
      email_address: String(body.email_address || '').trim().toLowerCase(),
      imap_host: String(body.imap_host || '').trim(),
      imap_port: Number(body.imap_port || 993),
      username: String(body.username || '').trim(),
      password: String(body.password || ''),
      encryption: String(body.encryption || 'tls').trim().toLowerCase()
    };
    if (!config.name || config.name.length > 120) throw new Error('Enter a mailbox name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.email_address) || config.email_address.length > 254) throw new Error('Enter a valid mailbox email address.');
    if (!['none', 'tls', 'starttls'].includes(config.encryption)) throw new Error('Select a valid IMAP security mode.');
    if (!config.imap_host || config.imap_host.length > 255 || /[\s/]/.test(config.imap_host)) throw new Error('Enter a valid IMAP hostname.');
    if (!Number.isInteger(config.imap_port) || config.imap_port < 1 || config.imap_port > 65535) throw new Error('Enter a valid IMAP port.');
    if (!config.username || config.username.length > 254) throw new Error('Enter an IMAP username.');
    if ((passwordRequired && !config.password) || config.password.length > 512) throw new Error('Enter a valid IMAP password.');
    return config;
  }

  function diagnosticMessage(error, config) {
    let message = String(error && (error.responseText || error.message) || 'Unknown IMAP connection error');
    for (const secret of [config.password, config.username]) if (secret) message = message.split(secret).join('[redacted]');
    message = message.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const code = error && error.code ? String(error.code).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '';
    return (code ? code + ': ' : '') + message.slice(0, 350);
  }

  async function testConfig(c) {
    const client = new ImapFlow({
      host: c.imap_host, port: c.imap_port, secure: c.encryption === 'tls', doSTARTTLS: c.encryption === 'starttls',
      auth: { user: c.username, pass: c.password },
      logger: false, connectionTimeout: 10000, greetingTimeout: 10000,
      socketTimeout: 15000, tls: { rejectUnauthorized: true }
    });
    try {
      await client.connect();
      const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
      return { mailbox: 'INBOX', messages: mailbox.exists };
    } finally {
      if (client.usable) await client.logout().catch(() => {});
    }
  }

  function stepper(active) {
    return '<ol class="wizard-steps" aria-label="Mailbox setup progress">' +
      [['Identity','01'],['Server','02'],['Login','03'],['Verify','04'],['Activate','05']].map((s,i) =>
        '<li class="' + (i + 1 === active ? 'current' : i + 1 < active ? 'complete' : '') + '"><span>' + s[1] + '</span><small>' + s[0] + '</small></li>'
      ).join('') + '</ol>';
  }

  function page(req, rows, message = '', error = '', editing = null) {
    const e = escapeHtml;
    const token = csrfToken(req);
    const v = key => e(editing && editing[key] != null ? editing[key] : '');
    const verified = Boolean(editing && editing.connection_verified_at && editing.connection_verified_hash);
    const notice = message ? '<div class="notice success" role="status">' + e(message) + '</div>' : '';
    const problem = error ? '<div class="notice error" role="alert">' + e(error) + '</div>' : '';
    const securityValue = editing && ['none','tls','starttls'].includes(editing.encryption) ? editing.encryption : 'tls';
    const form = '<section class="settings-card wizard-card">' +
      '<div class="wizard-intro"><div><span class="eyebrow">MAILBOX CONFIGURATION</span><h2>' + (editing ? 'Review mailbox settings' : 'Connect a mailbox') + '</h2><p>Complete each step. Bounce will not scan this mailbox until its connection has been verified and you activate it.</p></div><span class="wizard-lock">IMAP security</span></div>' +
      stepper(1) +
      '<form id="mailbox-wizard" method="post" action="/mailboxes/test" novalidate><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + v('id') + '">' +
      '<fieldset class="wizard-panel" data-panel="1"><legend>01 · Mailbox identity</legend><p class="wizard-help">Give this mailbox a clear name so it is easy to identify in scan history.</p><div class="field-grid"><label class="field">Mailbox name<input name="name" required maxlength="120" value="' + v('name') + '" placeholder="e.g. Main bounce inbox" autocomplete="off"></label><label class="field">Mailbox email address<input type="email" name="email_address" required maxlength="254" value="' + v('email_address') + '" placeholder="bounces@yourdomain.com" autocomplete="email"></label></div><div class="wizard-actions"><span></span><button type="button" class="button-primary" data-next>Continue to server</button></div></fieldset>' +
      '<fieldset class="wizard-panel" data-panel="2" hidden><legend>02 · Incoming mail server</legend><p class="wizard-help">Use the IMAP server and security mode supplied by your email provider.</p><div class="field-grid"><label class="field full">IMAP hostname<input name="imap_host" required maxlength="255" value="' + v('imap_host') + '" placeholder="imap.yourdomain.com" autocomplete="off"><span class="field-hint">Usually imap.yourdomain.com or the provider-specific IMAP hostname.</span></label><label class="field">IMAP port<input type="number" name="imap_port" required min="1" max="65535" value="' + (v('imap_port') || '993') + '"></label><label class="field">Connection security<select name="encryption" required><option value="tls" ' + (securityValue === 'tls' ? 'selected' : '') + '>SSL/TLS (implicit TLS)</option><option value="starttls" ' + (securityValue === 'starttls' ? 'selected' : '') + '>STARTTLS (upgrade to TLS)</option><option value="none" ' + (securityValue === 'none' ? 'selected' : '') + '>None (unencrypted)</option></select><span class="field-hint">None sends mailbox credentials without transport encryption. Use only on a trusted network/server.</span></label></div><div class="wizard-actions"><button type="button" class="button-secondary" data-back>Back</button><button type="button" class="button-primary" data-next>Continue to login</button></div></fieldset>' +
      '<fieldset class="wizard-panel" data-panel="3" hidden><legend>03 · Mailbox authentication</legend><p class="wizard-help">Use the full mailbox username. If your provider requires an app password, enter that instead of your normal account password.</p><div class="field-grid"><label class="field full">IMAP username<input name="username" required maxlength="254" value="' + v('username') + '" autocomplete="username" placeholder="bounces@yourdomain.com"></label><label class="field full">Mailbox password<input type="password" name="password" ' + (editing ? '' : 'required') + ' maxlength="512" autocomplete="new-password" placeholder="' + (editing ? 'Enter a new password only to replace the saved one' : 'Mailbox password or app password') + '"><span class="field-hint">' + (editing ? 'Leave blank to retain the saved password.' : 'Encrypted before storage. Never shown again after saving.') + '</span></label></div><div class="wizard-actions"><button type="button" class="button-secondary" data-back>Back</button><button type="button" class="button-primary" data-next>Review connection</button></div></fieldset>' +
      '<fieldset class="wizard-panel" data-panel="4" hidden><legend>04 · Verify connection</legend><p class="wizard-help">Run a live check against the details above. This verifies the selected connection mode, mailbox authentication and read-only access to INBOX.</p><div class="verification-list"><div><span class="verification-number">1</span><span><strong>Connection security</strong><small>The selected security mode is applied; TLS modes validate certificates.</small></span></div><div><span class="verification-number">2</span><span><strong>Authentication</strong><small>Credentials are checked with the IMAP server.</small></span></div><div><span class="verification-number">3</span><span><strong>INBOX access</strong><small>Opened read-only; source messages are not changed.</small></span></div></div><div class="verification-result ' + (verified ? 'passed' : '') + '"><strong>' + (verified ? 'Connection previously verified' : 'Verification required') + '</strong><span>' + (verified ? 'Saved configuration has a successful verification record. Re-test after changing any connection details.' : 'No mailbox scan will start until verification succeeds and you activate the mailbox.') + '</span></div><div class="wizard-actions"><button type="button" class="button-secondary" data-back>Back</button><button type="button" class="button-primary" data-next>Continue to final review</button></div></fieldset>' +
      '<fieldset class="wizard-panel" data-panel="5" hidden><legend>05 · Review and activate</legend><p class="wizard-help">A successful test saves the mailbox in paused mode. Activation is a separate, explicit action.</p><div class="activation-summary"><div><span>Mailbox</span><strong>' + (v('name') || 'Your mailbox') + '</strong></div><div><span>Activation policy</span><strong>Manual activation after verification</strong></div><div><span>Historical import</span><strong>All existing INBOX messages · batches of 100</strong></div></div><div class="verification-result"><strong>Ready when verified</strong><span>After a successful test, return to the mailbox list and use Activate. A failed test cannot be activated.</span></div><div class="wizard-actions"><button type="button" class="button-secondary" data-back>Back</button><button type="submit" class="button-primary">Test connection and save paused</button></div></fieldset>' +
      '</form></section>';

    const list = rows.length ? rows.map(row => {
      const isVerified = Boolean(row.connection_verified_at && row.connection_verified_hash);
      const status = row.is_enabled ? '<span class="status-pill">Active</span>' : '<span class="status-pill inactive">Paused</span>';
      const verification = isVerified ? '<span class="verification-chip good">Connection verified</span>' : '<span class="verification-chip pending">Not verified</span>';
      return '<article class="mailbox-row"><div class="mailbox-meta"><strong>' + e(row.name) + '</strong><span>' + e(row.email_address) + '</span><small>' + e(row.imap_host) + ':' + Number(row.imap_port) + ' · ' + e(row.encryption || 'tls').toUpperCase() + ' · ' + (row.last_scan_at ? 'Last scan ' + e(row.last_scan_at) : 'Not scanned yet') + '</small><div class="mailbox-statuses">' + status + verification + '</div>' + (row.connection_test_message ? '<small class="mailbox-test-message">' + e(row.connection_test_message) + '</small>' : '') + '</div><div class="mailbox-actions"><a class="button-secondary action-link" href="/mailboxes?edit=' + Number(row.id) + '">Configure</a>' +
        (row.is_enabled
          ? '<form method="post" action="/mailboxes/pause"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-secondary" type="submit">Pause</button></form>'
          : '<form method="post" action="/mailboxes/activate"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-primary" type="submit" ' + (isVerified ? '' : 'disabled title="Test this mailbox successfully before activation"') + '>Activate</button></form>') +
        '<form method="post" action="/mailboxes/delete" onsubmit="return confirm(\'Remove this mailbox? Historical records prevent removal.\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-danger" type="submit">Remove</button></form></div></article>';
    }).join('') : '<div class="empty-mailboxes"><div class="empty-mailbox-icon">✉</div><h3>No mailboxes connected yet</h3><p>Start by adding the inbox that receives your delivery failure notifications. You can test it before enabling any scans.</p></div>';

    const body = '<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a href="/dashboard">Overview</a><a class="active" href="/mailboxes">Mailbox Accounts</a><a href="/bounce-records">Bounce Records</a><a href="#">Suppression List</a><a href="/scan-history">Scan History</a><a href="#">Activity Logs</a><div class="nav-section">CONFIGURATION</div><a href="/settings/subscriber-database">Subscriber Database</a></nav><div class="sidebar-bottom">Bounce Management</div></aside><main class="main settings-main"><header class="topbar settings-topbar"><div><p class="eyebrow">CONFIGURATION / MAILBOXES</p><h1>Mailbox accounts</h1><p class="page-description">Connect and verify the inboxes Bounce monitors for delivery failures.</p></div><div class="user-menu"><span class="user-avatar">R</span><span>' + e(req.session.adminEmail || '') + '</span><a class="text-link" href="/dashboard">Dashboard</a></div></header>' + notice + problem + '<div class="settings-layout mailbox-layout"><section class="settings-content">' + form + '<div class="settings-section-heading mailbox-heading"><div><h2>Connected mailboxes</h2><p>Only verified and activated mailboxes enter scheduled scans.</p></div></div><div class="mailbox-list">' + list + '</div></section><aside class="settings-aside"><div class="aside-card"><h3>Setup checklist</h3><ol class="setup-checklist"><li>Enter mailbox identity</li><li>Configure IMAP server and security mode</li><li>Enter mailbox credentials</li><li>Verify connection and INBOX</li><li>Activate when ready</li></ol></div><div class="aside-card"><h3>Processing safeguards</h3><ul><li>Read-only IMAP access</li><li>TLS certificate validation when TLS is selected</li><li>Credentials encrypted at rest</li><li>New mailboxes remain paused</li><li>Historical import runs in batches of 100</li></ul></div></aside></div><footer>Bounce · Internal administrative system</footer></main></div>';
    return layout('Mailbox accounts', body).replace('</body>', '<script src="/assets/mailbox-wizard.js?v=20261202-4" defer></script></body>');
  }

  async function listMailboxes() {
    const [rows] = await db.query('SELECT id, name, email_address, imap_host, imap_port, is_enabled, last_scan_at, last_scan_status, connection_verified_at, connection_verified_hash, connection_test_status, connection_test_message FROM bounce_inboxes ORDER BY created_at DESC');
    return rows;
  }

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const rows = await listMailboxes();
      const editId = Number(req.query.edit);
      const editing = Number.isSafeInteger(editId) && editId > 0
        ? (await db.execute('SELECT id, name, email_address, imap_host, imap_port, encryption, username, connection_verified_at, connection_verified_hash, connection_test_status, connection_test_message FROM bounce_inboxes WHERE id = ? LIMIT 1', [editId]))[0][0]
        : null;
      const notice = req.session.mailboxNotice || '';
      const error = req.session.mailboxError || '';
      delete req.session.mailboxNotice;
      delete req.session.mailboxError;
      res.set('Cache-Control', 'no-store').type('html').send(page(req, rows, notice, error, editing));
    } catch (error) { next(error); }
  });

  router.post('/test', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id || 0);
      const c = validate(req.body, !id);
      if (id && !c.password) {
        const [saved] = await db.execute('SELECT password_ciphertext FROM bounce_inboxes WHERE id = ? LIMIT 1', [id]);
        if (!saved.length) throw new Error('Mailbox not found.');
        c.password = decryptMailboxPassword(saved[0].password_ciphertext);
      }
      const [duplicates] = await db.execute('SELECT id FROM bounce_inboxes WHERE email_address = ? AND id <> ? LIMIT 1', [c.email_address, id]);
      if (duplicates.length) throw new Error('That email address is already configured.');

      const cipher = encryptMailboxPassword(c.password);
      let inboxId = id;
      if (id) {
        const [existing] = await db.execute('SELECT id FROM bounce_inboxes WHERE id = ? LIMIT 1', [id]);
        if (!existing.length) throw new Error('Mailbox not found.');
        await db.execute(
          'UPDATE bounce_inboxes SET name=?, email_address=?, imap_host=?, imap_port=?, encryption=?, username=?, password_ciphertext=?, is_enabled=0, connection_verified_at=NULL, connection_verified_hash=NULL, connection_test_status=?, connection_test_message=NULL WHERE id=?',
          [c.name,c.email_address,c.imap_host,c.imap_port,c.encryption,c.username,cipher,'testing',id]
        );
      } else {
        const [inserted] = await db.execute(
          'INSERT INTO bounce_inboxes (name,email_address,imap_host,imap_port,encryption,username,password_ciphertext,is_enabled,connection_test_status) VALUES (?,?,?,?,?,?,?,0,?)',
          [c.name,c.email_address,c.imap_host,c.imap_port,c.encryption,c.username,cipher,'testing']
        );
        inboxId = inserted.insertId;
      }

      try {
        const result = await testConfig(c);
        await db.execute(
          'UPDATE bounce_inboxes SET connection_verified_at=NOW(), connection_verified_hash=?, connection_test_status=?, connection_test_message=? WHERE id=?',
          [fingerprint(c),'passed','Connection, authentication and read-only INBOX access verified ('+result.messages+' messages).',inboxId]
        );
        await audit(req, 'mailbox.connection_test_succeeded', { inboxId, email: c.email_address, host: c.imap_host, messages: result.messages });
        req.session.mailboxNotice = 'Connection verified successfully. Mailbox remains paused. Use Activate when you are ready to start scanning.';
      } catch (testError) {
        await db.execute(
          'UPDATE bounce_inboxes SET connection_test_status=?, connection_test_message=? WHERE id=?',
          ['failed',diagnosticMessage(testError,c),inboxId]
        );
        await audit(req, 'mailbox.connection_test_failed', { inboxId, host: c.imap_host });
        req.session.mailboxError = 'Connection test failed: ' + diagnosticMessage(testError,c) + ' The mailbox remains paused. Correct the settings and retry.';
      }
    } catch (error) {
      await audit(req, 'mailbox.connection_test_failed');
      req.session.mailboxError = error.message.startsWith('Enter ') || ['That email address is already configured.','Mailbox not found.'].includes(error.message)
        ? error.message
        : 'Mailbox could not be saved for testing. Check the details and try again.';
    }
    res.redirect(303, '/mailboxes');
  });

  router.post('/save', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id || 0);
      const c = validate(req.body, !id);
      if (id) {
        const [existing] = await db.execute('SELECT id, password_ciphertext, imap_host, imap_port, username, email_address FROM bounce_inboxes WHERE id = ? LIMIT 1', [id]);
        if (!existing.length) throw new Error('Mailbox not found.');
        const prior = await db.execute('SELECT id FROM bounce_inboxes WHERE email_address = ? AND id <> ? LIMIT 1', [c.email_address,id]);
        if (prior[0].length) throw new Error('That email address is already configured.');
        const old = existing[0];
        const changed = old.email_address !== c.email_address || old.imap_host !== c.imap_host || Number(old.imap_port) !== c.imap_port || old.username !== c.username || Boolean(c.password);
        const cipher = c.password ? encryptMailboxPassword(c.password) : old.password_ciphertext;
        await db.execute(
          'UPDATE bounce_inboxes SET name=?, email_address=?, imap_host=?, imap_port=?, encryption=?, username=?, password_ciphertext=?, is_enabled=IF(?,0,is_enabled), connection_verified_at=IF(?,NULL,connection_verified_at), connection_verified_hash=IF(?,NULL,connection_verified_hash), connection_test_status=IF(?,"not_tested",connection_test_status), connection_test_message=IF(?,NULL,connection_test_message) WHERE id=?',
          [c.name,c.email_address,c.imap_host,c.imap_port,c.encryption,c.username,cipher,changed?1:0,changed?1:0,changed?1:0,changed?1:0,changed?1:0,id]
        );
      } else {
        const [dup] = await db.execute('SELECT id FROM bounce_inboxes WHERE email_address=? LIMIT 1',[c.email_address]);
        if (dup.length) throw new Error('That email address is already configured.');
        await db.execute(
          'INSERT INTO bounce_inboxes (name,email_address,imap_host,imap_port,encryption,username,password_ciphertext,is_enabled) VALUES (?,?,?,?,?,?,?,0)',
          [c.name,c.email_address,c.imap_host,c.imap_port,c.encryption,c.username,encryptMailboxPassword(c.password)]
        );
      }
      await audit(req, id ? 'mailbox.updated' : 'mailbox.created', { inboxId:id||null,email:c.email_address,host:c.imap_host });
      req.session.mailboxNotice = 'Mailbox saved paused. Run the connection test before activation.';
    } catch (error) {
      req.session.mailboxError = error.message.startsWith('Enter ') || ['Mailbox not found.','That email address is already configured.'].includes(error.message)
        ? error.message : 'Mailbox could not be saved. Check the details and try again.';
    }
    res.redirect(303, '/mailboxes');
  });

  router.post('/activate', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid mailbox.');
      const [rows] = await db.execute('SELECT * FROM bounce_inboxes WHERE id=? LIMIT 1',[id]);
      if (!rows.length) throw new Error('Mailbox not found.');
      const row = rows[0];
      const config = { imap_host:row.imap_host, imap_port:Number(row.imap_port), encryption:row.encryption || 'tls', username:row.username, password:decryptMailboxPassword(row.password_ciphertext) };
      if (!row.connection_verified_at || !row.connection_verified_hash || row.connection_verified_hash !== fingerprint(config)) {
        throw new Error('Activation blocked. Test the current mailbox configuration successfully first.');
      }
      await db.execute('UPDATE bounce_inboxes SET is_enabled=1 WHERE id=?',[id]);
      await audit(req,'mailbox.activated',{inboxId:id,email:row.email_address});
      req.session.mailboxNotice = 'Mailbox activated. It is now eligible for scheduled scans.';
    } catch (error) { req.session.mailboxError = error.message; }
    res.redirect(303,'/mailboxes');
  });

  router.post('/pause', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id=Number(req.body.id);
      if (!Number.isSafeInteger(id)||id<1) throw new Error('Invalid mailbox.');
      const [result]=await db.execute('UPDATE bounce_inboxes SET is_enabled=0 WHERE id=?',[id]);
      if (!result.affectedRows) throw new Error('Mailbox not found.');
      await audit(req,'mailbox.paused',{inboxId:id});
      req.session.mailboxNotice='Mailbox paused. Scheduled scans will skip it.';
    } catch(error){req.session.mailboxError=error.message;}
    res.redirect(303,'/mailboxes');
  });

  router.post('/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id=Number(req.body.id);
      if(!Number.isSafeInteger(id)||id<1) throw new Error('Invalid mailbox.');
      const [counts]=await db.execute('SELECT (SELECT COUNT(*) FROM bounce_processing WHERE inbox_id=?) AS processed,(SELECT COUNT(*) FROM bounce_scan_logs WHERE inbox_id=?) AS scans',[id,id]);
      if(!counts.length) throw new Error('Mailbox not found.');
      if(Number(counts[0].processed)||Number(counts[0].scans)) throw new Error('This mailbox has processing history. Pause it instead; history is retained.');
      await db.execute('DELETE FROM bounce_inboxes WHERE id=?',[id]);
      await audit(req,'mailbox.deleted',{inboxId:id});
      req.session.mailboxNotice='Mailbox removed.';
    } catch(error){req.session.mailboxError=error.message;}
    res.redirect(303,'/mailboxes');
  });

  return router;
}

module.exports = { createMailboxRouter, fingerprint };
