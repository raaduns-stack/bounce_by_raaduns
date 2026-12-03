'use strict';
require('dotenv').config();
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const crypto = require('node:crypto');

async function main() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const generated = !process.env.ADMIN_PASSWORD;
  const password = generated ? crypto.randomBytes(24).toString('base64url') : String(process.env.ADMIN_PASSWORD);
  if (!email || email.indexOf('@') <= 0 || !email.split('@')[1].includes('.')) throw new Error('Set a valid ADMIN_EMAIL environment variable.');
  if (password.length < 14) throw new Error('ADMIN_PASSWORD must be at least 14 characters.');
  const hash = await bcrypt.hash(password, 12);
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  });
  try {
    await connection.execute(
      'INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), is_active = 1',
      [email, hash, 'admin']
    );
    console.log('Administrator account provisioned for ' + email + '.');
    if (generated) console.log('ONE_TIME_PASSWORD=' + password);
  } finally { await connection.end(); }
}
main().catch(error => { console.error('Administrator setup failed:', error.message); process.exitCode = 1; });
