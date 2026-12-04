'use strict';

const assert = require('node:assert/strict');
const { buildAbusixQueryName, normalizeAbusixAnswer, createAbusixLookup } = require('../src/sender-abusix');

const key = '0123456789abcdef0123456789abcdef';
assert.equal(buildAbusixQueryName('173.249.47.219', key), '219.47.249.173.' + key + '.combined.mail.abusix.zone');
assert.throws(() => buildAbusixQueryName('not-an-ip', key), /IPv4/);
assert.throws(() => buildAbusixQueryName('173.249.47.219', 'bad'), /key/);
assert.deepEqual(normalizeAbusixAnswer([]), {
  status: 'clear', isListed: 0,
  summary: 'Abusix returned no listing for the combined IP zone.',
  evidence: { zone: 'combined.mail.abusix.zone', responseCodes: [] }
});
assert.equal(normalizeAbusixAnswer(['127.0.0.2']).status, 'listed');
assert.deepEqual(normalizeAbusixAnswer(['127.0.0.2']).evidence.responseCodes, ['127.0.0.2']);

(async () => {
  const listed = createAbusixLookup({ apiKey: key, resolve4Impl: async name => {
    assert.equal(name, '219.47.249.173.' + key + '.combined.mail.abusix.zone');
    return ['127.0.0.2'];
  }});
  assert.equal((await listed('173.249.47.219')).isListed, 1);

  const clear = createAbusixLookup({ apiKey: key, resolve4Impl: async () => { const error = new Error('not found'); error.code = 'ENOTFOUND'; throw error; }});
  assert.equal((await clear('173.249.47.219')).status, 'clear');

  const unknown = createAbusixLookup({ apiKey: key, resolve4Impl: async () => { const error = new Error('resolver failure'); error.code = 'ETIMEOUT'; throw error; }});
  assert.equal((await unknown('173.249.47.219')).status, 'unknown');

  const unconfigured = createAbusixLookup({ apiKey: '', resolve4Impl: async () => { throw new Error('must not query'); }});
  assert.equal((await unconfigured('173.249.47.219')).status, 'unavailable');
  console.log('Abusix DNSBL adapter tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
