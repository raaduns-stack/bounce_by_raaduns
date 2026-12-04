'use strict';
const assert=require('node:assert/strict');
const express=require('express');
const {createSenderHealthRouter}=require('../src/sender-health-router');
(async()=>{
 let audited=null,discovered=[];
 const db={async query(sql){
  if(sql.startsWith('SELECT id FROM sender_domains')) return [[{id:2},{id:5}]];
  if(sql.includes('FROM sender_accounts')) return [[{id:1,name:'Primary',sender_email:'ops@example.test',transport_type:'smtp',host:'smtp.example.test',status:'enabled'}]];
  if(sql.includes('FROM sender_domains')) return [[{id:2,domain:'example.test',dns_evidence:JSON.stringify({status:'pass',checks:[{type:'SPF',status:'pass'},{type:'DMARC',status:'pass'}]}),last_checked_at:'2026-12-03 12:00:00',account_names:'Primary · ops@example.test',account_count:1}]];
  if(sql.includes('FROM sender_ip_addresses')) return [[{id:3,ip_address:'203.0.113.10',ip_type:'discovered',verification_status:'unknown',domain_id:2,domain:'example.test',sender_email:'ops@example.test'}]];
  if(sql.includes('FROM sender_blacklist_checks')) return [[{id:9,asset_type:'ip',asset_value:'203.0.113.10',source_name:'Fixture DNSBL',source_status:'listed',is_listed:1,checked_at:'2026-12-03 12:00:00'}]];
  if(sql.includes('FROM sender_health_checks')) return [[{id:4,check_type:'dns_discovery',status:'pass',summary:'DNS discovery completed',started_at:'2026-12-03 12:00:00',finished_at:'2026-12-03 12:00:01',domain:'example.test'}]];
  throw new Error('Unexpected query: '+sql);
 }};
 const app=express();app.use(express.urlencoded({extended:false}));app.use((req,res,next)=>{req.session={adminId:7,adminEmail:'admin@example.test'};next()});
 app.use('/sender/health',createSenderHealthRouter({db,requireAuth:(req,res,next)=>next(),verifyCsrf:(req,res,next)=>req.body._csrf==='csrf' ? next():res.sendStatus(403),audit:async(req,action,details)=>{audited={action,details}},csrfToken:()=> 'csrf',escapeHtml:v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),layout:(title,body)=>'<title>'+title+'</title>'+body,discoverDomain:async(db,id,resolver,options)=>{discovered.push({id,options});return {domainId:id,status:id===2?'pass':'unknown'}}}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
 try{
  const base='http://127.0.0.1:'+server.address().port;
  const page=await fetch(base+'/sender/health');const html=await page.text();
  assert.equal(page.status,200);assert.ok(html.includes('Health checks'));assert.ok(html.includes('example.test'));assert.ok(html.includes('203.0.113.10'));assert.ok(html.includes('Blacklist: Not eligible · SMTP endpoint candidate'));assert.ok(html.includes('Blacklist details →'));assert.ok(html.includes('SPF'));assert.ok(html.includes('Recent health checks'));assert.ok(html.includes('Live blacklist checks remain inactive'));assert.ok(html.includes('Only IP assets with verified ownership'));assert.ok(html.includes('same source-specific records shown in Blacklist Monitoring'));assert.ok(html.includes('Recheck DNS'));
  const denied=await fetch(base+'/sender/health/dns/recheck',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'_csrf=wrong',redirect:'manual'});assert.equal(denied.status,403);
  const run=await fetch(base+'/sender/health/dns/recheck',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'_csrf=csrf',redirect:'manual'});assert.equal(run.status,302);assert.equal(discovered.length,2);assert.equal(discovered[0].options.trigger,'manual_health_page');assert.equal(audited.action,'sender.health_dns_recheck');assert.equal(audited.details.pass,1);assert.equal(audited.details.unknown,1);
  console.log('Sender Health page, evidence rendering, CSRF and manual DNS recheck tests passed.');
 }finally{await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()))}
})().catch(error=>{console.error(error);process.exitCode=1});
