'use strict';
const assert = require('node:assert/strict');
const {
  validateCampaignDbSource,
  encryptCampaignDbCredential,
  decryptCampaignDbCredential
} = require('../src/campaign-db-sources');

const valid = {
  name: 'CRM audience',
  host: 'db.example.test',
  port: '3306',
  database: 'crm_data',
  username: 'campaign_reader',
  password: 'not-a-real-password',
  schemaAllowlist: 'crm_data,reporting',
  tableAllowlist: 'customers,subscribers'
};
const parsed = validateCampaignDbSource(valid);
assert.equal(parsed.tls, true);
assert.deepEqual(parsed.schemaAllowlist, ['crm_data', 'reporting']);
assert.deepEqual(parsed.tableAllowlist, ['customers', 'subscribers']);
assert.equal(parsed.password, valid.password);
assert.throws(() => validateCampaignDbSource({ ...valid, host: 'bad host; DROP TABLE x' }), /hostname/);
assert.throws(() => validateCampaignDbSource({ ...valid, database: 'other_db' }), /included in the schema allow-list/);
assert.throws(() => validateCampaignDbSource({ ...valid, tableAllowlist: 'customers; DROP TABLE x' }), /valid allowed table/);
assert.throws(() => validateCampaignDbSource({ ...valid, port: '65536' }), /port/);
process.env.CAMPAIGN_SOURCE_ENCRYPTION_KEY = 'a'.repeat(64);
const envelope = encryptCampaignDbCredential(valid.password);
assert.equal(envelope.alg, 'A256GCM');
assert.notEqual(envelope.data, Buffer.from(valid.password).toString('base64'));
assert.equal(decryptCampaignDbCredential(envelope), valid.password);
assert.throws(() => decryptCampaignDbCredential({ ...envelope, tag: Buffer.alloc(16).toString('base64') }));
console.log('Campaign database source validation and authenticated credential encryption tests passed.');
