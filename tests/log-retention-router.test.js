'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { createLogRetentionRouter } = require('../src/log-retention-router');
const { renderSidebar } = require('../src/navigation');
const db = {
  async query(sql) {
    if (sql.includes('FROM bounce_retention_policies p')) return [[{id:2,name:'No history policy',age_value:90,age_unit:'day',capture_status:'captured',scope_all_mailboxes:1,mailbox_count:4,is_enabled:0,archived_at:null,run_count:0,audit_count:0,last_run:null},{id:1,name:'Historical policy',age_value:30,age_unit:'day',capture_status:'either',scope_all_mailboxes:0,mailbox_count:1,is_enabled:0,archived_at:null,run_count:1,audit_count:2,last_run:'2026-12-01'}]];
    if (sql.includes('FROM bounce_inboxes')) return [[{id:1,name:'Test mailbox',email_address:'test@example.invalid',is_enabled:0}]];
    if (sql.includes('FROM bounce_retention_runs r')) return [[]];
    if (sql.includes('FROM bounce_retention_audit a')) return [[]];
    throw new Error('Unexpected SQL: '+sql);
  },
  async getConnection() {
    return {
      async beginTransaction(){}, async commit(){this.committed=true;}, async rollback(){},
      async execute(sql,params) {
        if(sql.includes('SELECT id,is_enabled,archived_at FROM bounce_retention_policies')) return [[{id:2,is_enabled:0,archived_at:null}]];
        if(sql.includes('SELECT (SELECT COUNT(*) FROM bounce_retention_runs')) return [[{run_count:0,audit_count:0}]];
        if(sql.startsWith('DELETE FROM bounce_retention_policies')) { this.deleted=true; return [{affectedRows:1}]; }
        throw new Error('Unexpected connection SQL: '+sql);
      },
      release(){}
    };
  }
};
const app=express();
app.use(express.urlencoded({extended:false}));
app.use((req,res,next)=>{req.session={adminEmail:'admin@example.invalid',adminId:1};next();});
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const layout=(title,body)=>body.replace('<div class="app-shell" data-nav-path="/log-retention">','<div class="app-shell" data-nav-path="/log-retention">'+renderSidebar('/log-retention'));
app.use(createLogRetentionRouter({db,requireAuth:(req,res,next)=>next(),verifyCsrf:(req,res,next)=>next(),audit:async()=>{},csrfToken:()=> 'csrf-test',escapeHtml,layout}));
(async()=>{
 const server=app.listen(0);
 try{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/log-retention');
  assert.equal(response.status,200);
  const html=await response.text();
  for(const text of ['Log Retention','Create a retention policy','Captured only','Not captured only','Keep indefinitely (recommended)','Deletion audit','Historical policies are archived to preserve their audit trail','All mailboxes','future active mailboxes','Selected mailboxes','Search by mailbox name or email','retention-reveal-action','/assets/log-retention.js?v=20261202-1','Confirm delete','Confirm archive','/log-retention/delete']) assert.ok(html.includes(text),'Missing '+text);
  assert.ok(html.includes('href="/log-retention" class="active"'));
  const deletion=await fetch('http://127.0.0.1:'+server.address().port+'/log-retention/delete',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'id=2&_csrf=csrf-test',redirect:'manual'});
  assert.equal(deletion.status,303);
  assert.equal(deletion.headers.get('location'),'/log-retention?deleted=1');
  console.log('Log retention administration page and policy deletion route tests passed.');
 }finally{server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
