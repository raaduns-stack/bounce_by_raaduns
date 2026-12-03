'use strict';

const assert = require('node:assert/strict');
const { fingerprint } = require('../src/mailbox-router');

const base = { imap_host: 'imap.example.com', imap_port: 993, username: 'bounce@example.com', password: 'secret', encryption: 'tls' };
assert.equal(fingerprint(base), fingerprint({ ...base }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, imap_host: 'mail.example.com' }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, imap_port: 143 }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, username: 'other@example.com' }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, password: 'changed' }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, encryption: 'none' }));
assert.notEqual(fingerprint(base), fingerprint({ ...base, encryption: 'starttls' }));
console.log('Mailbox verification fingerprint tests passed.');
