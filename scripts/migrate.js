'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

async function main() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    multipleStatements: true,
    charset: 'utf8mb4'
  });
  try {
    const dir = path.join(__dirname, '..', 'migrations');
    const files = fs.readdirSync(dir).filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
    for (const file of files) {
      const version = file.replace(/\.sql$/i, '');
      const [existing] = await connection.execute('SELECT version FROM schema_migrations WHERE version = ? LIMIT 1', [version]);
      if (existing.length) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await connection.query(sql);
      await connection.execute('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
      console.log('Applied migration:', version);
    }
  } finally {
    await connection.end();
  }
}
main().catch(error => { console.error('Migration failed:', error.message); process.exitCode = 1; });
