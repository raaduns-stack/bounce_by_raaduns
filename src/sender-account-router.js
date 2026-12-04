'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { ImapFlow } = require('imapflow');
const { encryptSenderSecret, decryptSenderSecret } = require('./sender-crypto');
const nodemailer = require('nodemailer');
const { smtpOptions } = require('./sender-seed-testing');
const { encryptMailboxPassword } = require('./mailbox-crypto');
const { createSenderOAuthRouter } = require('./sender-oauth-router');
const { syncSenderDomain, discoverSmtpEndpointAddresses, syncDiscoveredSmtpEndpoints } = require('./sender-infrastructure');
const { discoverSenderDomain } = require('./sender-discovery');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TRANSPORTS = ['smtp', 'provider_api'];
const SECURITY_MODES = ['tls', 'starttls', 'none'];
const SMTP_PRESETS = {
  custom_smtp: { label: 'Custom SMTP', host: '', port: 587, security: 'starttls' },
  gmail_smtp: { label: 'Gmail SMTP', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  microsoft_smtp: { label: 'Microsoft 365 SMTP', host: 'smtp.office365.com', port: 587, security: 'starttls' },
  amazon_ses_smtp: { label: 'Amazon SES SMTP', host: '', port: 587, security: 'starttls' },
  sendgrid_smtp: { label: 'SendGrid SMTP', host: 'smtp.sendgrid.net', port: 587, security: 'starttls' },
  mailgun_smtp: { label: 'Mailgun SMTP', host: '', port: 587, security: 'starttls' },
  brevo_smtp: { label: 'Brevo SMTP', host: 'smtp-relay.brevo.com', port: 587, security: 'starttls' }
};

function validateSenderAccount(body, requireSecret = true) {
  const value = {
    name: String(body.name || '').trim(),
    sender_email: String(body.sender_email || '').trim().toLowerCase(),
    transport_type: String(body.transport_type || 'smtp').trim().toLowerCase(),
    provider: String(body.provider || '').trim(),
    host: String(body.host || '').trim(),
    port: Number(body.port || 587),
    security_mode: String(body.security_mode || 'starttls').trim().toLowerCase(),
    username: String(body.username || '').trim(),
    secret: String(body.secret || '')
  };
  if (!value.name || value.name.length > 160) throw new Error('Enter a sender account name (maximum 160 characters).');
  if (!EMAIL_RE.test(value.sender_email) || value.sender_email.length > 254) throw new Error('Enter a valid sender email address.');
  if (!TRANSPORTS.includes(value.transport_type)) throw new Error('Select a supported sender connection method.');
  if (value.transport_type === 'smtp') {
    if (!value.host || value.host.length > 255 || /[\s/]/.test(value.host)) throw new Error('Enter a valid SMTP hostname.');
    if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('Enter a valid SMTP port.');
    if (!SECURITY_MODES.includes(value.security_mode)) throw new Error('Select a valid SMTP security mode.');
    if (!value.username || value.username.length > 255) throw new Error('Enter the SMTP authentication username.');
    value.provider = value.provider || 'custom_smtp';
    if (value.provider.length > 64 || !/^[a-zA-Z0-9_. -]+$/.test(value.provider)) throw new Error('Enter a valid SMTP provider label.');
  } else {
    if (!value.provider || value.provider.length > 64 || !/^[a-zA-Z0-9_. -]+$/.test(value.provider)) throw new Error('Enter a valid provider name.');
    value.host = '';
    value.port = null;
    value.security_mode = '';
  }
  if (value.secret.length > 2048 || (requireSecret && !value.secret)) {
    throw new Error(value.transport_type === 'smtp' ? 'Enter the SMTP password or app password.' : 'Enter the provider API token or secret.');
  }
  return value;
}

function validateBounceMailbox(body) {
  const value = {
    name: String(body.imap_name || body.name || '').trim(),
    email_address: String(body.sender_email || '').trim().toLowerCase(),
    imap_host: String(body.imap_host || '').trim(),
    imap_port: Number(body.imap_port || 993),
    encryption: String(body.imap_security || 'tls').trim().toLowerCase(),
    username: String(body.imap_username || '').trim(),
    password: String(body.imap_password || '')
  };
  if (!value.name || value.name.length > 120) throw new Error('Enter a Bounce mailbox name (maximum 120 characters).');
  if (!EMAIL_RE.test(value.email_address) || value.email_address.length > 254) throw new Error('Enter a valid sender email address for Bounce.');
  if (!value.imap_host || value.imap_host.length > 255 || /[\s/]/.test(value.imap_host)) throw new Error('Enter a valid IMAP hostname.');
  if (!Number.isInteger(value.imap_port) || value.imap_port < 1 || value.imap_port > 65535) throw new Error('Enter a valid IMAP port.');
  if (!['none','tls','starttls'].includes(value.encryption)) throw new Error('Select a valid IMAP security mode.');
  if (!value.username || value.username.length > 254) throw new Error('Enter the IMAP mailbox username.');
  if (!value.password || value.password.length > 512) throw new Error('Enter the IMAP mailbox password. This is separate from the SMTP/API credential.');
  return value;
}

async function verifyBounceMailbox(config) {
  const client = new ImapFlow({
    host: config.imap_host,
    port: config.imap_port,
    secure: config.encryption === 'tls',
    doSTARTTLS: config.encryption === 'starttls',
    auth: { user: config.username, pass: config.password },
    logger: false,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: { rejectUnauthorized: true }
  });
  try {
    await client.connect();
    const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
    return { messages: mailbox.exists };
  } finally {
    if (client.usable) await client.logout().catch(() => {});
  }
}

function bounceMailboxFingerprint(config) {
  return crypto.createHash('sha256').update([
    config.imap_host, String(config.imap_port), config.encryption,
    config.username, config.password
  ].join('\0')).digest('hex');
}

function smtpFingerprint(value, secret) { return crypto.createHash('sha256').update([value.host, String(value.port), value.security_mode, value.username, secret].join('\0')).digest('hex'); }

function safeSmtpDiagnostic(error, secret, username) {
  let message = String(error && (error.responseText || error.message) || 'SMTP authentication failed');
  for (const value of [secret, username]) if (value) message = message.split(value).join('[redacted]');
  message = message.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 420);
  const code = error && error.code ? String(error.code).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '';
  return (code ? code + ': ' : '') + message;
}

function createSenderAccountsRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout, imapTester = verifyBounceMailbox, smtpTester = async options => { const transporter = nodemailer.createTransport(options); try { await transporter.verify(); } finally { transporter.close(); } } }) {
  const router = express.Router();
  const e = escapeHtml;
  router.use('/oauth', createSenderOAuthRouter({ db, requireAuth, verifyCsrf, audit }));

  function renderPage(req, rows, message = '', error = '', editing = null) {
    const token = csrfToken(req);
    const val = key => e(editing && editing[key] != null ? editing[key] : '');
    const smtp = !editing || editing.transport_type === 'smtp';
    const provider = editing && editing.provider ? editing.provider : 'custom_smtp';
    const preset = SMTP_PRESETS[provider] || SMTP_PRESETS.custom_smtp;
    const security = editing && SECURITY_MODES.includes(editing.security_mode) ? editing.security_mode : 'starttls';
    const notice = message ? '<div class="notice success" role="status">' + e(message) + '</div>' : '';
    const problem = error ? '<div class="notice error" role="alert">' + e(error) + '</div>' : '';
    const selected = key => provider === key ? ' selected' : '';
    const form = '<section class="sender-connect-card"><div class="sender-connect-heading"><div><span class="eyebrow">SENDER CONFIGURATION</span><h2>' + (editing ? 'Edit sender connection' : 'Connect an email sender') + '</h2><p>Choose the provider first. The setup fields adapt to the connection method you select.</p></div><span class="sender-stage-pill">No sending in this stage</span></div>' +
      '<div class="sender-provider-grid" role="group" aria-label="Choose email provider">' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'gmail_smtp' ? ' selected' : '') + '" data-provider="gmail_oauth"><span class="sender-provider-mark google-mark">G</span><span><strong>Gmail / Workspace</strong><small>Connect securely with Google OAuth 2.0</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'microsoft_smtp' ? ' selected' : '') + '" data-provider="microsoft_oauth"><span class="sender-provider-mark microsoft-mark">▦</span><span><strong>Microsoft 365</strong><small>Connect securely with Microsoft OAuth 2.0</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'amazon_ses_smtp' ? ' selected' : '') + '" data-provider="amazon_ses_smtp"><span class="sender-provider-mark aws-mark">aws</span><span><strong>Amazon SES</strong><small>Regional SMTP credentials</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'sendgrid_smtp' ? ' selected' : '') + '" data-provider="sendgrid_smtp"><span class="sender-provider-mark sendgrid-mark">S</span><span><strong>SendGrid</strong><small>SMTP credentials or API key</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'mailgun_smtp' ? ' selected' : '') + '" data-provider="mailgun_smtp"><span class="sender-provider-mark mailgun-mark">M</span><span><strong>Mailgun</strong><small>Domain SMTP credentials or API</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'brevo_smtp' ? ' selected' : '') + '" data-provider="brevo_smtp"><span class="sender-provider-mark brevo-mark">B</span><span><strong>Brevo</strong><small>SMTP relay credentials or API</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (smtp && provider === 'custom_smtp' ? ' selected' : '') + '" data-provider="custom_smtp"><span class="sender-provider-mark custom-mark">↗</span><span><strong>Other SMTP</strong><small>Any standards-compliant SMTP server</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (!smtp && provider === 'amazon_ses_api' ? ' selected' : '') + '" data-provider="amazon_ses_api"><span class="sender-provider-mark aws-mark">aws</span><span><strong>Amazon SES API</strong><small>API credentials · adapter pending</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (!smtp && provider === 'sendgrid_api' ? ' selected' : '') + '" data-provider="sendgrid_api"><span class="sender-provider-mark sendgrid-mark">S</span><span><strong>SendGrid API</strong><small>API key · adapter pending</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (!smtp && provider === 'mailgun_api' ? ' selected' : '') + '" data-provider="mailgun_api"><span class="sender-provider-mark mailgun-mark">M</span><span><strong>Mailgun API</strong><small>API key · adapter pending</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (!smtp && provider === 'brevo_api' ? ' selected' : '') + '" data-provider="brevo_api"><span class="sender-provider-mark brevo-mark">B</span><span><strong>Brevo API</strong><small>API key · adapter pending</small></span></button>' +
      '<button type="button" class="sender-provider-card' + (!smtp && !['amazon_ses_api','sendgrid_api','mailgun_api','brevo_api'].includes(provider) ? ' selected' : '') + '" data-provider="provider_api"><span class="sender-provider-mark api-mark">API</span><span><strong>Other email API</strong><small>Provider API token</small></span></button></div>' +
      '<form method="post" action="/sender/accounts/save" autocomplete="off" id="sender-account-form"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + val('id') + '">' +
      '<input type="hidden" name="transport_type" id="sender-transport" value="' + (smtp ? 'smtp' : 'provider_api') + '">' +
      '<div class="sender-form-section"><div class="sender-section-title"><span class="sender-step">1</span><div><strong>Sender identity</strong><small>How this account will appear to recipients</small></div></div><div class="sender-form-grid">' +
      '<label class="field">Connection name<input name="name" maxlength="160" required value="' + val('name') + '" placeholder="e.g. Main transactional sender"></label>' +
      '<label class="field">From email address<input name="sender_email" type="email" maxlength="254" required value="' + val('sender_email') + '" placeholder="mail@yourdomain.com"></label></div></div>' +
      '<div class="sender-form-section" id="sender-smtp-section"><div class="sender-section-title"><span class="sender-step">2</span><div><strong>Connection details</strong><small>Provider-specific SMTP configuration</small></div></div><div class="sender-form-grid">' +
      '<label class="field">SMTP provider<select name="provider" id="sender-provider"><option value="custom_smtp"' + selected('custom_smtp') + '>Other SMTP</option><option value="gmail_smtp"' + selected('gmail_smtp') + '>Gmail SMTP (manual)</option><option value="microsoft_smtp"' + selected('microsoft_smtp') + '>Microsoft 365 SMTP (manual)</option><option value="amazon_ses_smtp"' + selected('amazon_ses_smtp') + '>Amazon SES</option><option value="sendgrid_smtp"' + selected('sendgrid_smtp') + '>SendGrid</option><option value="mailgun_smtp"' + selected('mailgun_smtp') + '>Mailgun</option><option value="brevo_smtp"' + selected('brevo_smtp') + '>Brevo</option></select></label>' +
      '<label class="field">SMTP hostname<input name="host" id="sender-host" maxlength="255" value="' + val('host') + '" placeholder="' + e(preset.host || 'smtp.provider.com') + '" required></label>' +
      '<label class="field">SMTP port<input name="port" id="sender-port" type="number" min="1" max="65535" value="' + (val('port') || String(preset.port)) + '" required></label>' +
      '<label class="field">Connection security<select name="security_mode" id="sender-security"><option value="starttls"' + (security === 'starttls' ? ' selected' : '') + '>STARTTLS (recommended)</option><option value="tls"' + (security === 'tls' ? ' selected' : '') + '>Implicit TLS</option><option value="none"' + (security === 'none' ? ' selected' : '') + '>None (insecure)</option></select></label>' +
      '<label class="field">SMTP username<input name="username" maxlength="255" value="' + val('username') + '" placeholder="Provider-issued username" required></label>' +
      '<label class="field sender-secret-field">' + (editing ? 'Replace password / credential (optional)' : 'SMTP password / app password') + '<input name="secret" type="password" maxlength="2048" autocomplete="new-password" ' + (editing ? '' : 'required') + ' placeholder="' + (editing ? 'Leave blank to retain saved credential' : 'Enter provider-issued credential') + '"><span class="field-hint">Encrypted before storage. Never displayed again.</span></label></div></div>' +
      '<div class="sender-form-section" id="sender-api-section" hidden><div class="sender-section-title"><span class="sender-step">2</span><div><strong>API connection</strong><small>Use a provider-issued API key. Sending adapters are not yet active.</small></div></div><div class="sender-form-grid">' +
      '<label class="field">Provider name<input name="api_provider" id="sender-api-provider" maxlength="64" value="' + (!smtp ? val('provider') : '') + '" placeholder="e.g. Postmark"></label>' +
      '<label class="field sender-secret-field">API key / token<input name="api_secret" id="sender-api-secret" type="password" maxlength="2048" autocomplete="new-password" ' + (!smtp && !editing ? 'required' : 'disabled') + ' placeholder="Paste provider API key"><span class="field-hint">Stored using authenticated encryption. Never returned to the browser.</span></label></div></div>' +
      '<div class="sender-form-section sender-oauth-section" id="sender-oauth-section" hidden><div class="sender-section-title"><span class="sender-step">2</span><div><strong>Secure provider authorisation</strong><small>Sign in directly with your email provider. Bounce never asks for your mailbox password.</small></div></div><p class="field-hint">The provider account must match the From email address above. Refresh tokens are encrypted at rest. The sender is saved paused and no email is sent during connection.</p></div>' +
      '<div class="sender-form-section sender-bounce-link-section"><div class="sender-section-title"><span class="sender-step">3</span><div><strong>Optional Bounce integration</strong><small>Available for every SMTP or API provider. Incoming mail uses separate IMAP credentials.</small></div></div><label class="sender-bounce-toggle"><input type="checkbox" name="also_add_to_bounce" id="sender-add-bounce" value="1"><span><strong>Also configure this sender identity in Bounce Management</strong><small>Creates a separate paused Bounce inbox and verifies read-only INBOX access. It does not reuse your SMTP password or provider API key.</small></span></label><div class="sender-bounce-fields" id="sender-bounce-fields" hidden><div class="sender-form-grid"><label class="field">IMAP hostname<input name="imap_host" id="sender-imap-host" maxlength="255" placeholder="imap.yourdomain.com" disabled></label><label class="field">IMAP port<input name="imap_port" type="number" min="1" max="65535" value="993" disabled></label><label class="field">IMAP security<select name="imap_security" disabled><option value="tls">SSL/TLS (recommended)</option><option value="starttls">STARTTLS</option><option value="none">None (insecure)</option></select></label><label class="field">IMAP username<input name="imap_username" maxlength="254" placeholder="Full mailbox email address" disabled></label><label class="field sender-secret-field">IMAP mailbox password<input name="imap_password" type="password" maxlength="512" autocomplete="new-password" placeholder="Separate incoming mailbox password" disabled><span class="field-hint">Encrypted with the Bounce mailbox key. Never reused from SMTP/API credentials.</span></label><label class="field">Bounce mailbox name<input name="imap_name" maxlength="120" value="' + val('name') + '" placeholder="e.g. Main bounce inbox" disabled></label></div><p class="field-hint">A successful IMAP test creates the inbox as verified but paused. A failed test is recorded as failed and remains paused. Activation is always a separate action in Bounce.</p></div></div>' +
      '<div class="sender-form-actions"><div><strong>Account status: ' + (editing ? e(editing.status) : 'Paused by default') + '</strong><small>Saving does not test SMTP or send email. Optional Bounce setup performs read-only IMAP verification only.</small></div><button class="button-primary" type="submit">' + (editing ? 'Save connection' : 'Save sender connection') + '</button></div></form></section>';

    const tableRows = rows.length ? rows.map(row => {
      const status = row.status === 'enabled' ? '<span class="sender-account-state enabled">Enabled</span>' : '<span class="sender-account-state paused">Paused</span>';
      const providerName = String(row.provider || '').replace(/_/g, ' ');
      const transport = row.transport_type === 'smtp' ? e(providerName) + ' · SMTP' : row.transport_type === 'oauth' ? (row.provider === 'gmail_oauth' ? 'Google OAuth 2.0' : 'Microsoft OAuth 2.0') : 'Provider API · ' + e(row.provider || 'Unspecified');
      const credentialIcon = Number(row.has_credential) ? '<span class="sender-credential-icon is-protected" role="img" aria-label="Credential protected" title="Credential protected"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/></svg></span>' : '<span class="sender-credential-icon is-missing" role="img" aria-label="Credential missing" title="Credential missing"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="6" r="3.5"/><path d="m8.5 8.5 5 5m-2-2 1.5-1.5m-3 0 1.5-1.5"/></svg></span>';
      const smtpState = row.transport_type !== 'smtp' ? 'Not applicable' : row.smtp_verification_status === 'passed' ? 'Passed' : row.smtp_verification_status === 'failed' ? 'Failed' : 'Not tested';
      const smtpDetail = row.smtp_verified_at ? '<small>Checked ' + e(new Date(row.smtp_verified_at).toLocaleString()) + '</small>' : '';
      const smtpVerify = row.transport_type === 'smtp' ? '<form method="post" action="/sender/accounts/test-smtp"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-secondary" type="submit">Send Test</button></form>' : '';
      const editAction = row.transport_type === 'oauth' ? '<span class="sender-credential-state">OAuth connection</span>' : '<a class="button-secondary action-link" href="/sender/accounts?edit=' + Number(row.id) + '">Edit</a>';
      return '<tr><td><div class="sender-identity-cell"><span><strong>' + e(row.name) + '</strong><small>' + e(row.sender_email) + '</small></span>' + credentialIcon + '</div></td><td>' + transport + '<small>' + e(row.host || row.username || 'Provider identity') + (row.port ? ':' + Number(row.port) : '') + '</small></td><td>' + status + '</td><td><span class="sender-credential-state">' + smtpState + '</span>' + smtpDetail + '</td><td class="sender-row-actions">' + editAction + smtpVerify +
        '<form method="post" action="/sender/accounts/status"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><input type="hidden" name="status" value="' + (row.status === 'enabled' ? 'paused' : 'enabled') + '"><button class="button-secondary" type="submit">' + (row.status === 'enabled' ? 'Pause' : 'Enable') + '</button></form>' +
        '<form method="post" action="/sender/accounts/delete" onsubmit="return confirm(\'Delete this sender connection and its encrypted credential? This cannot be undone.\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-danger" type="submit">Delete</button></form></td></tr>';
    }).join('') : '<tr><td colspan="5" class="sender-empty-row">No sender connections yet. Choose a provider above to add your first sender.</td></tr>';

    const body = '<div class="app-shell" data-nav-path="/sender/accounts"><main class="main settings-main sender-main sender-accounts-page"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / CONNECTIONS</p><h1>Sender accounts</h1><p class="page-description">Connect the mail services your organisation uses. Each provider has its own authentication requirements.</p></div><div class="user-menu"><span>' + e(req.session.adminEmail || '') + '</span><a class="text-link" href="/sender">Overview</a></div></header>' + notice + problem + form +
      '<section class="sender-accounts-list"><div class="settings-section-heading"><div><h2>Connected senders</h2><p>Manage identities, credentials and account state from one place.</p></div><span class="sender-count">' + rows.length + ' connections</span></div><div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Sender identity</th><th>Provider / connection</th><th>Status</th><th>SMTP verification</th><th>Actions</th></tr></thead><tbody>' + tableRows + '</tbody></table></div></div></section>' +
      '<section class="sender-safety-note"><strong>Connection and sending status</strong><p>Gmail and Microsoft 365 use OAuth 2.0. OAuth application registration is required before connection can complete. Refresh tokens are encrypted. Other SMTP/API identities remain configuration-only; no outbound email or campaign execution occurs on this page.</p></section><footer>Sender Management · Raaduns operations</footer></main></div>';
    return layout(editing ? 'Edit sender connection' : 'Sender accounts', body).replace('</body>', '<script src="/assets/sender-account-form.js?v=20261204-20" defer></script></body>');
  }

  async function listAccounts() {
    const [rows] = await db.query('SELECT a.id,a.name,a.sender_email,a.transport_type,a.provider,a.host,a.port,a.security_mode,a.username,a.status,a.smtp_verification_status,a.smtp_verified_at,a.smtp_verification_diagnostic,a.created_at,a.updated_at,EXISTS(SELECT 1 FROM sender_credentials c WHERE c.sender_account_id=a.id) AS has_credential FROM sender_accounts a ORDER BY a.created_at DESC,a.id DESC');
    return rows;
  }

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const rows = await listAccounts();
      const editId = Number(req.query.edit || 0);
      let editing = null;
      if (editId) {
        if (!Number.isSafeInteger(editId) || editId < 1) return res.status(400).send('Invalid sender account.');
        const [found] = await db.execute('SELECT id,name,sender_email,transport_type,provider,host,port,security_mode,username,status,smtp_verification_status,smtp_verified_at FROM sender_accounts WHERE id=? LIMIT 1', [editId]);
        if (!found.length) return res.status(404).send('Sender account not found.');
        editing = found[0];
      }
      const message = req.session.senderNotice || '';
      const error = req.session.senderError || '';
      delete req.session.senderNotice;
      delete req.session.senderError;
      res.set('Cache-Control', 'no-store').type('html').send(renderPage(req, rows, message, error, editing));
    } catch (error) { next(error); }
  });

  router.post('/save', requireAuth, verifyCsrf, async (req, res) => {
    let connection;
    try {
      const id = Number(req.body.id || 0);
      if (id && (!Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid sender account.');
      const transportType = String(req.body.transport_type || 'smtp');
      const body = transportType === 'provider_api' ? { ...req.body, provider: req.body.api_provider, secret: req.body.api_secret } : req.body;
      const value = validateSenderAccount(body, !id);
      const addToBounce = ['1','true','on'].includes(String(req.body.also_add_to_bounce || '').toLowerCase());
      const bounceValue = addToBounce ? validateBounceMailbox(req.body) : null;
      const discoveredEndpointIps = value.transport_type === 'smtp' ? await discoverSmtpEndpointAddresses(value.host) : [];
      if (addToBounce) {
        const [duplicateInbox] = await db.execute('SELECT id FROM bounce_inboxes WHERE email_address=? LIMIT 1', [bounceValue.email_address]);
        if (duplicateInbox.length) throw new Error('This email address already exists in Bounce Management. No duplicate inbox was created.');
      }
      connection = await db.getConnection();
      await connection.beginTransaction();
      let accountId = id;
      if (id) {
        const [existing] = await connection.execute('SELECT id,transport_type,host,port,security_mode,username,smtp_verification_fingerprint FROM sender_accounts WHERE id=? FOR UPDATE', [id]);
        if (!existing.length) throw new Error('Sender account not found.');
        if (existing[0].transport_type !== value.transport_type && !value.secret) throw new Error('Changing connection type requires a replacement credential.');
        const smtpChanged = value.transport_type !== 'smtp' || existing[0].transport_type !== 'smtp' || existing[0].host !== value.host || Number(existing[0].port) !== Number(value.port) || existing[0].security_mode !== value.security_mode || existing[0].username !== value.username || Boolean(value.secret);
        await connection.execute("UPDATE sender_accounts SET name=?,sender_email=?,transport_type=?,provider=?,host=?,port=?,security_mode=?,username=?,smtp_verification_status=IF(?,'not_tested',smtp_verification_status),smtp_verified_at=IF(?,NULL,smtp_verified_at),smtp_verification_diagnostic=IF(?,NULL,smtp_verification_diagnostic),smtp_verification_fingerprint=IF(?,NULL,smtp_verification_fingerprint),status=IF(? AND status='enabled','paused',status),updated_by=? WHERE id=?", [value.name,value.sender_email,value.transport_type,value.provider || null,value.host || null,value.port,value.security_mode || null,value.username || null,smtpChanged,smtpChanged,smtpChanged,smtpChanged,smtpChanged,req.session.adminId,id]);
      } else {
        const [result] = await connection.execute('INSERT INTO sender_accounts (name,sender_email,transport_type,provider,host,port,security_mode,username,status,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,\'paused\',?,?)', [value.name,value.sender_email,value.transport_type,value.provider || null,value.host || null,value.port,value.security_mode || null,value.username || null,req.session.adminId,req.session.adminId]);
        accountId = result.insertId;
      }
      const domainRecord = await syncSenderDomain(connection, { id: accountId, sender_email: value.sender_email });
      await syncDiscoveredSmtpEndpoints(connection, accountId, domainRecord.domainId, value.transport_type === 'smtp' ? value.host : '', discoveredEndpointIps);
      if (value.secret) {
        const type = value.transport_type === 'smtp' ? 'smtp_password' : 'provider_token';
        const envelope = JSON.stringify(encryptSenderSecret(value.secret));
        await connection.execute('DELETE FROM sender_credentials WHERE sender_account_id=? AND credential_type<>?', [accountId,type]);
        await connection.execute('INSERT INTO sender_credentials (sender_account_id,credential_type,key_version,encrypted_payload,rotated_at) VALUES (?,?,1,?,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE key_version=1,encrypted_payload=VALUES(encrypted_payload),rotated_at=UTC_TIMESTAMP()', [accountId,type,envelope]);
      }
      await connection.commit();
      await audit(req, id ? 'sender.account_updated' : 'sender.account_created', { senderAccountId: accountId, transportType: value.transport_type, provider: value.provider, senderEmail: value.sender_email, credentialChanged: Boolean(value.secret) });
      // Discovery is deliberately detached from the account-save response. DNS failures never block account configuration.
      setImmediate(() => discoverSenderDomain(db, domainRecord.domainId).catch(error => { if (process.env.NODE_ENV !== 'test') console.error('[sender-discovery] domain discovery failed:', error && error.message ? error.message : 'unknown error'); }));
      let bounceNotice = '';
      if (addToBounce) {
        const safeConfig = { imap_host: bounceValue.imap_host, imap_port: bounceValue.imap_port, encryption: bounceValue.encryption, username: bounceValue.username, password: bounceValue.password };
        let testStatus = 'failed';
        let testMessage = '';
        let verifiedAt = null;
        let verifiedHash = null;
        try {
          const result = await imapTester(safeConfig);
          testStatus = 'passed';
          testMessage = 'Connection, authentication and read-only INBOX access verified (' + Number(result.messages || 0) + ' messages).';
          verifiedAt = new Date();
          verifiedHash = bounceMailboxFingerprint(safeConfig);
        } catch (testError) {
          let diagnostic = String(testError && (testError.responseText || testError.message) || 'IMAP connection failed');
          for (const secret of [bounceValue.password, bounceValue.username]) if (secret) diagnostic = diagnostic.split(secret).join('[redacted]');
          diagnostic = diagnostic.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 350);
          const code = testError && testError.code ? String(testError.code).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '';
          testMessage = (code ? code + ': ' : '') + diagnostic;
        }
        await db.execute(
          'INSERT INTO bounce_inboxes (name,email_address,imap_host,imap_port,encryption,username,password_ciphertext,is_enabled,connection_verified_at,connection_verified_hash,connection_test_status,connection_test_message) VALUES (?,?,?,?,?,?,?,0,?,?,?,?)',
          [bounceValue.name,bounceValue.email_address,bounceValue.imap_host,bounceValue.imap_port,bounceValue.encryption,bounceValue.username,encryptMailboxPassword(bounceValue.password),verifiedAt,verifiedHash,testStatus,testMessage || null]
        );
        const [inboxRows] = await db.execute('SELECT id FROM bounce_inboxes WHERE email_address=? LIMIT 1', [bounceValue.email_address]);
        const inboxId = inboxRows[0] ? Number(inboxRows[0].id) : null;
        await audit(req, 'sender.bounce_mailbox_linked', { senderAccountId: accountId, inboxId, email: bounceValue.email_address, imapHost: bounceValue.imap_host, connectionTestStatus: testStatus });
        bounceNotice = testStatus === 'passed'
          ? ' Bounce inbox also created and IMAP verified; it remains paused until separately activated.'
          : ' Bounce inbox also created but IMAP verification failed; it remains paused. Review the Bounce mailbox test result before activation.';
      }
      req.session.senderNotice = (id ? 'Sender connection updated. Its credential remains protected.' : 'Sender connection saved paused.') + bounceNotice;
      return res.redirect('/sender/accounts');
    } catch (error) {
      if (connection) await connection.rollback().catch(() => {});
      req.session.senderError = error.message || 'Unable to save sender connection.';
      return res.redirect('/sender/accounts' + (req.body.id ? '?edit=' + encodeURIComponent(req.body.id) : ''));
    } finally {
      if (connection) connection.release();
    }
  });

  router.post('/test-smtp', requireAuth, verifyCsrf, async (req, res) => {
    const id = Number(req.body.id);
    try {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid sender account.');
      const [rows] = await db.execute("SELECT a.id,a.transport_type,a.host,a.port,a.security_mode,a.username,c.encrypted_payload FROM sender_accounts a LEFT JOIN sender_credentials c ON c.sender_account_id=a.id AND c.credential_type='smtp_password' WHERE a.id=? LIMIT 1", [id]);
      if (!rows.length) throw new Error('Sender account not found.');
      const sender = rows[0];
      if (sender.transport_type !== 'smtp') throw new Error('SMTP verification applies only to SMTP accounts.');
      if (!sender.encrypted_payload) throw new Error('Add an SMTP credential before testing this connection.');
      const secret = decryptSenderSecret(sender.encrypted_payload);
      const fingerprint = smtpFingerprint(sender, secret);
      let status = 'failed'; let diagnostic = '';
      try {
        await smtpTester(smtpOptions(sender, secret));
        status = 'passed'; diagnostic = 'SMTP connection and authentication verified. No email was sent.';
      } catch (testError) { diagnostic = safeSmtpDiagnostic(testError, secret, sender.username); }
      await db.execute("UPDATE sender_accounts SET smtp_verification_status=?,smtp_verified_at=UTC_TIMESTAMP(),smtp_verification_diagnostic=?,smtp_verification_fingerprint=?,status=IF(?='passed',status,'paused'),updated_by=? WHERE id=?", [status,diagnostic,fingerprint,status,req.session.adminId,id]);
      await audit(req, 'sender.smtp_verification_completed', { senderAccountId:id, status, diagnostic });
      req.session.senderNotice = status === 'passed' ? 'SMTP connection and authentication passed. No email was sent.' : 'SMTP verification failed: ' + diagnostic;
    } catch (error) { req.session.senderError = error.message || 'SMTP verification could not be completed.'; }
    res.redirect('/sender/accounts');
  });

  router.post('/status', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      const status = String(req.body.status || '');
      if (!Number.isSafeInteger(id) || id < 1 || !['enabled','paused'].includes(status)) throw new Error('Invalid sender status change.');
      const [found] = await db.execute('SELECT id,transport_type,smtp_verification_status,smtp_verified_at,smtp_verification_fingerprint,host,port,security_mode,username FROM sender_accounts WHERE id=? LIMIT 1', [id]);
      if (!found.length) throw new Error('Sender account not found.');
      if (status === 'enabled') {
        const [credentials] = await db.execute('SELECT id FROM sender_credentials WHERE sender_account_id=? LIMIT 1', [id]);
        if (!credentials.length) throw new Error('Add a protected credential before enabling this account.');
        if (found[0].transport_type === 'smtp') {
          if (found[0].smtp_verification_status !== 'passed' || !found[0].smtp_verified_at || !found[0].smtp_verification_fingerprint) throw new Error('Test and pass SMTP connection verification before enabling this account.');
          const [credentialRows] = await db.execute("SELECT encrypted_payload FROM sender_credentials WHERE sender_account_id=? AND credential_type='smtp_password' LIMIT 1", [id]);
          if (!credentialRows.length || smtpFingerprint(found[0], decryptSenderSecret(credentialRows[0].encrypted_payload)) !== found[0].smtp_verification_fingerprint) throw new Error('SMTP settings or credentials changed. Test the connection again before enabling.');
        }
      }
      await db.execute('UPDATE sender_accounts SET status=?,updated_by=? WHERE id=?', [status,req.session.adminId,id]);
      await audit(req, 'sender.account_status_changed', { senderAccountId: id, status });
      req.session.senderNotice = status === 'enabled' ? 'Account configuration marked enabled. No email sending is available.' : 'Sender account paused.';
    } catch (error) { req.session.senderError = error.message; }
    res.redirect('/sender/accounts');
  });

  router.post('/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid sender account.');
      const [result] = await db.execute('DELETE FROM sender_accounts WHERE id=?', [id]);
      if (!result.affectedRows) throw new Error('Sender account not found.');
      await audit(req, 'sender.account_deleted', { senderAccountId: id, encryptedCredentialDeleted: true });
      req.session.senderNotice = 'Sender connection and its encrypted credential deleted.';
    } catch (error) { req.session.senderError = error.message; }
    res.redirect('/sender/accounts');
  });

  return router;
}

module.exports = { createSenderAccountsRouter, validateSenderAccount, validateBounceMailbox, bounceMailboxFingerprint, smtpFingerprint, safeSmtpDiagnostic, SMTP_PRESETS };
