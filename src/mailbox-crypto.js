'use strict';

const crypto = require('node:crypto');

function encryptionKey() {
  const value = process.env.MAILBOX_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('MAILBOX_ENCRYPTION_KEY must be 64 hex characters.');
  return Buffer.from(value, 'hex');
}
function encryptMailboxPassword(password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}
function decryptMailboxPassword(envelope) {
  const value = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
  if (!value || value.v !== 1) throw new Error('Unsupported mailbox credential format.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(value.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]).toString('utf8');
}
module.exports = { encryptMailboxPassword, decryptMailboxPassword };
