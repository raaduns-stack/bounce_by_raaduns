'use strict';
const assert = require('node:assert/strict');
const { runDailySenderReputation, getMxToolboxQuota } = require('../src/sender-reputation');

(async () => {
  const original = { abusix: process.env.ABUSIX_DNSBL_API_KEY, mx: process.env.MXTOOLBOX_API_KEY };
  process.env.ABUSIX_DNSBL_API_KEY = 'test-abusix-key-123';
  process.env.MXTOOLBOX_API_KEY = 'test-mx-key';
  try {
    const calls = [];
    const db = {
      async execute(sql, params) {
        calls.push({ sql, params });
        if (sql.startsWith('SELECT id,ip_address')) return [[{ id: 4, ip_address: '192.0.2.10', sender_account_id: 2, domain_id: 3 }]];
        if (sql.startsWith('INSERT INTO sender_health_checks')) return [{ insertId: calls.length }];
        return [{ affectedRows: 1 }];
      }
    };
    const dnsLookups = [];
    const fetchCalls = [];
    const result = await runDailySenderReputation({
      db,
      abusixLookup: async ip => { dnsLookups.push(ip); return { status: 'listed', isListed: 1, summary: 'Listed in test zone', evidence: { responseCodes: ['127.0.0.2'] } }; },
      fetchImpl: async url => {
        fetchCalls.push(url);
        return { ok: true, json: async () => ({ NetworkRequests: 0, NetworkMax: 0 }) };
      },
      logger: { info() {} }
    });
    assert.equal(result.eligibleIps, 1);
    assert.equal(result.results.length, 2);
    assert.equal(result.results[0].status, 'listed');
    assert.equal(result.results[1].status, 'unavailable');
    assert.deepEqual(dnsLookups, ['192.0.2.10']);
    assert.equal(fetchCalls.length, 1, 'MxToolbox quota preflight only; no blacklist lookup when quota is zero');
    assert.equal(calls.filter(x => x.sql.startsWith('INSERT INTO sender_blacklist_checks')).length, 2);

    const quota = await getMxToolboxQuota(async () => ({ ok: true, json: async () => ({ NetworkRequests: 2, NetworkMax: 10 }) }), 'key');
    assert.equal(quota.available, true);
    console.log('Sender daily reputation scheduler tests passed.');
  } finally {
    if (original.abusix === undefined) delete process.env.ABUSIX_DNSBL_API_KEY; else process.env.ABUSIX_DNSBL_API_KEY = original.abusix;
    if (original.mx === undefined) delete process.env.MXTOOLBOX_API_KEY; else process.env.MXTOOLBOX_API_KEY = original.mx;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
