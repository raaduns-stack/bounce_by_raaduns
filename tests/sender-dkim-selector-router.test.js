'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { createSenderDomainsRouter } = require('../src/sender-domain-router');
(async () => {
  const writes=[]; const audits=[]; let duplicate=false; let deleted=false;
  const db={
    async query(sql){
      if(sql.includes('FROM sender_accounts')) return [[]];
      if(sql.includes('FROM sender_domains')) return [[]];
      if(sql.includes('FROM sender_ip_addresses')) return [[]];
      if(sql.includes('FROM sender_domain_dkim_selectors')) return [[]];
      throw new Error('Unexpected query: '+sql);
    },
    async execute(sql,params){
      if(sql.startsWith('SELECT id FROM sender_domains')) return [[{id:4}]];
      if(sql.startsWith('SELECT id FROM sender_domain_accounts')) return [[{id:8}]];
      if(sql.startsWith('SELECT id FROM sender_domain_dkim_selectors')) return [duplicate?[{id:9}]:[]];
      if(sql.startsWith('INSERT INTO sender_domain_dkim_selectors')) {writes.push({sql,params});return [{insertId:21}];}
      if(sql.startsWith('SELECT id,domain_id,selector FROM sender_domain_dkim_selectors')) return [[{id:21,domain_id:4,selector:'s1'}]];
      if(sql.startsWith('DELETE FROM sender_domain_dkim_selectors')) {deleted=true;writes.push({sql,params});return [{affectedRows:1}];}
      throw new Error('Unexpected execute: '+sql);
    }
  };
  const app=express();app.use(express.urlencoded({extended:false}));app.use((req,res,next)=>{req.session={adminId:7,adminEmail:'admin@example.test'};next();});
  app.use('/sender/domains',createSenderDomainsRouter({db,requireAuth:(req,res,next)=>next(),verifyCsrf:(req,res,next)=>req.body._csrf==='csrf-test'?next():res.sendStatus(403),audit:async(_req,event,details)=>audits.push({event,details}),csrfToken:()=>'csrf-test',escapeHtml:v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),layout:(title,body)=>'<!doctype html><title>'+title+'</title>'+body}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  try{
    const base='http://127.0.0.1:'+server.address().port+'/sender/domains';
    const form=new URLSearchParams({_csrf:'csrf-test',domain_id:'4',provider_name:'SendGrid',selector:'s1',sender_account_id:'8'});
    let response=await fetch(base+'/dkim/save',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:form,redirect:'manual'});
    assert.equal(response.status,302);assert.equal(writes.length,1);assert.deepEqual(writes[0].params,[4,8,'SendGrid','s1']);assert.ok(audits.some(x=>x.event==='sender.dkim_selector_created'));
    duplicate=true;response=await fetch(base+'/dkim/save',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:form,redirect:'manual'});assert.equal(response.status,302);assert.equal(writes.length,1,'duplicate selector must not be inserted');
    response=await fetch(base+'/dkim/delete',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({_csrf:'csrf-test',id:'21'}),redirect:'manual'});assert.equal(response.status,302);assert.equal(deleted,true);assert.ok(audits.some(x=>x.event==='sender.dkim_selector_deleted'));
    console.log('DKIM selector create, associated-account validation, duplicate prevention, delete and audit tests passed.');
  }finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
})().catch(e=>{console.error(e);process.exitCode=1;});
