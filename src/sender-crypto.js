'use strict';

const crypto = require('node:crypto');

function encryptionKey() {
  const value = process.env.SENDER_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error('SENDER_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.');
  }
  return Buffer.from(value, 'hex');
}

function encryptSenderSecret(secret) {
  if (typeof secret !== 'string' || !secret.length || secret.length > 2048) {
    throw new Error('A valid sender credential is required.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return {
    v: 1,
    alg: 'A256GCM',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64')
  };
}

function decryptSenderSecret(envelope) {
  const value = typeof envelope === 'string' ? JSON.parse(envelope) : envelope;
  if (!value || value.v !== 1 || value.alg !== 'A256GCM') {
    throw new Error('Unsupported sender credential envelope.');
  }
  const iv = Buffer.from(value.iv || '', 'base64');
  const tag = Buffer.from(value.tag || '', 'base64');
  const data = Buffer.from(value.data || '', 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid sender credential envelope.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encryptSenderSecret, decryptSenderSecret };
