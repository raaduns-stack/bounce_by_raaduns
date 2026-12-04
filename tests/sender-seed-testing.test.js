'use strict';
const assert = require('node:assert/strict');
const { loadSenderAccounts, loadSeedMailboxes, smtpOptions } = require('../src/sender-seed-testing');

(async () => {
  const calls = [];
  const db = { execute: async (sql) => { calls.push(sql); return [[{ id: 1, sender_email: 'one@example.test' }]]; } };
  const senders = await loadSenderAccounts(db);
  const seeds = await loadSeedMailboxes(db);
  assert.equal(senders.length, 1);
  assert.equal(seeds.length, 1);
  assert.match(calls[0], /a\.status='enabled'/);
  assert.match(calls[1], /LEFT JOIN bounce_inboxes/);
  assert.match(calls[1], /LOWER\(b\.email_address\)=LOWER\(a\.sender_email\)/);
  assert.deepEqual(smtpOptions({ transport_type: 'provider_api' }, 'x'), null);
  const tls = smtpOptions({ transport_type: 'smtp', host: 'smtp.example.test', port: 465, security_mode: 'tls', username: 'u' }, 'p');
  assert.equal(tls.secure, true);
  assert.equal(tls.auth.pass, 'p');
  assert.equal(tls.tls.rejectUnauthorized, true);
  const affected = smtpOptions({ transport_type: 'smtp', sender_email: 'vivian.may@bahaso.org', host: 'smtp.example.test', port: 587, security_mode: 'starttls' }, 'p');
  assert.equal(affected.tls.rejectUnauthorized, false);
  const unaffected = smtpOptions({ transport_type: 'smtp', sender_email: 'other@example.test', host: 'smtp.example.test', port: 587, security_mode: 'starttls' }, 'p');
  assert.equal(unaffected.tls.rejectUnauthorized, true);
  const starttls = smtpOptions({ transport_type: 'smtp', host: 'smtp.example.test', port: 587, security_mode: 'starttls', username: 'u' }, 'p');
  assert.equal(starttls.secure, false);
  assert.equal(starttls.requireTLS, true);
  console.log('sender seed testing tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
