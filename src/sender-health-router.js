'use strict';

const express = require('express');
const { discoverSenderDomain } = require('./sender-discovery');

function parseJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}
function formatDate(value) {
  if (!value) return 'Never';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('en-GB', { dateStyle:'medium', timeStyle:'short' });
}
function statusLabel(status) {
  const labels = { pass:'Pass', fail:'Fail', warning:'Warning', unknown:'Unknown', not_configured:'Not configured', paused:'Paused', enabled:'Enabled' };
  return labels[String(status || '').toLowerCase()] || 'Not checked';
}
function statusClass(status) {
  return ['pass','enabled'].includes(String(status || '').toLowerCase()) ? 'good' : ['fail'].includes(String(status || '').toLowerCase()) ? 'bad' : ['warning'].includes(String(status || '').toLowerCase()) ? 'warn' : 'neutral';
}
function createSenderHealthRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout, discoverDomain = discoverSenderDomain }) {
  const router = express.Router();
  const e = escapeHtml;

  async function loadHealth() {
    const [accountRows, domainRows, ipRows, blacklistRows, historyRows, countRows] = await Promise.all([
      db.query('SELECT id,name,sender_email,transport_type,provider,host,status,updated_at FROM sender_accounts ORDER BY name,id'),
      db.query("SELECT d.id,d.domain,d.dns_evidence,d.verification_status,(SELECT MAX(h.finished_at) FROM sender_health_checks h WHERE h.domain_id=d.id) AS last_checked_at,COALESCE(a.account_names,'') AS account_names,COALESCE(a.account_count,0) AS account_count FROM sender_domains d LEFT JOIN (SELECT sda.domain_id,COUNT(DISTINCT sda.sender_account_id) account_count,GROUP_CONCAT(DISTINCT CONCAT(sa.name,' · ',sa.sender_email) ORDER BY sa.sender_email SEPARATOR '\\n') account_names FROM sender_domain_accounts sda JOIN sender_accounts sa ON sa.id=sda.sender_account_id GROUP BY sda.domain_id) a ON a.domain_id=d.id ORDER BY d.domain"),
      db.query('SELECT i.id,i.ip_address,i.ip_type,i.verification_status,i.notes,i.domain_id,i.sender_account_id,d.domain,a.sender_email FROM sender_ip_addresses i LEFT JOIN sender_domains d ON d.id=i.domain_id LEFT JOIN sender_accounts a ON a.id=i.sender_account_id ORDER BY d.domain,i.ip_address'),
      db.query('SELECT b.id,b.asset_type,b.asset_value,b.source_name,b.source_status,b.is_listed,b.checked_at,b.evidence FROM sender_blacklist_checks b JOIN (SELECT asset_type,asset_value,source_name,MAX(id) AS latest_id FROM sender_blacklist_checks GROUP BY asset_type,asset_value,source_name) latest ON latest.latest_id=b.id ORDER BY b.asset_value,b.source_name'),
      db.query('SELECT h.id,h.check_type,h.status,h.summary,h.evidence,h.started_at,h.finished_at,d.domain,a.sender_email,i.ip_address FROM sender_health_checks h LEFT JOIN sender_domains d ON d.id=h.domain_id LEFT JOIN sender_accounts a ON a.id=h.sender_account_id LEFT JOIN sender_ip_addresses i ON i.id=h.ip_address_id ORDER BY h.started_at DESC,h.id DESC LIMIT 30'),
      db.query("SELECT (SELECT COUNT(*) FROM sender_accounts) AS accounts_total,(SELECT COUNT(*) FROM sender_accounts WHERE status='enabled') AS accounts_enabled,(SELECT COUNT(*) FROM sender_accounts WHERE status<>'enabled') AS accounts_paused,(SELECT COUNT(*) FROM sender_domains) AS domains_total,(SELECT COUNT(*) FROM sender_ip_addresses) AS ips_total,(SELECT COUNT(*) FROM sender_health_checks) AS checks_total,(SELECT MAX(finished_at) FROM sender_health_checks) AS last_checked_at")
    ]);
    return { accounts:accountRows[0], domains:domainRows[0], ips:ipRows[0], blacklist:blacklistRows[0], history:historyRows[0], counts:countRows[0][0] || {} };
  }

  router.get('/', requireAuth, async (req,res,next) => {
    try {
      const data = await loadHealth();
      const counts = data.counts;
      const domains = data.domains.map(domain => {
        const evidence = parseJson(domain.dns_evidence) || {};
        const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
        const auth = type => checks.find(item => String(item.type || '').toUpperCase() === type) || null;
        const spf=auth('SPF'), dkim=checks.filter(item=>String(item.type||'').toUpperCase()==='DKIM'), dmarc=auth('DMARC');
        const ips=data.ips.filter(ip=>Number(ip.domain_id)===Number(domain.id)).map(ip=>{ const records=data.blacklist.filter(check=>check.asset_type==='ip' && check.asset_value===ip.ip_address); const listed=records.some(check=>Number(check.is_listed)===1 || String(check.source_status).toLowerCase()==='listed'); const usable=records.length>0 && records.every(check=>['clear','pass','not_listed'].includes(String(check.source_status).toLowerCase()) || check.is_listed===0 || check.is_listed===false); const status=listed?'listed':usable?'clear':'unknown'; const checkedAt=records.map(check=>check.checked_at).filter(Boolean).sort().pop()||null; return {...ip,blacklistStatus:status,blacklistCheckedAt:checkedAt,blacklistSources:records.length}; });
        const accounts=String(domain.account_names||'').split('\n').filter(Boolean);
        return { ...domain, evidence, spf, dkim, dmarc, ips, accounts };
      });
      const passed=domains.filter(d=>d.evidence.status==='pass').length;
      const failed=domains.filter(d=>d.evidence.status==='fail').length;
      const unknown=domains.filter(d=>!d.evidence.status || d.evidence.status==='unknown').length;
      const token=csrfToken(req);
      const flash = req.query.rechecked ? '<div class="health-flash success" role="status">DNS recheck completed for '+Number(req.query.rechecked)+' domains · '+Number(req.query.pass||0)+' passed · '+Number(req.query.warning||0)+' warnings · '+Number(req.query.fail||0)+' failed · '+Number(req.query.unknown||0)+' unknown</div>' : req.query.error ? '<div class="health-flash error" role="alert">'+e(String(req.query.error).slice(0,240))+'</div>' : '';
      const accountRows=data.accounts.length ? data.accounts.map(account=>'<article class="health-account-row"><span class="health-account-mark">'+e(String(account.name||'S').slice(0,1).toUpperCase())+'</span><div class="health-account-copy"><strong>'+e(account.name)+'</strong><small>'+e(account.sender_email)+' · '+e(account.transport_type==='oauth' ? (account.provider||'OAuth') : (account.host||'SMTP hostname not configured'))+'</small></div><span class="health-pill '+statusClass(account.status)+'">'+statusLabel(account.status)+'</span></article>').join('') : '<div class="health-empty">No Sender Accounts registered.</div>';
      const domainCards=domains.length ? domains.map(domain=>{
        const checkChip=(label,result)=>'<div class="health-auth-chip"><span>'+label+'</span><strong class="'+statusClass(result ? result.status : 'not_configured')+'">'+(result ? statusLabel(result.status) : (label==='DKIM'?'Not configured':'Not checked'))+'</strong></div>';
        const ipLine=domain.ips.length ? domain.ips.map(ip=>{ const candidate=ip.ip_type==='discovered'; const owned=String(ip.verification_status).toLowerCase()==='verified'; const label=!owned?(candidate?'Not eligible · SMTP endpoint candidate':'Ownership unverified'):ip.blacklistStatus==='listed'?'Listed':ip.blacklistStatus==='clear'?'Not listed':'Unknown'; const cls=ip.blacklistStatus==='listed'&&owned?'bad':ip.blacklistStatus==='clear'&&owned?'good':'neutral'; return '<span class="health-ip"><strong>'+e(ip.ip_address)+'</strong><small>'+(candidate?'DNS endpoint candidate': 'Registered IP')+' · '+e(statusLabel(ip.verification_status))+'</small><span class="health-ip-blacklist '+cls+'">Blacklist: '+e(label)+'</span>'+(owned&&ip.blacklistCheckedAt?'<small>Checked '+e(formatDate(ip.blacklistCheckedAt))+' · '+Number(ip.blacklistSources)+' source(s)</small>':'')+'</span>'; }).join('') : '<span class="health-muted">No associated IP endpoint</span>'; 
        return '<article class="health-domain-card"><div class="health-domain-head"><div><h3>'+e(domain.domain)+'</h3><p>'+Number(domain.account_count||0)+' linked sender account'+(Number(domain.account_count)===1?'':'s')+'</p></div><span class="health-pill '+statusClass(domain.evidence.status)+'">'+statusLabel(domain.evidence.status)+'</span></div><div class="health-auth-grid">'+checkChip('SPF',domain.spf)+checkChip('DKIM',domain.dkim.length ? (domain.dkim.some(x=>x.status==='fail')?{status:'fail'}:domain.dkim.some(x=>x.status==='pass')?{status:'pass'}:domain.dkim[0]):null)+checkChip('DMARC',domain.dmarc)+'</div><div class="health-ip-row"><span class="health-label">IP endpoints</span>'+ipLine+'</div><div class="health-domain-foot"><span>Last checked: '+e(formatDate(domain.last_checked_at))+'</span><a href="/sender/blacklists">Blacklist details →</a><a href="/sender/domains">Manage domain →</a></div></article>';
      }).join('') : '<div class="health-empty">No sending domains registered yet. Add a Sender Account or register a domain in Domains &amp; IPs.</div>';
      const history=data.history.length ? data.history.map(item=>{
        const evidence=parseJson(item.evidence)||{};
        const summary=evidence.domain ? item.summary : item.summary;
        return '<tr><td><strong>'+e(item.domain||item.sender_email||item.ip_address||'Sender infrastructure')+'</strong><small>#'+Number(item.id)+' · '+e(item.check_type.replace(/_/g,' '))+'</small></td><td><span class="health-pill '+statusClass(item.status)+'">'+statusLabel(item.status)+'</span></td><td>'+e(summary||'No summary recorded')+'</td><td>'+e(formatDate(item.started_at))+'</td><td>'+e(item.finished_at?formatDate(item.finished_at):'In progress')+'</td></tr>';
      }).join('') : '<tr><td colspan="5" class="health-table-empty">No health checks recorded yet. Run a DNS recheck to establish the first snapshot.</td></tr>';
      const body='<div class="app-shell sender-domain-page" data-nav-path="/sender/health"><main class="main settings-main sender-main health-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / HEALTH CHECKS</p><h1>Health checks</h1><p class="page-description">A consolidated view of sender configuration, DNS authentication evidence and recent diagnostic activity.</p></div><div class="health-top-actions"><span class="health-updated">Latest check · '+e(formatDate(counts.last_checked_at))+'</span><form method="post" action="/sender/health/dns/recheck"><input type="hidden" name="_csrf" value="'+token+'"><button class="button-primary" type="submit" '+(domains.length?'':'disabled')+'>↻ Recheck DNS</button></form></div></header>'+flash+'<section class="domain-hero health-hero"><div><span class="sender-kicker">SENDER INFRASTRUCTURE / LIVE INVENTORY</span><h2>Know what is verified, what needs attention, and what remains untested.</h2><p>Health evidence is drawn from registered sender accounts, domain authentication records, associated IP endpoints and persisted check history. No email is sent during DNS checks.</p><div class="domain-hero-actions"><a class="button-primary" href="/sender/domains">Manage domains &amp; IPs →</a><a class="button-hero-secondary" href="#health-history">View check history</a></div></div><div class="domain-hero-art"><span class="domain-orbit orbit-one"></span><span class="domain-orbit orbit-two"></span><span class="domain-shield">✓</span><span class="orbit-label label-top">DNS</span><span class="orbit-label label-right">SPF</span><span class="orbit-label label-bottom">DMARC</span></div></section><section class="domain-overview-metrics health-metrics"><article><span>Sender accounts</span><strong>'+Number(counts.accounts_total||0).toLocaleString()+'</strong><small>'+Number(counts.accounts_enabled||0)+' enabled · '+Number(counts.accounts_paused||0)+' paused</small></article><article><span>Sending domains</span><strong>'+Number(counts.domains_total||0).toLocaleString()+'</strong><small>'+passed+' pass · '+failed+' fail · '+unknown+' unknown</small></article><article><span>IP endpoints</span><strong>'+Number(counts.ips_total||0).toLocaleString()+'</strong><small>Registered and DNS-discovered candidates</small></article><article><span>Recorded checks</span><strong>'+Number(counts.checks_total||0).toLocaleString()+'</strong><small>Latest: '+e(formatDate(counts.last_checked_at))+'</small></article></section><section class="domain-section"><div class="domain-section-head"><div><span class="sender-kicker">IDENTITY STATUS</span><h2>Sender accounts</h2><p>Account enablement is configuration state, not proof of SMTP connectivity or deliverability.</p></div><a class="button-secondary" href="/sender/accounts">Manage accounts →</a></div><div class="health-account-list">'+accountRows+'</div></section><section class="domain-section"><div class="domain-section-head"><div><span class="sender-kicker">AUTHENTICATION POSTURE</span><h2>Sending domain health</h2><p>Latest stored SPF, DKIM and DMARC DNS evidence for each registered domain. Domains with no completed check remain unknown.</p></div><span class="domain-count-pill">'+domains.length+' domains</span></div><div class="health-domain-grid">'+domainCards+'</div></section><section class="domain-section" id="health-history"><div class="domain-section-head"><div><span class="sender-kicker">AUDITABLE DIAGNOSTICS</span><h2>Recent health checks</h2><p>Latest 30 recorded check executions, with status, evidence summary and timestamps.</p></div><span class="domain-count-pill">'+data.history.length+' recent records</span></div><div class="health-history-panel"><div class="table-scroll"><table class="health-history-table"><thead><tr><th>Asset / check</th><th>Status</th><th>Result</th><th>Started</th><th>Finished</th></tr></thead><tbody>'+history+'</tbody></table></div></div></section><section class="domain-footnote health-limits"><strong>What this page does—and does not—verify</strong><p>DNS checks verify published SPF, configured DKIM selectors and DMARC records. Blacklist status is read from the same source-specific records shown in Blacklist Monitoring. Only IP assets with verified ownership are eligible for a blacklist result; DNS-discovered SMTP endpoint candidates and unverified IP registrations remain Unknown and are not queried. Live blacklist checks remain inactive until an approved source is configured. SMTP connectivity, confirmed outbound source-IP identity, reverse DNS, seed-inbox placement and scheduled monitoring are separate diagnostics.</p></section><footer>Sender Management · Health evidence and operational history</footer></main></div>';
      res.set('Cache-Control','no-store').type('html').send(layout('Health checks',body));
    } catch(error) { next(error); }
  });

  router.post('/dns/recheck', requireAuth, verifyCsrf, async(req,res)=>{
    try {
      const [rows]=await db.query('SELECT id FROM sender_domains ORDER BY domain LIMIT 50');
      const results=[];
      for (const row of rows) {
        try { results.push(await discoverDomain(db,Number(row.id),undefined,{trigger:'manual_health_page'})); }
        catch(error) { results.push({domainId:Number(row.id),status:'unknown',error:true}); }
      }
      const totals={pass:0,warning:0,fail:0,unknown:0};
      for (const result of results) totals[totals[result.status]!==undefined?result.status:'unknown']++;
      await audit(req,'sender.health_dns_recheck',{domainsChecked:results.length,...totals});
      res.redirect('/sender/health?rechecked='+results.length+'&pass='+totals.pass+'&warning='+totals.warning+'&fail='+totals.fail+'&unknown='+totals.unknown);
    } catch(error) {
      await audit(req,'sender.health_dns_recheck_failed',{message:String(error.message||'DNS recheck failed').slice(0,240)}).catch(()=>{});
      res.redirect('/sender/health?error='+encodeURIComponent('Unable to complete the DNS recheck. Review server logs and try again.'));
    }
  });
  return router;
}
module.exports={createSenderHealthRouter,parseJson,statusClass,statusLabel};
