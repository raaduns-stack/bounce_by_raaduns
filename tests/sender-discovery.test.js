'use strict';
const assert = require('node:assert/strict');
const { discoverSenderDomain } = require('../src/sender-discovery');

(async () => {
  const calls = [];
  const db = {
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT id,domain FROM sender_domains')) return [[{ id: 12, domain: 'example.com' }]];
      if (sql.startsWith('SELECT id,selector,provider_name')) return [[{ id: 7, selector: 's1', provider_name: 'Test SMTP' }]];
      if (sql.startsWith('SELECT a.id,a.host')) return [[{ id: 4, host: 'smtp.example.net', transport_type: 'smtp' }]];
      return [{ affectedRows: 1 }];
    }
  };
  const resolver = {
    async resolveTxt(name) {
      if (name === 'example.com') return [['v=spf1', ' include:_spf.example.net -all']];
      if (name === '_dmarc.example.com') return [['v=DMARC1; p=reject']];
      if (name === 's1._domainkey.example.com') return [['v=DKIM1; k=rsa; p=PUBLICKEY']];
      throw Object.assign(new Error('missing'), { code: 'ENODATA' });
    },
    async resolveCname() { throw Object.assign(new Error('missing'), { code: 'ENODATA' }); },
    async lookup(host) { assert.equal(host, 'smtp.example.net'); return [{ address: '192.0.2.10', family: 4 }]; }
  };
  const result = await discoverSenderDomain(db, 12, resolver);
  assert.equal(result.status, 'pass');
  assert.equal(result.selectorsChecked, 1);
  assert.equal(result.endpointSummary[0].candidateCount, 1);
  assert.ok(calls.some(call => call.sql.includes("'dns_discovery'")));
  assert.ok(calls.some(call => call.sql.includes("'dns_authentication'")));
  assert.ok(calls.some(call => call.sql.includes("ip_type='discovered'")));
  assert.ok(calls.some(call => call.sql.startsWith('UPDATE sender_domains SET dns_evidence')));
  console.log('sender-discovery tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
