'use strict';
const express = require('express');
const PAGE_SIZES = [25, 50, 100, 200];
const SORT = {id:'b.id',recipient:'b.recipient_email',mailbox:'i.name',classification:'b.classification',smtp:'b.smtp_code',detected:'b.created_at',suppression:'b.suppression_status'};
function int(value, fallback, min, max) { if (!/^\d+$/.test(String(value == null ? '' : value))) return fallback; const n=Number(value); return Number.isSafeInteger(n)&&n>=min&&n<=max?n:fallback; }
function parseOptions(q) {
  return {page:int(q.page,1,1,1000000),rows:PAGE_SIZES.includes(Number(q.rows))?Number(q.rows):50,
    sort:Object.prototype.hasOwnProperty.call(SORT,q.sort)?q.sort:'detected',dir:String(q.dir).toLowerCase()==='asc'?'ASC':'DESC',
    q:String(q.q||'').trim().slice(0,120),mailbox:String(q.mailbox||'').trim().slice(0,20),
    classification:String(q.classification||'').trim().slice(0,80),suppression:String(q.suppression||'').trim().slice(0,40),
    dateFrom:/^\d{4}-\d{2}-\d{2}$/.test(String(q.dateFrom||''))?String(q.dateFrom):'',
    dateTo:/^\d{4}-\d{2}-\d{2}$/.test(String(q.dateTo||''))?String(q.dateTo):'',
    scanId:q.scanId?int(q.scanId,0,1,Number.MAX_SAFE_INTEGER):0,density:q.density==='comfortable'?'comfortable':'compact'};
}
function buildWhere(o) {
  const c=[],p=[];
  if(o.q){const t='%'+o.q.replace(/[\\%_]/g,'\\$&')+'%';c.push('(b.recipient_email LIKE ? OR b.diagnostic LIKE ? OR b.classification LIKE ? OR b.smtp_code LIKE ? OR b.enhanced_code LIKE ? OR i.name LIKE ?)');p.push(t,t,t,t,t,t);}
  if(o.mailbox){if(!/^\d+$/.test(o.mailbox))throw new Error('Invalid mailbox filter.');c.push('b.inbox_id = ?');p.push(Number(o.mailbox));}
  if(o.classification){c.push('b.classification = ?');p.push(o.classification);}
  if(o.suppression){c.push('b.suppression_status = ?');p.push(o.suppression);}
  if(o.dateFrom){c.push('b.created_at >= ?');p.push(o.dateFrom+' 00:00:00');}
  if(o.dateTo){c.push('b.created_at < DATE_ADD(?, INTERVAL 1 DAY)');p.push(o.dateTo);}
  if(o.scanId){c.push('EXISTS (SELECT 1 FROM bounce_scan_records fsr WHERE fsr.bounce_log_id=b.id AND fsr.scan_id=?)');p.push(o.scanId);}
  return {sql:c.length?'WHERE '+c.join(' AND '):'',params:p};
}
function qs(o,extra) {
  const v=Object.assign({},o,extra||{}),p=new URLSearchParams();
  ['q','mailbox','classification','suppression','dateFrom','dateTo','scanId','rows','sort','dir','density'].forEach(k=>{if(v[k]!==''&&v[k]!==0&&v[k]!==undefined&&v[k]!==null)p.set(k,String(v[k]));});
  if(v.page&&v.page!==1)p.set('page',String(v.page));return p.toString();
}
function createBounceRecordsRouter({db,escapeHtml:e,layout}) {
 const router=express.Router();
 router.get('/api/:id',async(req,res,next)=>{
  try{
   const id=int(req.params.id,0,1,Number.MAX_SAFE_INTEGER);if(!id)return res.status(404).json({error:'Bounce record not found.'});
   const [rows]=await db.execute("SELECT b.id,b.recipient_email,b.smtp_code,b.enhanced_code,b.classification,b.diagnostic,b.parser_result,b.classifier_result,b.suppression_eligible,b.suppression_status,b.subscriber_id,b.subscriber_previous_status,b.suppression_checked_at,b.suppression_error,b.created_at,i.name AS mailbox_name,i.email_address AS mailbox_address,p.message_id,p.message_uid,p.uid_validity,(SELECT GROUP_CONCAT(DISTINCT sr.scan_id ORDER BY sr.scan_id DESC) FROM bounce_scan_records sr WHERE sr.bounce_log_id=b.id) AS scan_ids FROM bounce_logs b LEFT JOIN bounce_inboxes i ON i.id=b.inbox_id LEFT JOIN bounce_processing p ON p.id=b.processing_id WHERE b.id=? LIMIT 1",[id]);
   if(!rows.length)return res.status(404).json({error:'Bounce record not found.'});
   const record=rows[0];['parser_result','classifier_result'].forEach(k=>{if(typeof record[k]==='string'){try{record[k]=JSON.parse(record[k]);}catch(_){}}});
   record.scan_ids=record.scan_ids?record.scan_ids.split(',').map(Number):[];res.set('Cache-Control','no-store').json(record);
  }catch(error){next(error);}
 });
 router.get('/',async(req,res,next)=>{
  try{
   const o=parseOptions(req.query);if(req.query.scanId&&!o.scanId)return res.status(400).send('Invalid scan run.');
   const w=buildWhere(o);
   const [count]=await db.execute('SELECT COUNT(*) AS total FROM bounce_logs b LEFT JOIN bounce_inboxes i ON i.id=b.inbox_id '+w.sql,w.params);
   const total=Number(count[0].total||0),pages=Math.max(1,Math.ceil(total/o.rows)),page=Math.min(o.page,pages),offset=(page-1)*o.rows;
   const [records]=await db.execute("SELECT b.id,b.recipient_email,b.smtp_code,b.enhanced_code,b.classification,b.suppression_eligible,b.suppression_status,b.created_at,i.name AS mailbox_name,(SELECT MAX(sr.scan_id) FROM bounce_scan_records sr WHERE sr.bounce_log_id=b.id) AS latest_scan_id,(SELECT COUNT(*) FROM bounce_scan_records sr WHERE sr.bounce_log_id=b.id) AS scan_count FROM bounce_logs b LEFT JOIN bounce_inboxes i ON i.id=b.inbox_id "+w.sql+" ORDER BY "+SORT[o.sort]+" "+o.dir+",b.id DESC LIMIT ? OFFSET ?",[...w.params,o.rows,offset]);
   const [mailboxes]=await db.execute('SELECT id,name FROM bounce_inboxes ORDER BY name');
   const [classes]=await db.execute("SELECT DISTINCT classification FROM bounce_logs WHERE classification IS NOT NULL AND classification<>'' ORDER BY classification");
   const [states]=await db.execute("SELECT DISTINCT suppression_status FROM bounce_logs WHERE suppression_status IS NOT NULL AND suppression_status<>'' ORDER BY suppression_status");
   const opt=(value,label,current)=>'<option value="'+e(String(value))+'"'+(String(value)===String(current)?' selected':'')+'>'+e(label)+'</option>';
   const sortLink=(key,label)=>'<a class="records-sort" href="/bounce-records?'+qs(o,{sort:key,dir:o.sort===key&&o.dir==='DESC'?'asc':'desc',page:1})+'">'+label+(o.sort===key?(o.dir==='DESC'?' ↓':' ↑'):'')+'</a>';
   const dataRows=records.length?records.map(b=>{
    const id=Number(b.id),cl=String(b.classification||'unknown'),label=cl.replace(/_/g,' ');
    const tone=['user_unknown','invalid_address','mailbox_disabled'].includes(cl)?'address':['ip_blacklisted','spam_blocked','policy_blocked','auth_failure','relay_denied'].includes(cl)?'sender':['mailbox_full','greylisting','rate_limited','server_error'].includes(cl)?'temporary':'neutral';
    const suppression=String(b.suppression_status||(b.suppression_eligible?'eligible':'not_eligible'));
    const scan=b.latest_scan_id?'<a href="/scan-history/'+Number(b.latest_scan_id)+'">Run #'+Number(b.latest_scan_id)+'</a>'+(Number(b.scan_count)>1?'<small> +'+(Number(b.scan_count)-1)+' more</small>':''):'<span class="legacy-tag">Legacy · no run link</span>';
    return '<tr class="records-data-row"><td class="record-id"><button type="button" class="record-expand" data-record-id="'+id+'" aria-haspopup="dialog" aria-label="Inspect bounce record '+id+'">+</button><button type="button" class="record-id-link" data-record-id="'+id+'">#'+id+'</button></td><td class="record-recipient"><strong>'+e(b.recipient_email||'Not extracted')+'</strong></td><td class="record-mailbox">'+e(b.mailbox_name||'Mailbox removed')+'</td><td class="record-classification"><span class="classification-pill '+tone+'">'+e(label)+'</span></td><td class="record-smtp">'+e(b.smtp_code||'—')+(b.enhanced_code?'<small>'+e(b.enhanced_code)+'</small>':'')+'</td><td class="record-detected">'+e(b.created_at)+'</td><td class="record-suppression"><span class="suppression-pill '+(suppression==='dry_run_eligible'?'review':'muted')+'">'+e(suppression.replace(/_/g,' '))+'</span></td><td class="record-scan">'+scan+'</td></tr>';
   }).join(''):'<tr><td colspan="8" class="records-empty">No bounce records match these filters. Adjust the search or clear filters.</td></tr>';
   const start=total?offset+1:0,end=Math.min(offset+o.rows,total),links=[];
   for(let p=Math.max(1,page-2);p<=Math.min(pages,page+2);p++)links.push('<a class="records-page-link'+(p===page?' active':'')+'" href="/bounce-records?'+qs(o,{page:p})+'"'+(p===page?' aria-current="page"':'')+'>'+p+'</a>');
   const pagination='<div class="records-pagination"><div>Showing <strong>'+start.toLocaleString()+'–'+end.toLocaleString()+'</strong> of <strong>'+total.toLocaleString()+'</strong> records</div><nav aria-label="Records pagination"><a class="records-page-link'+(page===1?' disabled':'')+'" href="/bounce-records?'+qs(o,{page:Math.max(1,page-1)})+'">Previous</a>'+links.join('')+'<a class="records-page-link'+(page===pages?' disabled':'')+'" href="/bounce-records?'+qs(o,{page:Math.min(pages,page+1)})+'">Next</a></nav></div>';
   const body='<div class="app-shell"><aside class="sidebar"><div class="brand"><span class="brand-mark small">B</span><span>Bounce<small>RAADUNS OPERATIONS</small></span></div><nav><a href="/dashboard">Overview</a><a href="/mailboxes">Mailbox Accounts</a><a class="active" href="/bounce-records">Bounce Records</a><a href="/suppression-list">Suppression List</a><a href="/scan-history">Scan History</a><a href="#">Activity Logs</a><div class="nav-section">CONFIGURATION</div><a href="/settings/subscriber-database">Subscriber Database</a></nav><div class="sidebar-bottom">Bounce Management</div></aside><main class="main settings-main records-main"><header class="topbar settings-topbar"><div><p class="eyebrow">RECORDS / BOUNCE HISTORY</p><h1>Bounce Records</h1><p class="page-description">Search, filter and inspect persisted bounce evidence across mailbox scans.</p></div><div class="user-menu"><span class="user-avatar">R</span><span>'+e(req.session.adminEmail||'')+'</span><a class="text-link" href="/scan-history">Scan History</a></div></header>'+
   '<section class="records-toolbar panel"><form class="records-search" method="get" action="/bounce-records"><label class="records-search-box"><span>⌕</span><input type="search" name="q" value="'+e(o.q)+'" placeholder="Search recipient, mailbox, diagnostic or SMTP code"></label><input type="hidden" name="rows" value="'+o.rows+'"><input type="hidden" name="density" value="'+o.density+'"><input type="hidden" name="mailbox" value="'+e(o.mailbox)+'"><input type="hidden" name="classification" value="'+e(o.classification)+'"><input type="hidden" name="suppression" value="'+e(o.suppression)+'"><input type="hidden" name="dateFrom" value="'+e(o.dateFrom)+'"><input type="hidden" name="dateTo" value="'+e(o.dateTo)+'">'+(o.scanId?'<input type="hidden" name="scanId" value="'+o.scanId+'">':'')+'<button class="button-primary" type="submit">Search</button><a class="button-secondary action-link" href="/bounce-records">Clear</a></form>'+
   '<form class="records-filters" method="get" action="/bounce-records"><input type="hidden" name="q" value="'+e(o.q)+'"><input type="hidden" name="rows" value="'+o.rows+'"><input type="hidden" name="density" value="'+o.density+'">'+(o.scanId?'<input type="hidden" name="scanId" value="'+o.scanId+'">':'')+
   '<label>Mailbox<select name="mailbox"><option value="">All mailboxes</option>'+mailboxes.map(m=>opt(m.id,m.name,o.mailbox)).join('')+'</select></label><label>Classification<select name="classification"><option value="">All classifications</option>'+classes.map(c=>opt(c.classification,String(c.classification).replace(/_/g,' '),o.classification)).join('')+'</select></label><label>Suppression<select name="suppression"><option value="">All outcomes</option>'+states.map(s=>opt(s.suppression_status,String(s.suppression_status).replace(/_/g,' '),o.suppression)).join('')+'</select></label><label>From<input type="date" name="dateFrom" value="'+e(o.dateFrom)+'"></label><label>To<input type="date" name="dateTo" value="'+e(o.dateTo)+'"></label><button class="button-secondary" type="submit">Apply filters</button></form></section>'+
   '<section class="records-table-section"><div class="records-table-heading"><div><h2>Detected events</h2><p>Select a record to inspect its full diagnostic, classifier evidence and suppression assessment.</p></div><div class="records-table-tools"><label>Show rows<select id="records-row-count">'+PAGE_SIZES.map(s=>'<option value="'+s+'"'+(s===o.rows?' selected':'')+'>'+s+'</option>').join('')+'</select></label><details class="records-columns"><summary>Columns</summary><div class="records-columns-menu">'+[['recipient','Recipient'],['mailbox','Mailbox'],['classification','Classification'],['smtp','SMTP evidence'],['detected','Detected'],['suppression','Suppression'],['scan','Scan run']].map(x=>'<label><input type="checkbox" data-column="'+x[0]+'" checked> '+x[1]+'</label>').join('')+'</div></details><label>Density<select id="records-density"><option value="compact"'+(o.density==='compact'?' selected':'')+'>Compact</option><option value="comfortable"'+(o.density==='comfortable'?' selected':'')+'>Comfortable</option></select></label></div></div>'+
   '<div class="panel table-panel records-table-panel"><div class="table-scroll"><table class="scan-table records-table '+o.density+'" id="bounce-records-table"><thead><tr><th>ID</th><th>'+sortLink('recipient','Recipient')+'</th><th>'+sortLink('mailbox','Mailbox')+'</th><th>'+sortLink('classification','Classification')+'</th><th>'+sortLink('smtp','SMTP evidence')+'</th><th>'+sortLink('detected','Detected')+'</th><th>'+sortLink('suppression','Suppression')+'</th><th>Scan run</th></tr></thead><tbody>'+dataRows+'</tbody></table></div></div>'+pagination+'</section><footer>Bounce · Internal administrative system</footer></main></div>'+
   '<div class="record-modal-backdrop" id="record-modal" hidden><section class="record-modal" role="dialog" aria-modal="true" aria-labelledby="record-modal-title" tabindex="-1"><header class="record-modal-header"><div><p class="eyebrow">BOUNCE RECORD INSPECTION</p><h2 id="record-modal-title">Record details</h2><p id="record-modal-subtitle" class="record-modal-subtitle">Loading persisted evidence…</p></div><button type="button" class="record-modal-close" data-modal-close aria-label="Close inspection">×</button></header><div class="record-modal-body" id="record-modal-body"><p class="detail-loading">Loading diagnostic evidence…</p></div><footer class="record-modal-footer"><span>Read-only inspection · No subscriber changes are made here</span><button type="button" class="button-secondary" data-modal-close>Close</button></footer></section></div><script src="/assets/bounce-records.js?v=20261202-2" defer></script>'; 
   res.set('Cache-Control','no-store').type('html').send(layout('Bounce Records',body));
  }catch(error){next(error);}
 });
 return router;
}
module.exports={createBounceRecordsRouter,parseOptions,buildWhere};
