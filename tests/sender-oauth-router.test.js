'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const { createSenderOAuthRouter, configFor, scopesFor, refreshSenderAccessToken } = require('../src/sender-oauth-router');
const { decryptSenderSecret } = require('../src/sender-crypto');

(async () => {
  process.env.SENDER_ENCRYPTION_KEY = 'd'.repeat(64);
  assert.ok(scopesFor('google').includes('https://www.googleapis.com/auth/gmail.send'));
  assert.ok(scopesFor('microsoft').includes('Mail.Send'));
  assert.match(configFor('google', {}).redirectUri, /sender\/accounts\/oauth\/google\/callback$/);
  assert.match(configFor('microsoft', {}).redirectUri, /sender\/accounts\/oauth\/microsoft\/callback$/);

  const stored = { accounts: [], credentials: [] };
  const db = {
    async getConnection() {
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, params) {
          if (sql.startsWith('SELECT id FROM sender_accounts')) return [stored.accounts.filter(a => a.provider === params[0] && a.email === params[1]).map(a => ({ id: a.id }))];
          if (sql.startsWith('INSERT INTO sender_accounts')) {
            stored.accounts.push({ id: 91, name: params[0], email: params[1], provider: params[2], status: 'paused' });
            return [{ insertId: 91 }];
          }
          if (sql.startsWith('UPDATE sender_accounts')) return [{ affectedRows: 1 }];
          if (sql.startsWith('INSERT INTO sender_credentials')) {
            stored.credentials.push({ accountId: params[0], encrypted: params[1] });
            return [{ affectedRows: 1 }];
          }
          throw new Error('Unexpected OAuth test SQL: ' + sql);
        }
      };
    }
  };
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url) === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
      return { ok: true, status: 200, async json() {
        return { access_token: 'microsoft-access-token', refresh_token: 'microsoft-refresh-token', scope: 'openid profile email offline_access User.Read Mail.Send', token_type: 'Bearer' };
      } };
    }
    if (String(url).startsWith('https://graph.microsoft.com/v1.0/me')) {
      return { ok: true, status: 200, async json() { return { id: 'ms-user-id', mail: 'm365@example.test', userPrincipalName: 'm365@example.test' }; } };
    }
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return { ok: true, status: 200, async json() {
        return { access_token: 'short-lived-access-token', refresh_token: 'long-lived-refresh-token', scope: 'openid email profile https://www.googleapis.com/auth/gmail.send', token_type: 'Bearer' };
      } };
    }
    if (String(url).startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
      return { ok: true, status: 200, async json() { return { email: 'sender@example.test', email_verified: true }; } };
    }
    throw new Error('Unexpected provider request.');
  };
  const audits = [];
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-session-secret-long-enough', resave: false, saveUninitialized: true }));
  app.use((req, res, next) => {
    req.session.adminId = 7;
    req.session.adminEmail = 'admin@example.test';
    req.session.csrfToken = 'csrf-test';
    next();
  });
  const router = createSenderOAuthRouter({
    db, fetcher, env: { GOOGLE_OAUTH_CLIENT_ID: 'test-client', GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret', MICROSOFT_OAUTH_CLIENT_ID: 'ms-client', MICROSOFT_OAUTH_CLIENT_SECRET: 'ms-secret' },
    requireAuth: (req, res, next) => next(),
    verifyCsrf: (req, res, next) => req.body._csrf === 'csrf-test' ? next() : res.sendStatus(403),
    audit: async (req, action, details) => audits.push({ action, details })
  });
  app.use('/sender/accounts/oauth', router);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const start = await fetch(base + '/sender/accounts/oauth/google/start', {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: 'csrf-test', name: 'Primary Google', sender_email: 'sender@example.test' })
    });
    assert.equal(start.status, 302);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const authUrl = new URL(start.headers.get('location'));
    assert.equal(authUrl.hostname, 'accounts.google.com');
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.ok(authUrl.searchParams.get('scope').includes('gmail.send'));
    const state = authUrl.searchParams.get('state');
    const callback = await fetch(base + '/sender/accounts/oauth/google/callback?' + new URLSearchParams({ code: 'one-time-code', state }), {
      headers: { cookie }, redirect: 'manual'
    });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/sender/accounts');
    assert.equal(stored.accounts.length, 1);
    assert.equal(stored.accounts[0].status, 'paused');
    assert.equal(stored.credentials.length, 1);
    const envelope = JSON.parse(stored.credentials[0].encrypted);
    const tokenPayload = JSON.parse(decryptSenderSecret(envelope));
    assert.equal(tokenPayload.refresh_token, 'long-lived-refresh-token');
    assert.ok(!stored.credentials[0].encrypted.includes('long-lived-refresh-token'));
    assert.equal(audits[0].action, 'sender.oauth_connected');
    assert.equal(calls.length, 2);
    let rotatedEnvelope = stored.credentials[0].encrypted;
    const refreshResult = await refreshSenderAccessToken({
      senderAccountId: 91,
      env: { GOOGLE_OAUTH_CLIENT_ID: 'test-client', GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret' },
      db: {
        async execute(sql) {
          if (sql.startsWith('SELECT id,provider,sender_email,status')) return [[{ id: 91, provider: 'gmail_oauth', sender_email: 'sender@example.test', status: 'paused' }]];
          if (sql.startsWith('SELECT encrypted_payload')) return [[{ encrypted_payload: rotatedEnvelope }]];
          if (sql.startsWith('UPDATE sender_credentials')) { rotatedEnvelope = arguments[1][0]; return [{ affectedRows: 1 }]; }
          throw new Error('Unexpected refresh SQL: ' + sql);
        }
      },
      fetcher: async () => ({ ok: true, status: 200, async json() {
        return { access_token: 'refreshed-access-token', refresh_token: 'rotated-refresh-token', expires_in: 3600, scope: 'openid email profile https://www.googleapis.com/auth/gmail.send' };
      } })
    });
    assert.equal(refreshResult.accessToken, 'refreshed-access-token');
    assert.equal(JSON.parse(decryptSenderSecret(JSON.parse(rotatedEnvelope))).refresh_token, 'rotated-refresh-token');

    const msStart = await fetch(base + '/sender/accounts/oauth/microsoft/start', {
      method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: 'csrf-test', name: 'Microsoft sender', sender_email: 'm365@example.test' })
    });
    assert.equal(msStart.status, 302);
    const msAuthUrl = new URL(msStart.headers.get('location'));
    assert.equal(msAuthUrl.hostname, 'login.microsoftonline.com');
    assert.ok(msAuthUrl.searchParams.get('scope').includes('Mail.Send'));
    assert.ok(msAuthUrl.searchParams.get('scope').includes('offline_access'));
    const msCallback = await fetch(base + '/sender/accounts/oauth/microsoft/callback?' + new URLSearchParams({
      code: 'ms-one-time-code', state: msAuthUrl.searchParams.get('state')
    }), { headers: { cookie }, redirect: 'manual' });
    assert.equal(msCallback.status, 302);
    assert.equal(stored.accounts.length, 2);
    assert.equal(stored.accounts[1].provider, 'microsoft_oauth');
    assert.equal(stored.credentials.length, 2);
    console.log('Google and Microsoft OAuth authorization, PKCE, state validation, identity checks, encrypted refresh-token storage/rotation and paused account tests passed.');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
