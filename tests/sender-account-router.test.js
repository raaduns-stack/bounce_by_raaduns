'use strict';
const assert = require('node:assert/strict');
process.env.SENDER_ENCRYPTION_KEY = 'c'.repeat(64);
const express = require('express');
const { createSenderAccountsRouter } = require('../src/sender-account-router');
const { decryptSenderSecret } = require('../src/sender-crypto');

(async () => {
  let account = null;
  let credential = null;
  const audits = [];
  const db = {
    async query() {
      return [account ? [{ ...account, has_credential: credential ? 1 : 0 }] : []];
    },
    async getConnection() {
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, params) {
          if (sql.startsWith('INSERT IGNORE INTO sender_domains')) return [{ affectedRows:1 }];
          if (sql.startsWith('SELECT id FROM sender_domains')) return [[{ id:4 }]];
          if (sql.startsWith('DELETE FROM sender_domain_accounts')) return [{ affectedRows:0 }];
          if (sql.startsWith('INSERT IGNORE INTO sender_domain_accounts')) return [{ affectedRows:1 }];
          if (sql.startsWith('DELETE FROM sender_ip_addresses')) return [{ affectedRows:0 }];
          if (sql.startsWith('INSERT IGNORE INTO sender_ip_addresses')) return [{ affectedRows:0 }];
          if (sql.startsWith('INSERT INTO sender_accounts')) {
            account = { id: 1, name: params[0], sender_email: params[1], transport_type: params[2], provider: params[3], host: params[4], port: params[5], security_mode: params[6], username: params[7], status: 'paused' };
            return [{ insertId: 1 }];
          }
          if (sql.startsWith('DELETE FROM sender_credentials')) { credential = null; return [{ affectedRows: 0 }]; }
          if (sql.startsWith('INSERT INTO sender_credentials')) { credential = { sender_account_id: params[0], credential_type: params[1], key_version: 1, encrypted_payload: params[2] }; return [{ affectedRows: 1 }]; }
          throw new Error('Unexpected transaction SQL: ' + sql);
        }
      };
    },
    async execute() { throw new Error('Unexpected non-transaction SQL'); }
  };
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => { req.session = { adminId: 7, adminEmail: 'admin@example.test' }; next(); });
  const router = createSenderAccountsRouter({
    db,
    requireAuth: (req, res, next) => next(),
    verifyCsrf: (req, res, next) => req.body._csrf === 'csrf-test' ? next() : res.sendStatus(403),
    audit: async (req, action, details) => audits.push({ action, details }),
    csrfToken: () => 'csrf-test',
    escapeHtml: value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
    layout: (title, body) => '<!doctype html><title>' + title + '</title><body>' + body + '</body></html>'
  });
  app.use('/sender/accounts', router);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const address = server.address();
    const form = new URLSearchParams({ _csrf:'csrf-test', name:'Test SMTP', sender_email:'sender@example.test', transport_type:'smtp', provider:'custom_smtp', host:'smtp.example.test', port:'587', security_mode:'starttls', username:'sender@example.test', secret:'test-secret-not-for-html' });
    const response = await fetch('http://127.0.0.1:' + address.port + '/sender/accounts/save', { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body:form, redirect:'manual' });
    assert.equal(response.status, 302);
    assert.equal(account.status, 'paused');
    assert.ok(credential);
    const envelope = JSON.parse(credential.encrypted_payload);
    assert.equal(decryptSenderSecret(envelope), 'test-secret-not-for-html');
    assert.ok(!credential.encrypted_payload.includes('test-secret-not-for-html'));
    assert.equal(audits[0].action, 'sender.account_created');
    assert.ok(!JSON.stringify(audits).includes('test-secret-not-for-html'));
    const page = await fetch('http://127.0.0.1:' + address.port + '/sender/accounts');
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.ok(html.includes('Test SMTP'));
    assert.ok(html.includes('Credential protected'));
    assert.ok(html.includes('data-provider="gmail_oauth"'));
    assert.ok(html.includes('data-provider="microsoft_oauth"'));
    assert.ok(html.includes('id="sender-oauth-section"'));
    assert.ok(!html.includes('test-secret-not-for-html'));
    console.log('Sender account route create, encryption, audit redaction and UI masking tests passed.');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
