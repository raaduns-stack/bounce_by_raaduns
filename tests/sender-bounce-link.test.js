'use strict';
const assert = require('node:assert/strict');
process.env.SENDER_ENCRYPTION_KEY = 'c'.repeat(64);
process.env.MAILBOX_ENCRYPTION_KEY = 'd'.repeat(64);
const express = require('express');
const { createSenderAccountsRouter, validateBounceMailbox } = require('../src/sender-account-router');
const { decryptMailboxPassword } = require('../src/mailbox-crypto');
(async () => {
  const audits=[]; let sender=null, senderCredential=null, bounceInbox=null, imapCalls=0;
  const db={
    async query(){return [sender?[{...sender,has_credential:senderCredential?1:0}]:[]];},
    async execute(sql,params){
      if(sql.startsWith('SELECT id FROM bounce_inboxes WHERE email_address=')) return [bounceInbox?[{id:bounceInbox.id}]:[]];
      if(sql.startsWith('INSERT INTO bounce_inboxes')) { bounceInbox={id:51,name:params[0],email_address:params[1],imap_host:params[2],imap_port:params[3],encryption:params[4],username:params[5],password_ciphertext:params[6],is_enabled:0,connection_verified_at:params[7],connection_verified_hash:params[8],connection_test_status:params[9],connection_test_message:params[10]}; return [{insertId:51}]; }
      throw new Error('Unexpected DB SQL: '+sql);
    },
    async getConnection(){return {async beginTransaction(){},async commit(){},async rollback(){},release(){},async execute(sql,params){
      if(sql.startsWith('INSERT IGNORE INTO sender_domains')) return [{affectedRows:1}];
      if(sql.startsWith('SELECT id FROM sender_domains')) return [[{id:31}]];
      if(sql.startsWith('DELETE FROM sender_domain_accounts')) return [{affectedRows:0}];
      if(sql.startsWith('INSERT IGNORE INTO sender_domain_accounts')) return [{affectedRows:1}];
      if(sql.startsWith('DELETE FROM sender_ip_addresses')) return [{affectedRows:0}];
      if(sql.startsWith('INSERT INTO sender_accounts')) {sender={id:12,name:params[0],sender_email:params[1],transport_type:params[2],provider:params[3],host:params[4],port:params[5],security_mode:params[6],username:params[7],status:'paused'};return [{insertId:12}];}
      if(sql.startsWith('INSERT INTO sender_credentials')) {senderCredential={credential_type:params[1],encrypted_payload:params[2]};return [{affectedRows:1}];}
      if(sql.startsWith('DELETE FROM sender_credentials')) return [{affectedRows:0}];
      throw new Error('Unexpected transaction SQL: '+sql);
    }};}
  };
  const app=express(); app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{req.session={adminId:7,adminEmail:'admin@example.test'};next();});
  app.use('/sender/accounts',createSenderAccountsRouter({db,requireAuth:(q,s,n)=>n(),verifyCsrf:(q,s,n)=>q.body._csrf==='csrf-test'?n():s.sendStatus(403),audit:async(q,a,d)=>audits.push({action:a,details:d}),csrfToken:()=>'csrf-test',escapeHtml:v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),layout:(t,b)=>'<!doctype html><title>'+t+'</title><body>'+b+'</body></html>',imapTester:async c=>{imapCalls++;assert.equal(c.password,'separate-imap-secret');return {messages:8};}}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  try{
    const address=server.address();
    const form=new URLSearchParams({_csrf:'csrf-test',name:'SendGrid sender',sender_email:'alerts@example.test',transport_type:'provider_api',api_provider:'sendgrid_api',api_secret:'sendgrid-api-secret',also_add_to_bounce:'1',imap_name:'Alerts bounce inbox',imap_host:'imap.example.test',imap_port:'993',imap_security:'tls',imap_username:'alerts@example.test',imap_password:'separate-imap-secret'});
    const response=await fetch('http://127.0.0.1:'+address.port+'/sender/accounts/save',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:form,redirect:'manual'});
    assert.equal(response.status,302); assert.equal(sender.transport_type,'provider_api'); assert.equal(senderCredential.credential_type,'provider_token');
    assert.equal(imapCalls,1); assert.equal(bounceInbox.email_address,'alerts@example.test'); assert.equal(bounceInbox.imap_host,'imap.example.test'); assert.equal(bounceInbox.is_enabled,0); assert.equal(bounceInbox.connection_test_status,'passed');
    assert.equal(decryptMailboxPassword(bounceInbox.password_ciphertext),'separate-imap-secret'); assert.ok(!bounceInbox.password_ciphertext.includes('separate-imap-secret')); assert.ok(!JSON.stringify(audits).includes('separate-imap-secret')); assert.ok(audits.some(x=>x.action==='sender.bounce_mailbox_linked'));
    const page=await fetch('http://127.0.0.1:'+address.port+'/sender/accounts'); const html=await page.text(); assert.ok(html.includes('Also configure this sender identity in Bounce Management')); assert.ok(html.includes('sender-account-form.js?v=20261202-19'));
    assert.throws(()=>validateBounceMailbox({imap_name:'A inbox',sender_email:'a@example.test',imap_host:'imap.example.test',imap_port:'993',imap_security:'tls',imap_username:'a@example.test',imap_password:''}),/separate from the SMTP\/API credential/);
    console.log('Provider-independent Sender-to-Bounce integration, separate IMAP credential encryption, read-only verification and paused-by-default tests passed.');
  }finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
})().catch(e=>{console.error(e);process.exitCode=1;});
