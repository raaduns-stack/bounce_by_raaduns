'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { checkDnsAuthentication } = require('../src/sender-dns');
const { createSenderDomainsRouter } = require('../src/sender-domain-router');

function resolverFor(records = {}) {
  return {
    async resolveTxt(name) {
      if (Object.prototype.hasOwnProperty.call(records, name)) return records[name].map(value => [value]);
      const error = new Error('No data'); error.code = 'ENODATA'; throw error;
    },
    async resolveCname() { const error = new Error('No alias'); error.code = 'ENODATA'; throw error; }
  };
}

(async () => {
  const good = resolverFor({
    'example.test': ['v=spf1 -all'],
    '_dmarc.example.test': ['v=DMARC1; p=reject; rua=mailto:dmarc@example.test'],
    'mail._domainkey.example.test': ['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A']
  });
  const passed = await checkDnsAuthentication('example.test', 'mail', good);
  assert.equal(passed.status, 'pass');
  assert.deepEqual(passed.checks.map(item => item.status), ['pass', 'pass', 'pass']);

  const missing = await checkDnsAuthentication('example.test', 'mail', resolverFor({ 'example.test':['v=spf1 -all'] }));
  assert.equal(missing.status, 'warning');
  assert.equal(missing.checks[1].status, 'missing');
  assert.equal(missing.checks[2].status, 'missing');

  const multipleSpf = await checkDnsAuthentication('example.test', 'mail', resolverFor({
    'example.test':['v=spf1 -all','v=spf1 ~all'],
    '_dmarc.example.test':['v=DMARC1; p=none'],
    'mail._domainkey.example.test':['v=DKIM1; p=abc']
  }));
  assert.equal(multipleSpf.status, 'fail');
  assert.equal(multipleSpf.checks[0].status, 'fail');

  const revokedDkim = await checkDnsAuthentication('example.test', 'mail', resolverFor({
    'example.test':['v=spf1 -all'],
    '_dmarc.example.test':['v=DMARC1; p=reject'],
    'mail._domainkey.example.test':['v=DKIM1; p=']
  }));
  assert.equal(revokedDkim.checks[2].status, 'fail');

  const transientResolver = {
    async resolveTxt() { const error = new Error('Timeout'); error.code = 'ETIMEOUT'; throw error; },
    async resolveCname() { const error = new Error('Timeout'); error.code = 'ETIMEOUT'; throw error; }
  };
  const unknown = await checkDnsAuthentication('example.test', 'mail', transientResolver);
  assert.equal(unknown.status, 'unknown');
  assert.ok(unknown.checks.every(item => item.status === 'unknown'));
  const notFoundResolver = { async resolveTxt() { const error = new Error('Resolver failure'); error.code = 'ENOTFOUND'; throw error; }, async resolveCname() { const error = new Error('Resolver failure'); error.code = 'ENOTFOUND'; throw error; } };
  assert.equal((await checkDnsAuthentication('example.test', 'mail', notFoundResolver)).status, 'unknown');

  const cnameResolver = {
    async resolveTxt(name) {
      if (name === 'example.test') return [['v=spf1 -all']];
      if (name === '_dmarc.example.test') return [['v=DMARC1; p=reject']];
      const error = new Error('No data'); error.code = 'ENODATA'; throw error;
    },
    async resolveCname(name) {
      assert.equal(name, 'mail._domainkey.example.test');
      return ['selector.provider.test.'];
    }
  };
  cnameResolver.resolveTxt = async name => {
    if (name === 'example.test') return [['v=spf1 -all']];
    if (name === '_dmarc.example.test') return [['v=DMARC1; p=reject']];
    if (name === 'selector.provider.test') return [['v=DKIM1; p=abc']];
    const error = new Error('No data'); error.code = 'ENODATA'; throw error;
  };
  const cnameResult = await checkDnsAuthentication('example.test', 'mail', cnameResolver);
  assert.equal(cnameResult.checks[2].status, 'pass');
  assert.equal(cnameResult.checks[2].cnameTarget, 'selector.provider.test');

  const saved = [];
  const db = {
    async execute(sql, params) {
      saved.push({ sql, params });
      if (sql.startsWith('SELECT s.id,s.domain_id,s.selector,d.domain')) return [[{ id:11, domain_id:5, selector:'mail', domain:'example.test' }]];
      return [{ affectedRows:1 }];
    }
  };
  let auditEvent = null;
  const app = express();
  app.use(express.urlencoded({ extended:false }));
  app.use((req,res,next) => { req.session = { adminId:7, adminEmail:'admin@example.test' }; next(); });
  app.use('/sender/domains', createSenderDomainsRouter({
    db,
    dnsResolver:good,
    requireAuth:(req,res,next)=>next(),
    verifyCsrf:(req,res,next)=>req.body._csrf === 'csrf-test' ? next() : res.sendStatus(403),
    audit:async(_req,event)=>{ auditEvent=event; },
    csrfToken:()=> 'csrf-test',
    escapeHtml:value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
    layout:(title,body)=>'<!doctype html><title>'+title+'</title><body>'+body+'</body></html>'
  }));
  const server = await new Promise(resolve => { const s=app.listen(0,'127.0.0.1',()=>resolve(s)); });
  try {
    const url='http://127.0.0.1:'+server.address().port+'/sender/domains/dns/check';
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({_csrf:'csrf-test',selector_id:'11'}),redirect:'manual'});
    assert.equal(response.status,302);
    assert.equal(saved.length,4);
    assert.ok(saved[1].sql.includes('INSERT INTO sender_health_checks'));
    assert.ok(saved[2].sql.includes('UPDATE sender_domain_dkim_selectors SET status'));
    assert.equal(saved[2].params[0],'pass');
    assert.ok(saved[3].sql.includes('UPDATE sender_domains SET dns_evidence'));
    assert.equal(auditEvent,'sender.dns_authentication_checked');
    const bad=await fetch(url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({_csrf:'csrf-test',selector_id:'not-a-number'}),redirect:'manual'});
    assert.equal(bad.status,302);
    assert.equal(saved.length,4,'invalid selector id must not trigger DNS or database writes');
  } finally {
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
  console.log('Sender DNS SPF/DKIM/DMARC, missing/invalid/unknown states, DKIM CNAME, evidence persistence and CSRF route tests passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
