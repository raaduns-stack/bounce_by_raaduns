'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { createSenderDomainsRouter, validateDomain, validateIp } = require('../src/sender-domain-router');

assert.deepEqual(validateDomain({ domain:'Example.COM.', sender_account_id:'4', notes:'Primary' }), { domain:'example.com', accountId:4, notes:'Primary' });
assert.throws(() => validateDomain({ domain:'not a domain' }));
assert.throws(() => validateDomain({ domain:'-bad.example' }));
assert.throws(() => validateDomain({ domain:'example.com', sender_account_id:'abc' }));
assert.deepEqual(validateIp({ ip_address:'203.0.113.7', ip_type:'dedicated', sender_account_id:'2', domain_id:'3' }), { ip:'203.0.113.7', accountId:2, domainId:3, ipType:'dedicated', notes:'' });
assert.equal(validateIp({ ip_address:'2001:db8::1' }).ip, '2001:db8::1');
assert.throws(() => validateIp({ ip_address:'not-an-ip' }));
assert.throws(() => validateIp({ ip_address:'203.0.113.1', ip_type:'private' }));

(async () => {
  const db = {
    async query(sql) {
      if (sql.includes('FROM sender_accounts')) return [[{ id:2, name:'Primary SMTP', sender_email:'mail@example.test', status:'paused' }]];
      if (sql.includes('FROM sender_domains')) return [[{ id:3, domain:'example.test', account_count:1, account_names:'Primary SMTP · mail@example.test', verification_status:'unknown' }]];
      if (sql.includes('FROM sender_ip_addresses')) return [[{ id:4, ip_address:'203.0.113.7', sender_account_id:2, domain_id:3, ip_type:'discovered', verification_status:'unknown', notes:'DNS-discovered SMTP endpoint candidate', account_name:'Primary SMTP', domain:'example.test' }]];
      if (sql.includes('FROM sender_domain_dkim_selectors')) return [[]];
      throw new Error('Unexpected query: ' + sql);
    },
    async execute() { throw new Error('Unexpected execute'); }
  };
  const app = express();
  app.use(express.urlencoded({ extended:false }));
  app.use((req,res,next) => { req.session = { adminId:7, adminEmail:'admin@example.test' }; next(); });
  app.use('/sender/domains', createSenderDomainsRouter({
    db,
    requireAuth:(req,res,next)=>next(),
    verifyCsrf:(req,res,next)=>req.body._csrf === 'csrf-test' ? next() : res.sendStatus(403),
    audit:async()=>{},
    csrfToken:()=> 'csrf-test',
    escapeHtml:value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
    layout:(title,body)=>'<!doctype html><title>'+title+'</title><body>'+body+'</body></html>'
  }));
  const server = await new Promise(resolve => { const s=app.listen(0,'127.0.0.1',()=>resolve(s)); });
  try {
    const address=server.address();
    const response=await fetch('http://127.0.0.1:'+address.port+'/sender/domains');
    const html=await response.text();
    assert.equal(response.status,200);
    assert.ok(html.includes('example.test'));
    assert.ok(html.includes('203.0.113.7'));
    assert.ok(html.includes('Primary SMTP'));
    assert.ok(html.includes('1 linked sender account'));
    assert.ok(html.includes('Add a domain manually'));
    assert.ok(html.includes('DNS resolved'));
    assert.ok(html.includes('domain-ip-list'));
    assert.ok(!html.includes('Register sending IP'));
    assert.ok(!html.includes('id=\"ip-inventory\"'));
    assert.ok(html.includes('Authentication records'));
    assert.ok(!html.includes('>Details</a>'));
    assert.ok(html.includes('<details class="domain-details"'));
    assert.ok(html.includes('data-domain-edit=\"3\"'));
    assert.ok(html.includes('disabled title='));
    assert.ok(html.includes('Add selector'));
    assert.ok(html.includes('domain-add-panel'));
    assert.ok(html.includes('manual-domain-panel\" hidden'));
    assert.ok(html.includes('data-toggle-panel=\"manual-domain-panel\"'));
    assert.ok(html.includes('DNS-discovered SMTP endpoint candidate') === false);
    assert.ok(html.includes('DNS resolved'));
    const script=await fetch('http://127.0.0.1:'+address.port+'/sender/domains/ui.js');
    assert.equal(script.status,200); assert.ok((await script.text()).includes('data-toggle-panel'));
    console.log('Sender domain/IP validation and inventory rendering tests passed.');
  } finally {
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
