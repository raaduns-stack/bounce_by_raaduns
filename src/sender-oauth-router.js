'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { encryptSenderSecret, decryptSenderSecret } = require('./sender-crypto');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CALLBACK_PATH = '/sender/accounts/oauth';

function configFor(provider, env = process.env) {
  if (provider === 'google') {
    return {
      clientId: env.GOOGLE_OAUTH_CLIENT_ID || '',
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || '',
      redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI || 'https://bounce.raaduns.com' + CALLBACK_PATH + '/google/callback',
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token'
    };
  }
  if (provider === 'microsoft') {
    const tenant = env.MICROSOFT_OAUTH_TENANT_ID || 'common';
    return {
      clientId: env.MICROSOFT_OAUTH_CLIENT_ID || '',
      clientSecret: env.MICROSOFT_OAUTH_CLIENT_SECRET || '',
      redirectUri: env.MICROSOFT_OAUTH_REDIRECT_URI || 'https://bounce.raaduns.com' + CALLBACK_PATH + '/microsoft/callback',
      authorizeUrl: 'https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/token'
    };
  }
  throw new Error('Unsupported OAuth provider.');
}

function scopesFor(provider) {
  return provider === 'google'
    ? ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/gmail.send']
    : ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.Send'];
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sessionSave(req) {
  return new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
}

async function readJson(response) {
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('The identity provider rejected the OAuth request (' + response.status + ').');
  return value;
}

function createSenderOAuthRouter({ db, requireAuth, verifyCsrf, audit, fetcher = fetch, env = process.env }) {
  const router = express.Router();

  function providerConfig(provider) {
    const config = configFor(provider, env);
    if (!config.clientId || !config.clientSecret) {
      throw new Error((provider === 'google' ? 'Google' : 'Microsoft') + ' OAuth application credentials are not configured on this server yet.');
    }
    return config;
  }

  async function begin(provider, req, res) {
    try {
      const name = String(req.body.name || '').trim();
      const senderEmail = String(req.body.sender_email || '').trim().toLowerCase();
      if (!name || name.length > 160) throw new Error('Enter a sender connection name (maximum 160 characters).');
      if (!EMAIL_RE.test(senderEmail) || senderEmail.length > 254) throw new Error('Enter a valid sender email address.');
      const config = providerConfig(provider);
      const state = crypto.randomBytes(32).toString('hex');
      const codeVerifier = crypto.randomBytes(48).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      req.session.senderOAuthPending = {
        provider, state, codeVerifier, name, senderEmail, createdAt: Date.now()
      };
      await sessionSave(req);
      const url = new URL(config.authorizeUrl);
      const authParams = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        response_mode: 'query',
        scope: scopesFor(provider).join(' '),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'consent'
      });
      if (provider === 'google') {
        authParams.set('access_type', 'offline');
        authParams.set('include_granted_scopes', 'true');
      }
      url.search = authParams.toString();
      return res.redirect(302, url.toString());
    } catch (error) {
      req.session.senderError = error.message;
      return res.redirect('/sender/accounts');
    }
  }

  router.post('/google/start', requireAuth, verifyCsrf, (req, res) => begin('google', req, res));
  router.post('/microsoft/start', requireAuth, verifyCsrf, (req, res) => begin('microsoft', req, res));

  async function callback(provider, req, res) {
    let pending = req.session.senderOAuthPending;
    delete req.session.senderOAuthPending;
    try {
      await sessionSave(req);
      if (!pending || pending.provider !== provider || Date.now() - Number(pending.createdAt || 0) > 10 * 60 * 1000 ||
          !safeEqual(req.query.state, pending.state)) {
        throw new Error('OAuth verification failed or expired. Start the provider connection again.');
      }
      if (req.query.error) throw new Error('The provider authorisation was declined or could not be completed.');
      const code = String(req.query.code || '');
      if (!code || code.length > 4096) throw new Error('The provider did not return a valid authorisation code.');
      const config = providerConfig(provider);
      const tokenResponse = await fetcher(config.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          code,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: config.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: pending.codeVerifier
        }),
        signal: AbortSignal.timeout(15000)
      });
      const tokens = await readJson(tokenResponse);
      if (!tokens.refresh_token || typeof tokens.refresh_token !== 'string') {
        throw new Error('The provider did not issue a refresh token. Revoke the prior app grant and reconnect with consent.');
      }
      const requiredScope = provider === 'google' ? 'https://www.googleapis.com/auth/gmail.send' : 'Mail.Send';
      if (!String(tokens.scope || '').split(/\s+/).includes(requiredScope)) {
        throw new Error('The provider did not grant the required mail-sending permission.');
      }

      let identityEmail = '';
      if (provider === 'google') {
        const identityResponse = await fetcher('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { authorization: 'Bearer ' + tokens.access_token, accept: 'application/json' },
          signal: AbortSignal.timeout(15000)
        });
        const identity = await readJson(identityResponse);
        if (identity.email_verified !== true) throw new Error('Google did not verify the connected email address.');
        identityEmail = String(identity.email || '').trim().toLowerCase();
      } else {
        const identityResponse = await fetcher('https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName', {
          headers: { authorization: 'Bearer ' + tokens.access_token, accept: 'application/json' },
          signal: AbortSignal.timeout(15000)
        });
        const identity = await readJson(identityResponse);
        identityEmail = String(identity.mail || identity.userPrincipalName || '').trim().toLowerCase();
      }
      if (!EMAIL_RE.test(identityEmail) || identityEmail !== pending.senderEmail) {
        throw new Error('The authorised provider account does not match the sender email entered. No account was saved.');
      }

      const providerKey = provider === 'google' ? 'gmail_oauth' : 'microsoft_oauth';
      const tokenEnvelope = JSON.stringify(encryptSenderSecret(JSON.stringify({
        refresh_token: tokens.refresh_token,
        scope: tokens.scope,
        token_type: tokens.token_type || 'Bearer',
        stored_at: new Date().toISOString(),
        expires_at: Date.now() + Math.max(0, Number(tokens.expires_in || 0) - 60) * 1000
      })));
      const connection = await db.getConnection();
      let accountId;
      try {
        await connection.beginTransaction();
        const [existing] = await connection.execute(
          'SELECT id FROM sender_accounts WHERE provider=? AND sender_email=? LIMIT 1 FOR UPDATE',
          [providerKey, identityEmail]
        );
        if (existing.length) {
          accountId = Number(existing[0].id);
          await connection.execute(
            'UPDATE sender_accounts SET name=?,transport_type=?,host=NULL,port=NULL,security_mode=NULL,username=?,status=\'paused\',updated_by=? WHERE id=?',
            [pending.name, 'oauth', identityEmail, req.session.adminId, accountId]
          );
        } else {
          const [created] = await connection.execute(
            'INSERT INTO sender_accounts (name,sender_email,transport_type,provider,host,port,security_mode,username,status,created_by,updated_by) VALUES (?,?,\'oauth\',?,NULL,NULL,NULL,?,\'paused\',?,?)',
            [pending.name, identityEmail, providerKey, identityEmail, req.session.adminId, req.session.adminId]
          );
          accountId = Number(created.insertId);
        }
        await connection.execute(
          'INSERT INTO sender_credentials (sender_account_id,credential_type,key_version,encrypted_payload,rotated_at) VALUES (?,\'oauth_refresh_token\',1,?,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE key_version=1,encrypted_payload=VALUES(encrypted_payload),rotated_at=UTC_TIMESTAMP()',
          [accountId, tokenEnvelope]
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
      await audit(req, 'sender.oauth_connected', {
        senderAccountId: accountId, provider: providerKey, senderEmail: identityEmail,
        grantedScopes: String(tokens.scope || '').split(/\s+/).filter(Boolean)
      });
      req.session.senderNotice = (provider === 'google' ? 'Google account connected.' : 'Microsoft 365 account connected.') +
        ' Refresh token encrypted. Sender remains paused; sending is not activated.';
      return res.redirect('/sender/accounts');
    } catch (error) {
      req.session.senderError = error.message || 'OAuth connection failed.';
      return res.redirect('/sender/accounts');
    }
  }

  router.get('/google/callback', requireAuth, (req, res) => callback('google', req, res));
  router.get('/microsoft/callback', requireAuth, (req, res) => callback('microsoft', req, res));
  return router;
}

