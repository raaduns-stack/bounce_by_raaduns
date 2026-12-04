'use strict';

const express = require('express');
const net = require('node:net');
const { createAbusixLookup } = require('./sender-abusix');

function formatDate(value) {
  if (!value) return 'Never';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-GB', { dateStyle:'medium', timeStyle:'short' });
}
function labelStatus(status) {
  const value = String(status || 'unknown').toLowerCase();
  return ({listed:'Listed', clear:'Not listed', pass:'Not listed', fail:'Listed', unknown:'Unknown', unavailable:'Unavailable', error:'Error', stale:'Stale'})[value] || 'Unknown';
}
function evidenceSummary(row) {
  let data = row.evidence || {};
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = {}; } }
  const details = data.details || {};
  const parts = [data.summary || 'Provider returned no explanatory summary.'];
  const failed = Array.isArray(details.failed) ? details.failed : [];
  const codes = Array.isArray(details.responseCodes) ? details.responseCodes : [];
  const warnings = Array.isArray(details.warnings) ? details.warnings : [];
  const timeouts = Array.isArray(details.timeouts) ? details.timeouts : [];
  if (failed.length) parts.push('Listing matches: ' + failed.map(x => [x.Name, x.Info].filter(Boolean).join(' — ')).join('; '));
  if (codes.length) parts.push('DNS response codes: ' + codes.join(', '));
  if (warnings.length) parts.push('Warnings: ' + warnings.map(x => [x.Name, x.Info].filter(Boolean).join(' — ')).join('; '));
  if (timeouts.length) parts.push('Timed out checks: ' + timeouts.map(x => x.Name || x).join(', '));
  if (details.reason) parts.push('Reason: ' + details.reason);
  if (details.errorCode) parts.push('Error: ' + details.errorCode);
  return parts.join(' · ');
}
function statusClass(status) {
  const value = String(status || 'unknown').toLowerCase();
  if (['listed','fail'].includes(value)) return 'bad';
  if (['clear','pass'].includes(value)) return 'good';
  if (['unavailable','error','stale'].includes(value)) return 'warn';
  return 'neutral';
}
function normalizeMxToolboxResult(payload) {
  const failed = Array.isArray(payload?.Failed) ? payload.Failed : [];
  const passed = Array.isArray(payload?.Passed) ? payload.Passed : [];
  const timeouts = Array.isArray(payload?.Timeouts) ? payload.Timeouts : [];
  const warnings = Array.isArray(payload?.Warnings) ? payload.Warnings : [];
  if (failed.length) return { status:'listed', isListed:1, summary:'One or more blacklist checks reported a listing.', evidence:{failed,passed,warnings,timeouts} };
  if (passed.length && !timeouts.length && !warnings.some(x=>/timeout|unavailable|error/i.test(String(x?.Name||'')+' '+String(x?.Info||'')))) return { status:'clear', isListed:0, summary:'No listing was reported by the completed blacklist checks.', evidence:{failed,passed,warnings,timeouts} };
  return { status:'unknown', isListed:null, summary:'The provider returned incomplete or inconclusive blacklist evidence.', evidence:{failed,passed,warnings,timeouts} };
}

function createSenderBlacklistRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout, fetchImpl = global.fetch, abusixLookup = createAbusixLookup() }) {
  const router = express.Router();
  const e = escapeHtml;

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const [domains, ips, checks, sources] = await Promise.all([
        db.query('SELECT id,domain FROM sender_domains ORDER BY domain'),
        db.query("SELECT id,ip_address,ip_type,verification_status,domain_id,sender_account_id FROM sender_ip_addresses ORDER BY ip_address"),
        db.query('SELECT id,health_check_id,asset_type,asset_value,source_name,source_status,is_listed,checked_at,evidence FROM sender_blacklist_checks ORDER BY checked_at DESC,id DESC LIMIT 100'),
        db.query("SELECT id,provider,display_name,status,last_checked_at,last_error_summary FROM sender_integrations WHERE provider LIKE '%blacklist%' OR provider LIKE '%reputation%' OR provider LIKE '%dnsbl%' ORDER BY display_name,id")
      ]);
      const domainRows = domains[0], ipRows = ips[0], checkRows = checks[0], sourceRows = sources[0];
      const listed = checkRows.filter(row => Number(row.is_listed) === 1 || ['listed','fail'].includes(String(row.source_status).toLowerCase())).length;
      const unknown = checkRows.filter(row => row.is_listed == null || ['unknown','unavailable','error','stale'].includes(String(row.source_status).toLowerCase())).length;
      const latest = checkRows[0] ? formatDate(checkRows[0].checked_at) : 'Never';
      const abusixConfigured = Boolean(process.env.ABUSIX_DNSBL_API_KEY);
      const apiConfigured=Boolean(process.env.MXTOOLBOX_API_KEY);
      const sourceCards = sourceRows.length ? sourceRows.map(source => '<article class="bl-source-card"><div><strong>'+e(source.display_name)+'</strong><small>'+e(source.provider)+'</small></div><span class="health-pill '+(source.status==='connected'?'good':'neutral')+'">'+e(String(source.status||'not configured').replace(/_/g,' '))+'</span><small>Last checked: '+e(formatDate(source.last_checked_at))+'</small>'+(source.last_error_summary?'<p>'+e(source.last_error_summary)+'</p>':'')+'</article>').join('') : '<div class="bl-empty"><strong>No database-managed reputation source configured</strong><p>Configured DNSBL providers are shown separately. The platform will not infer a clean result from an unavailable source.</p><a class="button-primary" href="/sender/integrations">Review integrations →</a></div>';
      const abusixCard = '<article class="bl-source-card"><div><strong>Abusix Mail Intelligence</strong><small>Combined DNSBL · IPv4</small></div><span class="health-pill '+(abusixConfigured?'good':'neutral')+'">'+(abusixConfigured?'configured':'not configured')+'</span><small>Daily scheduled + administrator check</small></article>';
      const mxCard = '<article class="bl-source-card"><div><strong>MxToolbox</strong><small>IP blacklist lookup API</small></div><span class="health-pill '+(apiConfigured?'good':'neutral')+'">'+(apiConfigured?'configured':'not configured')+'</span><small>Daily check only when network quota is available</small></article>';
      const sourceCardsWithAbusix = abusixCard + mxCard;
      const assets = domainRows.map(domain => ({type:'domain',value:domain.domain,href:'/sender/domains'})).concat(ipRows.map(ip => ({type:'IP address',value:ip.ip_address,href:'/sender/domains',kind:ip.ip_type==='discovered'?'DNS endpoint candidate':'registered IP',id:ip.id,eligible:ip.verification_status==='verified'})));
      const token = csrfToken ? csrfToken(req) : (req.session?.csrfToken || '');
      const assetRows = assets.length ? assets.map(asset => {
        const rows = checkRows.filter(row => row.asset_type === (asset.type === 'IP address' ? 'ip' : 'domain') && row.asset_value === asset.value);
        const latestBySource = new Map();
        for (const row of rows) if (!latestBySource.has(row.source_name)) latestBySource.set(row.source_name, row);
        const statuses = ['Abusix','MxToolbox'].map(source => ({ source, row: latestBySource.get(source) }));
        const anyListed = statuses.some(item => item.row && (Number(item.row.is_listed) === 1 || ['listed','fail'].includes(String(item.row.source_status).toLowerCase())));
        const allClear = statuses.every(item => item.row && Number(item.row.is_listed) === 0 && ['clear','pass'].includes(String(item.row.source_status).toLowerCase()));
        const overall = anyListed ? 'Listed' : allClear ? 'Not listed' : rows.length ? 'Unknown' : 'Not checked';
        const detail = statuses.map(item => item.source + ': ' + (item.row ? labelStatus(item.row.source_status) : 'Not checked')).join(' · ');
        return '<tr><td><strong>'+e(asset.value)+'</strong>'+(asset.kind?'<small>'+e(asset.kind)+'</small>':'')+'</td><td>'+e(asset.type)+'</td><td><span class="health-pill '+statusClass(overall.toLowerCase())+'">'+overall+'</span></td><td><span class="bl-muted">'+e(detail)+(asset.type==='IP address'?(asset.eligible?' · Verified':' · Ownership not verified / candidate'):' · Domain lookup not enabled')+'</span></td><td>'+(asset.eligible?'<div class="bl-actions"><form method="post" action="/sender/blacklists/ip/'+Number(asset.id)+'/abusix-check"><input type="hidden" name="_csrf" value="'+e(token)+'"><button class="button-secondary" type="submit" '+(abusixConfigured?'':'disabled')+'>Check Abusix</button></form><form method="post" action="/sender/blacklists/ip/'+Number(asset.id)+'/check"><input type="hidden" name="_csrf" value="'+e(token)+'"><button class="button-secondary" type="submit" '+(apiConfigured?'':'disabled')+'>Check MxToolbox</button></form></div>':'<a href="'+asset.href+'">View asset →</a>')+'</td></tr>';
      }).join('') : '<tr><td colspan="5" class="health-table-empty">No registered domains or IP addresses. Add assets in Domains &amp; IPs first.</td></tr>';
      const historyRows = checkRows.length ? checkRows.map(row => '<tr><td><strong>'+e(row.asset_value)+'</strong><small>'+e(row.asset_type)+' · #'+Number(row.id)+'</small></td><td>'+e(row.source_name)+'</td><td><span class="health-pill '+statusClass(row.source_status)+'">'+labelStatus(row.source_status)+'</span></td><td>'+e(formatDate(row.checked_at))+'</td><td>'+'<span class="bl-evidence-detail">'+e(evidenceSummary(row))+'</span>'+'</td></tr>').join('') : '<tr><td colspan="5" class="health-table-empty">No blacklist checks have been recorded. History will appear here after an approved source integration is configured and checks are run.</td></tr>';
      const notice=req.query.result==='checked'?'<div class="health-flash success">Blacklist check saved.</div>':req.query.error?'<div class="health-flash error">'+e(String(req.query.error).slice(0,200))+'</div>':'';
      const body='<div class="app-shell sender-domain-page" data-nav-path="/sender/blacklists"><main class="main settings-main sender-main bl-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / REPUTATION</p><h1>Blacklist monitoring</h1><p class="page-description">Track exact-match listing evidence for registered sending domains and IP addresses.</p></div><div class="bl-header-meta"><span class="domain-count-pill">'+assets.length+' monitored assets</span><span class="health-updated">Latest result · '+e(latest)+'</span></div></header>'+notice+'<section class="domain-hero bl-hero"><div><span class="sender-kicker">REPUTATION / LISTING STATUS</span><h2>Know whether a registered sending asset appears on a monitored blacklist.</h2><p>Results are source-specific and evidence-backed. '+(abusixConfigured?'Abusix DNSBL is configured for daily scheduled and administrator-triggered IPv4 checks.':'Abusix DNSBL credentials are not configured.')+' Unavailable or incomplete results remain Unknown—not clean.</p><div class="domain-hero-actions"><a class="button-primary" href="/sender/integrations">Manage approved sources →</a><a class="button-hero-secondary" href="#blacklist-history">View check history</a></div></div><div class="domain-hero-art"><span class="domain-orbit orbit-one"></span><span class="domain-orbit orbit-two"></span><span class="domain-shield">!</span><span class="orbit-label label-top">DNSBL</span><span class="orbit-label label-right">IP</span><span class="orbit-label label-bottom">DOMAIN</span></div></section><section class="domain-overview-metrics bl-metrics"><article><span>Registered domains</span><strong>'+domainRows.length+'</strong><small>Domain assets in scope</small></article><article><span>Registered IP assets</span><strong>'+ipRows.length+'</strong><small>Includes DNS endpoint candidates</small></article><article><span>Recorded checks</span><strong>'+checkRows.length+'</strong><small>Latest 100 records displayed</small></article><article><span>Unknown / unavailable</span><strong>'+unknown+'</strong><small>Of displayed check records · '+listed+' listed results</small></article></section><section class="domain-section"><div class="domain-section-head"><div><span class="sender-kicker">SOURCE AVAILABILITY</span><h2>Approved blacklist sources</h2><p>Only configured and validated integrations may be used for live lookups.</p></div><a class="button-secondary" href="/sender/integrations">Integrations →</a></div><div class="bl-source-grid">'+sourceCardsWithAbusix+'</div></section><section class="domain-section"><div class="domain-section-head"><div><span class="sender-kicker">MONITORED INVENTORY</span><h2>Sending domains and IP addresses</h2><p>All registered assets are listed here. Latest source results are combined without treating missing or unavailable providers as clear.</p></div><span class="domain-count-pill">'+assets.length+' assets</span></div><div class="health-history-panel"><div class="table-scroll"><table class="health-history-table bl-table"><thead><tr><th>Asset</th><th>Type</th><th>Listing status</th><th>Source state</th><th>Action</th></tr></thead><tbody>'+assetRows+'</tbody></table></div></div></section><section class="domain-section" id="blacklist-history"><div class="domain-section-head"><div><span class="sender-kicker">AUDITABLE SOURCE EVIDENCE</span><h2>Recent blacklist checks</h2><p>Source, exact asset, listing result and check timestamp. A record is not a global reputation verdict.</p></div><span class="domain-count-pill">'+checkRows.length+' records</span></div><div class="health-history-panel"><div class="table-scroll"><table class="health-history-table bl-table"><thead><tr><th>Asset</th><th>Source</th><th>Result</th><th>Checked</th><th>Evidence</th></tr></thead><tbody>'+historyRows+'</tbody></table></div></div></section><section class="domain-footnote health-limits"><strong>Safety and interpretation</strong><p>Abusix and MxToolbox run daily against verified IP assets. MxToolbox is skipped when its network quota is exhausted; administrator buttons remain available as a manual override. Provider evidence is retained separately. Results are stored as source-specific evidence. No automatic sender suspension or sending changes are performed.</p></section><footer>Sender Management · Blacklist evidence and source monitoring</footer></main></div>';
      res.set('Cache-Control','no-store').type('html').send(layout('Blacklist monitoring',body));
    } catch (error) { next(error); }
  });
  router.post('/ip/:ipId/check', requireAuth, verifyCsrf || ((req,res,next)=>next()), async (req,res) => {
    const ipId=Number(req.params.ipId);
    try {
      if (!Number.isSafeInteger(ipId)||ipId<1) return res.redirect('/sender/blacklists?error='+encodeURIComponent('Invalid IP asset.'));
      const apiKey=process.env.MXTOOLBOX_API_KEY||'';
      if (!apiKey) return res.redirect('/sender/blacklists?error='+encodeURIComponent('MxToolbox API key is not configured.'));
      const [rows]=await db.query("SELECT id,ip_address,ip_type,verification_status,domain_id,sender_account_id FROM sender_ip_addresses WHERE id=? LIMIT 1",[ipId]);
      const ip=rows[0];
      if (!ip || net.isIP(ip.ip_address)===0 || ip.verification_status!=='verified') return res.redirect('/sender/blacklists?error='+encodeURIComponent('Only IP assets confirmed and marked verified can be checked.'));
      const url='https://api.mxtoolbox.com/api/v1/lookup/blacklist/'+encodeURIComponent(ip.ip_address);
      const response=await fetchImpl(url,{headers:{Authorization:apiKey,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error('MxToolbox returned HTTP '+response.status);
      const payload=await response.json();
      const result=normalizeMxToolboxResult(payload);
      const evidence=JSON.stringify({provider:'MxToolbox',command:'blacklist',uid:payload.UID||null,summary:result.summary,details:result.evidence});
      const [health]=await db.query("INSERT INTO sender_health_checks (sender_account_id,domain_id,ip_address_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (?,?,?,'blacklist',?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())",[ip.sender_account_id||null,ip.domain_id||null,ip.id,result.status,result.summary,evidence]);
      await db.query("INSERT INTO sender_blacklist_checks (health_check_id,asset_type,asset_value,source_name,source_status,is_listed,checked_at,evidence) VALUES (?,'ip',?,'MxToolbox',?,?,UTC_TIMESTAMP(),?)",[health.insertId,ip.ip_address,result.status,result.isListed,evidence]);
      if (audit) await audit(req,'sender.blacklist_mxtoolbox_check',{ipAddress:ip.ip_address,status:result.status,source:'MxToolbox'});
      return res.redirect('/sender/blacklists?result=checked');
    } catch(error) {
      try {
        const [rows] = await db.query("SELECT id,ip_address,sender_account_id,domain_id FROM sender_ip_addresses WHERE id=? AND verification_status='verified' LIMIT 1",[ipId]);
        const ip = rows[0];
        if (ip) {
          const summary = 'MxToolbox lookup did not produce a verdict: ' + String(error.message || 'provider error').slice(0,140);
          const evidence = JSON.stringify({ provider:'MxToolbox', trigger:'administrator_manual', reason:'provider_lookup_failed', errorCode:String(error.code || 'LOOKUP_ERROR'), summary });
          const [health] = await db.query("INSERT INTO sender_health_checks (sender_account_id,domain_id,ip_address_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (?,?,?,'blacklist','unknown',?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())",[ip.sender_account_id||null,ip.domain_id||null,ip.id,summary,evidence]);
          await db.query("INSERT INTO sender_blacklist_checks (health_check_id,asset_type,asset_value,source_name,source_status,is_listed,checked_at,evidence) VALUES (?,'ip',?,'MxToolbox','unknown',NULL,UTC_TIMESTAMP(),?)",[health.insertId,ip.ip_address,evidence]);
        }
      } catch (persistError) { console.error('[sender-mxtoolbox] failed to persist unknown result:', persistError.message); }
      if (audit) await audit(req,'sender.blacklist_mxtoolbox_check_failed',{ipId,message:String(error.message||'Lookup failed').slice(0,180)}).catch(()=>{});
      return res.redirect('/sender/blacklists?error='+encodeURIComponent('MxToolbox returned no verdict. The attempt is recorded as Unknown.'));
    }
  });
  router.post('/ip/:ipId/abusix-check', requireAuth, verifyCsrf || ((req,res,next)=>next()), async (req,res) => {
    const ipId=Number(req.params.ipId);
    try {
      if (!Number.isSafeInteger(ipId)||ipId<1) return res.redirect('/sender/blacklists?error='+encodeURIComponent('Invalid IP asset.'));
      if (!process.env.ABUSIX_DNSBL_API_KEY) return res.redirect('/sender/blacklists?error='+encodeURIComponent('Abusix DNSBL key is not configured.'));
      const [rows]=await db.query("SELECT id,ip_address,ip_type,verification_status,domain_id,sender_account_id FROM sender_ip_addresses WHERE id=? LIMIT 1",[ipId]);
      const ip=rows[0];
      if (!ip || net.isIP(ip.ip_address)!==4 || ip.verification_status!=='verified') return res.redirect('/sender/blacklists?error='+encodeURIComponent('Only verified IPv4 assets can be checked by Abusix.'));
      const result=await abusixLookup(ip.ip_address);
      const evidence=JSON.stringify({provider:'Abusix',zone:result.evidence?.zone||'combined.mail.abusix.zone',summary:result.summary,details:result.evidence||{},checkedAt:new Date().toISOString()});
      const [health]=await db.query("INSERT INTO sender_health_checks (sender_account_id,domain_id,ip_address_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (?,?,?,'blacklist',?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())",[ip.sender_account_id||null,ip.domain_id||null,ip.id,result.status,result.summary,evidence]);
      await db.query("INSERT INTO sender_blacklist_checks (health_check_id,asset_type,asset_value,source_name,source_status,is_listed,checked_at,evidence) VALUES (?,'ip',?,'Abusix',?,?,UTC_TIMESTAMP(),?)",[health.insertId,ip.ip_address,result.status,result.isListed,evidence]);
      if (audit) await audit(req,'sender.blacklist_abusix_check',{ipAddress:ip.ip_address,status:result.status,source:'Abusix'});
      return res.redirect('/sender/blacklists?result=checked');
    } catch(error) {
      if (audit) await audit(req,'sender.blacklist_abusix_check_failed',{ipId,message:String(error.message||'Lookup failed').slice(0,180)}).catch(()=>{});
      return res.redirect('/sender/blacklists?error='+encodeURIComponent('Abusix lookup failed. Result was not classified as clear.'));
    }
  });
  return router;
}
module.exports={createSenderBlacklistRouter,labelStatus,statusClass,normalizeMxToolboxResult};
