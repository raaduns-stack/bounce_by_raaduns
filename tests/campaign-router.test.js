'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createCampaignRouter, validateCampaignInput } = require('../src/campaign-router');

assert.deepEqual(validateCampaignInput({ name: '  Spring audience  ', description: '  Internal planning  ' }), {
  name: 'Spring audience', description: 'Internal planning'
});
assert.deepEqual(validateCampaignInput({ name: 'Draft only' }), { name: 'Draft only', description: null });
assert.throws(() => validateCampaignInput({ name: '   ' }), /Campaign name is required/);
assert.throws(() => validateCampaignInput({ name: 'x'.repeat(161) }), /160 characters/);
assert.throws(() => validateCampaignInput({ name: 'Valid', description: 'x'.repeat(4001) }), /4,000 characters/);

const migration = fs.readFileSync(path.join(__dirname, '..', 'migrations', '010_campaign_core.sql'), 'utf8');
for (const table of [
  'campaign_campaigns','campaign_runs','campaign_sources','campaign_stages',
  'campaign_recipients','campaign_recipient_stages'
]) assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS ' + table), table + ' migration missing');
assert.ok(migration.includes('UNIQUE KEY uq_campaign_recipient_source_record (run_id, source_id, source_record_key)'));
assert.ok(migration.includes('FOREIGN KEY (campaign_id) REFERENCES campaign_campaigns(id)'));
assert.ok(!/smtp|send_mail|dispatch/i.test(migration), 'Core migration must not create a sending path');
const sourceCredentialMigration = fs.readFileSync(path.join(__dirname, '..', 'migrations', '011_campaign_source_credentials.sql'), 'utf8');
assert.ok(sourceCredentialMigration.includes('campaign_source_credentials'));
assert.ok(sourceCredentialMigration.includes('encrypted_payload JSON NOT NULL'));
assert.ok(sourceCredentialMigration.includes('FOREIGN KEY (source_id) REFERENCES campaign_sources(id)'));

const routerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'campaign-router.js'), 'utf8');
assert.ok(routerSource.includes("router.post('/create', verifyCsrf"));
assert.ok(routerSource.includes("status='archived'"));
assert.ok(!routerSource.includes('sendMail('));
(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => { req.session = { adminId: 7, adminEmail: 'admin@example.test', csrfToken: 'csrf-test' }; next(); });
  const imported = { committed:false, recipientParams:null, commitCount:0, rollbackCount:0 };
  const auditEvents = [];
  let failAudit = false;
  const db = {
    async execute(sql) { if (sql.includes('FROM campaign_campaigns WHERE status')) return [[{ id:1, name:'CSV test', status:'draft' }]]; throw new Error('Unexpected SQL: ' + sql); },
    async getConnection() { return {
      async beginTransaction() {}, async commit() { imported.committed=true; imported.commitCount++; }, async rollback() { imported.committed=false; imported.rollbackCount++; }, release() {},
      async execute(sql, params) {
        if (sql.includes('FROM campaign_campaigns WHERE id=? FOR UPDATE')) return [[{ id:1, name:'CSV test', status:'draft' }]];
        if (sql.includes('FROM bounce_suppressions')) return [[{ id:22, email_address:'blocked@example.test' }]];
        if (sql.includes('MAX(run_number)')) return [[{ next_run:1 }]];
        if (sql.startsWith('INSERT INTO campaign_sources')) return [{ insertId:3 }];
        if (sql.startsWith('INSERT INTO campaign_runs')) return [{ insertId:9 }];
        if (sql.startsWith('INSERT INTO campaign_recipients')) { imported.recipientParams=params; return [{ affectedRows:4 }]; }
        throw new Error('Unexpected transaction SQL: ' + sql);
      }
    }; }
  };
  app.use('/campaigns', createCampaignRouter({ db, requireAuth:(req,res,next)=>next(), verifyCsrf:(req,res,next)=>next(), audit:async(req,action,details)=>{ if(failAudit) throw new Error('simulated audit outage'); auditEvents.push({action,details}); }, csrfToken:()=> 'csrf-test', escapeHtml:value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), layout:(title,body)=>'<!doctype html><title>'+title+'</title>'+body }));
  const server = await new Promise(resolve => { const instance=app.listen(0,'127.0.0.1',()=>resolve(instance)); });
  try {
    const base='http://127.0.0.1:'+server.address().port;
    const page=await fetch(base+'/campaigns/standard'); const html=await page.text();
    assert.equal(page.status,200); assert.ok(html.includes('campaignCsvCsrf')); assert.ok(html.includes('campaignCsvSample')); assert.ok(html.includes('/assets/campaign-csv.js?v=20261202-1')); assert.ok(html.includes('5 MB'));
    const denied=await fetch(base+'/campaigns/standard/preview',{method:'POST',headers:{'Content-Type':'text/csv','X-CSRF-Token':'wrong'},body:'email\na@example.test'});
    assert.equal(denied.status,403);
    const preview=await fetch(base+'/campaigns/standard/preview',{method:'POST',headers:{'Content-Type':'text/csv','X-CSRF-Token':'csrf-test'},body:'email,name\na@example.test,Alice'});
    assert.equal(preview.status,200); const data=await preview.json(); assert.equal(data.rows,1); assert.deepEqual(data.headers,['email','name']);
    const csv='email,name\ngood@example.test,Good\nblocked@example.test,Blocked\nGOOD@example.test,Duplicate\nbad,Invalid';
    const importedResponse=await fetch(base+'/campaigns/standard/import',{method:'POST',headers:{'Content-Type':'text/csv','X-CSRF-Token':'csrf-test','X-Campaign-Id':'1','X-File-Name':'audience.csv','X-Email-Column':'email','X-Name-Column':'name'},body:csv});
    assert.equal(importedResponse.status,201); const result=await importedResponse.json();
    assert.deepEqual({eligible:result.eligible,suppressed:result.suppressed,duplicates:result.duplicates,invalid:result.invalid},{eligible:1,suppressed:1,duplicates:1,invalid:1});
    assert.equal(imported.committed,true); assert.equal(imported.recipientParams.length,52);
    assert.deepEqual([imported.recipientParams[9],imported.recipientParams[22],imported.recipientParams[35],imported.recipientParams[48]],['eligible','suppressed','duplicate','invalid']);
    assert.equal(imported.recipientParams[24],'bounce_suppressions:22');
    assert.equal(result.sourceFileRetained,false); assert.equal(result.auditRecorded,true); assert.equal(auditEvents[0].action,'campaign.csv_imported');
    failAudit=true; imported.committed=false;
    const auditFailureResponse=await fetch(base+'/campaigns/standard/import',{method:'POST',headers:{'Content-Type':'text/csv','X-CSRF-Token':'csrf-test','X-Campaign-Id':'1','X-File-Name':'audit-outage.csv','X-Email-Column':'email'},body:'email\nsecond@example.test'});
    assert.equal(auditFailureResponse.status,201); const auditFailure=await auditFailureResponse.json();
    assert.equal(auditFailure.ok,true); assert.equal(auditFailure.auditRecorded,false); assert.match(auditFailure.warning,/Do not repeat this import/);
    assert.equal(imported.committed,true); assert.equal(imported.rollbackCount,0); assert.equal(imported.commitCount,2);
  } finally { await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
  console.log('Campaign core validation, CSV preview/import, suppression, deduplication, ledger and CSRF tests passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