async function refreshSenderAccessToken({ db, senderAccountId, fetcher = fetch, env = process.env }) {
  const [accounts] = await db.execute(
    'SELECT id,provider,sender_email,status FROM sender_accounts WHERE id=? AND transport_type=\'oauth\' LIMIT 1',
    [senderAccountId]
  );
  if (!accounts.length) throw new Error('OAuth sender account not found.');
  const account = accounts[0];
  const provider = account.provider === 'gmail_oauth' ? 'google' : account.provider === 'microsoft_oauth' ? 'microsoft' : '';
  if (!provider) throw new Error('Unsupported OAuth sender provider.');
  const [credentials] = await db.execute(
    'SELECT encrypted_payload FROM sender_credentials WHERE sender_account_id=? AND credential_type=\'oauth_refresh_token\' LIMIT 1',
    [senderAccountId]
  );
  if (!credentials.length) throw new Error('OAuth refresh credential is missing.');
  const saved = JSON.parse(decryptSenderSecret(credentials[0].encrypted_payload));
  if (!saved.refresh_token) throw new Error('OAuth refresh credential is invalid.');
  const config = configFor(provider, env);
  if (!config.clientId || !config.clientSecret) throw new Error('OAuth application credentials are not configured.');
  const response = await fetcher(config.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: saved.refresh_token,
      scope: scopesFor(provider).join(' ')
    }),
    signal: AbortSignal.timeout(15000)
  });
  const tokens = await readJson(response);
  const grantedScopes = String(tokens.scope || saved.scope || '').split(/\s+/).filter(Boolean);
  const requiredScope = provider === 'google' ? 'https://www.googleapis.com/auth/gmail.send' : 'Mail.Send';
  if (!tokens.access_token || !grantedScopes.includes(requiredScope)) {
    throw new Error('OAuth refresh did not return the required mail permission.');
  }
  if (tokens.refresh_token) {
    const envelope = JSON.stringify(encryptSenderSecret(JSON.stringify({
      ...saved,
      refresh_token: tokens.refresh_token,
      scope: tokens.scope || saved.scope,
      token_type: tokens.token_type || saved.token_type || 'Bearer',
      stored_at: new Date().toISOString(),
      expires_at: Date.now() + Math.max(0, Number(tokens.expires_in || 0) - 60) * 1000
    })));
    await db.execute(
      'UPDATE sender_credentials SET key_version=1,encrypted_payload=?,rotated_at=UTC_TIMESTAMP() WHERE sender_account_id=? AND credential_type=\'oauth_refresh_token\'',
      [envelope, senderAccountId]
    );
  }
  return { accessToken: tokens.access_token, senderEmail: account.sender_email, provider: account.provider, expiresIn: Number(tokens.expires_in || 0) };
}

module.exports = { createSenderOAuthRouter, configFor, scopesFor, refreshSenderAccessToken };
