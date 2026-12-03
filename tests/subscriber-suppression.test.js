'use strict';

const assert = require('node:assert/strict');
const { inspectSubscriberSchema } = require('../src/subscriber-suppression');

async function run() {
  const validConnection = {
    async execute(sql) {
      if (sql.includes('information_schema.COLUMNS')) {
        return [[
          { COLUMN_NAME: 'id', DATA_TYPE: 'bigint', COLUMN_KEY: 'PRI' },
          { COLUMN_NAME: 'email', DATA_TYPE: 'varchar', COLUMN_KEY: 'UNI' },
          { COLUMN_NAME: 'email_status', DATA_TYPE: 'varchar', COLUMN_KEY: '' }
        ]];
      }
      return [[{ INDEX_NAME: 'uq_clients_email' }]];
    }
  };
  assert.deepEqual(await inspectSubscriberSchema(validConnection), { valid: true, missing: [] });

  const invalidConnection = {
    async execute(sql) {
      if (sql.includes('information_schema.COLUMNS')) {
        return [[
          { COLUMN_NAME: 'id', DATA_TYPE: 'bigint', COLUMN_KEY: '' },
          { COLUMN_NAME: 'email', DATA_TYPE: 'text', COLUMN_KEY: '' }
        ]];
      }
      return [[]];
    }
  };
  const invalid = await inspectSubscriberSchema(invalidConnection);
  assert.equal(invalid.valid, false);
  assert.ok(invalid.missing.includes('email_status'));
  assert.ok(invalid.missing.includes('clients.id primary key'));
  assert.ok(invalid.missing.includes('clients.email character column'));
  console.log('Subscriber schema verification tests passed.');
}

run().catch(error => { console.error(error); process.exit(1); });
