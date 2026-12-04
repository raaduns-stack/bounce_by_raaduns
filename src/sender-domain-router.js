'use strict';

const express = require('express');
const net = require('node:net');
const { domainToASCII } = require('node:url');
const { checkDnsAuthentication } = require('./sender-dns');

function validateDomain(body) {
  const domain = domainToASCII(String(body.domain || '').trim().toLowerCase().replace(/\.$/, ''));
  const accountId = body.sender_account_id ? Number(body.sender_account_id) : null;
  if (!domain || domain.length > 253 || !domain.includes('.') || domain.split('.').some(label => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) throw new Error('Enter a valid fully-qualified sending domain.');
  if (body.sender_account_id && (!Number.isSafeInteger(accountId) || accountId < 1)) throw new Error('Select a valid sender account.');
  const notes = String(body.notes || '').trim();
  if (notes.length > 2000) throw new Error('Domain notes must be 2,000 characters or fewer.');
  return { domain, accountId, notes };
}

function validateIp(body) {
  const ip = String(body.ip_address || '').trim();
  if (!net.isIP(ip)) throw new Error('Enter a valid IPv4 or IPv6 address.');
  const accountId = body.sender_account_id ? Number(body.sender_account_id) : null;
  const domainId = body.domain_id ? Number(body.domain_id) : null;
  if (body.sender_account_id && (!Number.isSafeInteger(accountId) || accountId < 1)) throw new Error('Select a valid sender account.');
  if (body.domain_id && (!Number.isSafeInteger(domainId) || domainId < 1)) throw new Error('Select a valid sending domain.');
  const ipType = String(body.ip_type || 'sending');
  if (!['sending', 'dedicated', 'shared'].includes(ipType)) throw new Error('Select a valid IP classification.');
  const notes = String(body.notes || '').trim();
  if (notes.length > 2000) throw new Error('IP notes must be 2,000 characters or fewer.');
  return { ip, accountId, domainId, ipType, notes };
}

function createSenderDomainsRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout, dnsResolver }) {
  const router = express.Router();
  const e = escapeHtml;

  async function loadPage(req) {
    const [accountResult, domainResult, ipResult, selectorResult] = await Promise.all([
      db.query('SELECT id,name,sender_email,status FROM sender_accounts ORDER BY name,id'),
      db.query("SELECT d.id,d.domain,d.verification_status,d.verified_at,d.dns_evidence,d.notes,d.created_at,(SELECT MAX(h.finished_at) FROM sender_health_checks h WHERE h.domain_id=d.id AND h.check_type IN ('dns_discovery','dns_authentication')) AS last_dns_checked_at,COALESCE(a.account_names,'') AS account_names,COALESCE(a.account_count,0) AS account_count FROM sender_domains d LEFT JOIN (SELECT sda.domain_id,COUNT(DISTINCT sda.sender_account_id) AS account_count,GROUP_CONCAT(DISTINCT CONCAT(sa.name,' · ',sa.sender_email) ORDER BY sa.sender_email SEPARATOR '\\n') AS account_names FROM sender_domain_accounts sda JOIN sender_accounts sa ON sa.id=sda.sender_account_id GROUP BY sda.domain_id) a ON a.domain_id=d.id ORDER BY d.domain"),
      db.query('SELECT i.id,i.ip_address,i.sender_account_id,i.domain_id,i.ip_type,i.verification_status,i.notes,a.name AS account_name,d.domain FROM sender_ip_addresses i LEFT JOIN sender_accounts a ON a.id=i.sender_account_id LEFT JOIN sender_domains d ON d.id=i.domain_id ORDER BY i.ip_address'),
      db.query('SELECT s.id,s.domain_id,s.sender_account_id,s.provider_name,s.selector,s.status,s.last_checked_at,s.last_evidence,a.name AS account_name,a.sender_email FROM sender_domain_dkim_selectors s LEFT JOIN sender_accounts a ON a.id=s.sender_account_id ORDER BY s.provider_name,s.selector')
    ]);
    return { accounts: accountResult[0], domains: domainResult[0], ips: ipResult[0], selectors: selectorResult[0] };
  }

  function renderPage(req, data, notice = '', error = '', editDomain = null, editIp = null) {
    const token = csrfToken(req);
    const accountOptions = (selected) => '<option value="">Unassigned</option>' + data.accounts.map(a => '<option value="' + Number(a.id) + '"' + (Number(selected) === Number(a.id) ? ' selected' : '') + '>' + e(a.name) + ' · ' + e(a.sender_email) + '</option>').join('');
    const domainOptions = (selected) => '<option value="">No domain association</option>' + data.domains.map(d => '<option value="' + Number(d.id) + '"' + (Number(selected) === Number(d.id) ? ' selected' : '') + '>' + e(d.domain) + '</option>').join('');
    const note = notice ? '<div class="notice success" role="status">' + e(notice) + '</div>' : '';
    const problem = error ? '<div class="notice error" role="alert">' + e(error) + '</div>' : '';

    const domainRows = data.domains.length ? data.domains.map(row => {
      const selectors = data.selectors.filter(item => Number(item.domain_id) === Number(row.id));
      let evidence = row.dns_evidence || null;
      if (typeof evidence === 'string') { try { evidence = JSON.parse(evidence); } catch { evidence = null; } }
      const checks = evidence && Array.isArray(evidence.checks) ? evidence.checks : [];
      const statuses = checks.map(item => item.status);
      const overall = selectors.length ? (selectors.some(item => item.status === 'fail') ? 'Needs attention' : selectors.some(item => item.status === 'pass') ? 'Checks available' : 'Not checked') : 'DKIM not configured';
      const statusClass = selectors.some(item => item.status === 'fail') ? 'bad' : selectors.some(item => item.status === 'pass') ? 'good' : 'neutral';
      const accountList = row.account_names ? row.account_names.split('\n').filter(Boolean) : [];
      const accountMarkup = accountList.length ? accountList.map(name => '<span>' + e(name) + '</span>').join('') : '<span>Additional domain · no linked Sender Account</span>';
      const domainIps = data.ips.filter(ip => Number(ip.domain_id) === Number(row.id));
      const ipMarkup = domainIps.length ? '<div class="domain-ip-list">' + domainIps.map(ip => { const discovered = ip.ip_type === 'discovered'; const dnsResolved = discovered && String(ip.notes || '').toLowerCase().includes('dns'); const state = discovered ? '<span class="domain-ip-health ' + (dnsResolved ? 'good' : 'neutral') + '" title="DNS resolution succeeded; outbound sending identity is not confirmed">' + (dnsResolved ? '✓ DNS resolved' : '• Candidate') + '</span>' : '<span class="domain-ip-health neutral">• ' + e(ip.verification_status || 'Unverified') + '</span>'; return '<span class="domain-ip-item"><strong>' + e(ip.ip_address) + '</strong>' + state + '</span>'; }).join('') + '</div>' : '<div class="domain-ip-list domain-ip-empty">No IP endpoint discovered</div>';
      const selectorRows = selectors.length ? selectors.map(item => {
        let last = item.last_evidence || null; if (typeof last === 'string') { try { last = JSON.parse(last); } catch { last = null; } }
        const selectorChecks = last && Array.isArray(last.checks) ? last.checks : [];
        const dkim = selectorChecks.find(check => check.type === 'DKIM');
        const checked = item.last_checked_at ? new Date(item.last_checked_at).toLocaleString() : 'Never checked';
        return '<div class="domain-selector-row"><div class="domain-selector-meta"><strong>' + e(item.provider_name) + '</strong><span>' + e(item.selector) + '._domainkey.' + e(row.domain) + '</span><small>' + e(item.account_name ? item.account_name + ' · ' + item.sender_email : 'Domain-level selector') + '</small></div><span class="domain-status ' + (item.status === 'pass' ? 'good' : item.status === 'fail' ? 'bad' : 'neutral') + '">' + e(item.status) + '</span><small class="domain-selector-date">' + e(checked) + '</small><div class="domain-selector-actions"><form method="post" action="/sender/domains/dns/check"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="selector_id" value="' + Number(item.id) + '"><button class="button-secondary" type="submit">Check selector</button></form><form method="post" action="/sender/domains/dkim/delete" onsubmit="return confirm(\'Remove this DKIM selector? Historical check evidence will be retained.\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(item.id) + '"><button class="button-quiet-danger" type="submit">Remove</button></form></div><small class="domain-selector-evidence">' + e(dkim ? dkim.summary : 'No selector check has been run.') + '</small></div>';
      }).join('') : '<div class="domain-empty-selector">No DKIM selectors configured. Add the selector provided by each email provider to enable a DKIM check.</div>';
      const linked = Number(row.account_count || 0) > 0;
      const lastChecked = row.last_dns_checked_at || selectors.map(item => item.last_checked_at).filter(Boolean).sort().pop() || (evidence && (evidence.discoveredAt || evidence.checkedAt)) || null;
      const dmarc = checks.find(item => item.type === 'DMARC');
      const spf = checks.find(item => item.type === 'SPF');
      const authChip = (label, value) => '<div class="domain-auth-chip"><span>' + label + '</span><strong class="' + (value === 'pass' ? 'good' : value === 'fail' ? 'bad' : 'neutral') + '">' + e(value || 'Not checked') + '</strong></div>';
      const metadataForm = '<form class="domain-inline-edit" method="post" action="/sender/domains/notes"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><label class="field">Operational notes<textarea name="notes" rows="2" maxlength="2000">' + e(row.notes || '') + '</textarea></label><button class="button-secondary" type="submit">Save notes</button></form>';
      const editAction = linked ? '<button class="button-secondary" type="button" data-domain-edit="' + Number(row.id) + '">Edit</button>' : '<a class="button-secondary" href="/sender/domains?editDomain=' + Number(row.id) + '#domain-inventory">Edit</a>';
      const deleteAction = linked ? '<button class="button-quiet-danger" type="button" disabled title="Delete is disabled while Sender Accounts use this domain">Delete</button>' : '<form method="post" action="/sender/domains/delete" onsubmit="return confirm(\'Delete this additional domain and its selector configuration?\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-quiet-danger" type="submit">Delete domain</button></form>';
      return '<article class="domain-card"><div class="domain-card-head"><div class="domain-identity"><span class="domain-avatar">' + e(row.domain.slice(0,1).toUpperCase()) + '</span><div><h3>' + e(row.domain) + '</h3><p>' + Number(row.account_count || 0) + ' linked sender account' + (Number(row.account_count || 0) === 1 ? '' : 's') + '</p></div></div><span class="domain-status ' + statusClass + '">' + overall + '</span></div><div class="domain-account-list">' + accountMarkup + '</div>' + ipMarkup + '<div class="domain-auth-grid">' + authChip('SPF', spf ? spf.status : 'Not checked') + authChip('DKIM', selectors.length ? selectors.some(item => item.status === 'pass') ? 'pass' : selectors.some(item => item.status === 'fail') ? 'fail' : 'unknown' : 'Not configured') + authChip('DMARC', dmarc ? dmarc.status : 'Not checked') + '</div><div class="domain-card-foot"><span>Last checked: ' + e(lastChecked ? new Date(lastChecked).toLocaleString() : 'Never') + '</span><div class="domain-card-actions">' + editAction + deleteAction + '</div></div><details class="domain-details" id="domain-details-' + Number(row.id) + '"><summary>Authentication records <span>' + selectors.length + ' DKIM selector' + (selectors.length === 1 ? '' : 's') + '</span></summary><div class="domain-details-content"><div class="domain-auth-explain"><strong>SPF &amp; DMARC</strong><p>Checked at the domain and _dmarc subdomain. Results shown here are based on the latest DNS snapshot; run a fresh check from any configured selector.</p></div><div class="domain-selector-heading"><div><h4>DKIM selectors</h4><p>Different providers may publish different selectors for the same domain.</p></div></div>' + selectorRows + '<form class="domain-selector-form" method="post" action="/sender/domains/dkim/save"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="domain_id" value="' + Number(row.id) + '"><label class="field">Provider<input name="provider_name" maxlength="120" required placeholder="Google Workspace, SendGrid…"></label><label class="field">DKIM selector<input name="selector" maxlength="63" pattern="[A-Za-z0-9_-]{1,63}" required placeholder="google, s1, selector1"></label><label class="field">Sender account <select name="sender_account_id"><option value="">Domain-level / shared</option>' + data.accounts.filter(a => String(a.sender_email || '').toLowerCase().endsWith('@' + row.domain.toLowerCase())).map(a => '<option value="' + Number(a.id) + '">' + e(a.sender_email) + '</option>').join('') + '</select></label><button class="button-primary" type="submit">Add selector</button></form><div class="domain-management-row">' + metadataForm + '</div></div></details></article>';
    }).join('') : '<div class="domain-empty-state"><span class="domain-empty-icon">◎</span><h3>No sending domains discovered yet</h3><p>Add a Sender Account and its domain will appear here automatically.</p></div>';
    const ipRows = data.ips.length ? data.ips.map(row => {
      const discovered = row.ip_type === 'discovered';
      const actions = discovered ? '<small>Auto-refreshed from SMTP host · read-only candidate</small>' : '<a class="button-secondary action-link" href="/sender/domains?editIp=' + Number(row.id) + '">Edit</a><form method="post" action="/sender/domains/ip/delete" onsubmit="return confirm(\'Delete this IP registration?\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-quiet-danger" type="submit">Delete</button></form>';
      return '<tr><td><strong>' + e(row.ip_address) + '</strong><small>' + (discovered ? 'DNS-discovered SMTP endpoint candidate · not confirmed outbound IP' : e(row.ip_type)) + '</small></td><td>' + e(row.account_name || 'Unassigned') + '</td><td>' + e(row.domain || 'Unassigned') + '</td><td><span class="domain-status neutral">' + e(row.verification_status || 'unknown') + '</span></td><td class="domain-ip-actions">' + actions + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="sender-empty-row">No IP assets registered or discovered yet.</td></tr>';

    const domainForm = '<section class="domain-add-panel"><div class="domain-add-panel-head"><div><strong>' + (editDomain ? 'Edit additional domain' : 'Add a domain manually') + '</strong><small>Only for domains not represented by a Sender Account</small></div><span>DOMAIN</span></div><form method="post" action="/sender/domains/save"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(editDomain && editDomain.id || 0) + '"><div class="domain-form-grid"><label class="field">Sending domain<input name="domain" maxlength="253" required value="' + e(editDomain && editDomain.domain || '') + '" placeholder="example.com"></label><label class="field">Operational notes<textarea name="notes" rows="2" maxlength="2000">' + e(editDomain && editDomain.notes || '') + '</textarea></label></div><div class="domain-form-actions"><span>Domains linked to Sender Accounts are managed automatically.</span><button class="button-primary" type="submit">Save domain</button></div></form></section>';
    const ipForm = '<section class="domain-add-panel"><div class="domain-add-panel-head"><div><strong>' + (editIp ? 'Edit sending IP' : 'Register a sending IP') + '</strong><small>Only when you have confirmed the actual outbound IP</small></div><span>IP ASSET</span></div><form method="post" action="/sender/domains/ip/save"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(editIp && editIp.id || 0) + '"><div class="domain-form-grid"><label class="field">IP address<input name="ip_address" maxlength="45" required value="' + e(editIp && editIp.ip_address || '') + '" placeholder="203.0.113.10"></label><label class="field">Classification<select name="ip_type"><option value="sending"' + (!editIp || editIp.ip_type === 'sending' ? ' selected' : '') + '>Sending</option><option value="dedicated"' + (editIp && editIp.ip_type === 'dedicated' ? ' selected' : '') + '>Dedicated</option><option value="shared"' + (editIp && editIp.ip_type === 'shared' ? ' selected' : '') + '>Shared</option></select></label><label class="field">Sender account<select name="sender_account_id">' + accountOptions(editIp && editIp.sender_account_id) + '</select></label><label class="field">Domain<select name="domain_id">' + domainOptions(editIp && editIp.domain_id) + '</select></label><label class="field">Operational notes<textarea name="notes" rows="2" maxlength="2000">' + e(editIp && editIp.notes || '') + '</textarea></label></div><div class="domain-form-actions"><span>Registration does not test reachability or confirm delivery routing.</span><button class="button-primary" type="submit">Save IP asset</button></div></form></section>';
    const body = '<div class="app-shell sender-domain-page" data-nav-path="/sender/domains"><main class="main settings-main sender-main sender-accounts-page"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / INFRASTRUCTURE</p><h1>Domains &amp; IPs</h1><p class="page-description">Authentication posture and sending infrastructure, organised around the domains your Sender Accounts use.</p></div><div class="user-menu"><span>' + e(req.session.adminEmail || '') + '</span><a class="text-link" href="/sender">Overview</a></div></header>' + note + problem + '<section class="domain-hero"><div><span class="sender-kicker">SENDING DOMAIN HEALTH</span><h2>Your sending identity, at a glance.</h2><p>Domains are discovered automatically from Sender Accounts. Configure each provider’s DKIM selector, then inspect SPF, DKIM and DMARC publication from one place.</p><div class="domain-hero-actions"><a href="#domain-inventory" class="button-primary">View domain health <span>↓</span></a></div></div><div class="domain-hero-art"><div class="domain-orbit orbit-one"></div><div class="domain-orbit orbit-two"></div><div class="domain-shield">✓</div><span class="orbit-label label-top">SPF</span><span class="orbit-label label-right">DKIM</span><span class="orbit-label label-bottom">DMARC</span></div></section><section class="domain-overview-metrics"><article><span>Sending domains</span><strong>' + data.domains.length + '</strong><small>Unique domains from Sender Accounts</small></article><article><span>Sender identities</span><strong>' + data.accounts.length + '</strong><small>Across all discovered domains</small></article><article><span>DKIM selectors</span><strong>' + data.selectors.length + '</strong><small>Provider-specific configurations</small></article><article><span>Domains with IP records</span><strong>' + data.domains.filter(d => data.ips.some(ip => Number(ip.domain_id) === Number(d.id))).length + '</strong><small>Associated SMTP endpoints</small></article></section><section class="domain-section" id="domain-inventory"><div class="domain-section-head"><div><span class="sender-kicker">AUTHENTICATION INVENTORY</span><h2>Sending domains</h2><p>Each domain is grouped once. Expand a domain to manage provider selectors, inspect DNS evidence and update its operational notes.</p></div><div class="domain-header-actions"><span class="domain-count-pill">' + data.domains.length + ' domains</span><button type="button" class="button-secondary" data-toggle-panel="manual-domain-panel">＋ Add domain</button><button type="button" class="button-primary" data-toggle-panel="manual-ip-panel">＋ Add IP</button></div></div><div id="manual-domain-panel" ' + (editDomain ? '' : 'hidden') + '>' + domainForm + '</div><div id="manual-ip-panel" ' + (editIp ? '' : 'hidden') + '>' + ipForm + '</div><div class="domain-card-list">' + domainRows + '</div></section><section class="domain-footnote"><strong>What these checks establish</strong><p>SPF, DKIM and DMARC checks inspect publicly published DNS records. A passing DNS record does not by itself prove message alignment, actual message signing, outbound IP identity or inbox placement. Checks are read-only; no DNS is changed and no email is sent.</p></section><footer>Sender Management · Raaduns operations</footer><script src="/sender/domains/ui.js" defer></script></main></div>';
    return layout('Domains & IPs', body);
  }

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const data = await loadPage(req);
      let editDomain = null, editIp = null;
      if (req.query.editDomain) {
        const id = Number(req.query.editDomain);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).send('Invalid domain.');
        const [rows] = await db.execute('SELECT id,domain,notes FROM sender_domains WHERE id=? LIMIT 1', [id]);
        if (!rows.length) return res.status(404).send('Domain not found.');
        const [linked] = await db.execute('SELECT COUNT(*) AS account_count FROM sender_domain_accounts WHERE domain_id=?', [id]);
        if (Number(linked[0] && linked[0].account_count || 0) > 0) return res.status(409).send('This domain is managed automatically by Sender Accounts.');
        editDomain = rows[0];
      }
      if (req.query.editIp) {
        const id = Number(req.query.editIp);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).send('Invalid IP address.');
        const [rows] = await db.execute('SELECT id,ip_address,sender_account_id,domain_id,ip_type,notes FROM sender_ip_addresses WHERE id=? LIMIT 1', [id]);
        if (!rows.length) return res.status(404).send('IP address not found.');
        if (rows[0].ip_type === 'discovered') return res.status(409).send('This IP is an automatically refreshed SMTP endpoint candidate. Update the SMTP host instead.');
        editIp = rows[0];
      }
      const message = req.session.senderNotice || '';
      const error = req.session.senderError || '';
      delete req.session.senderNotice; delete req.session.senderError;
      res.set('Cache-Control', 'no-store').type('html').send(renderPage(req, data, message, error, editDomain, editIp));
    } catch (error) { next(error); }
  });

  router.post('/dns/check', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const selectorId = Number(req.body.selector_id);
      if (!Number.isSafeInteger(selectorId) || selectorId < 1) throw new Error('Select a configured DKIM selector.');
      const [rows] = await db.execute('SELECT s.id,s.domain_id,s.selector,d.domain FROM sender_domain_dkim_selectors s JOIN sender_domains d ON d.id=s.domain_id WHERE s.id=? LIMIT 1', [selectorId]);
      if (!rows.length) throw new Error('DKIM selector not found.');
      const selector = rows[0];
      const result = await checkDnsAuthentication(selector.domain, selector.selector, dnsResolver);
      const verification = result.status;
      await db.execute("INSERT INTO sender_health_checks (sender_account_id,domain_id,selector_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (NULL,?,?,'dns_authentication',?,?,?,NOW(),NOW())", [selector.domain_id, selector.id, result.status, result.summary, JSON.stringify(result)]);
      await db.execute('UPDATE sender_domain_dkim_selectors SET status=?,last_checked_at=NOW(),last_evidence=? WHERE id=?', [verification, JSON.stringify(result), selector.id]);
      await db.execute('UPDATE sender_domains SET dns_evidence=? WHERE id=?', [JSON.stringify(result), selector.domain_id]);
      await audit(req, 'sender.dns_authentication_checked', { domainId: selector.domain_id, domain: selector.domain, selectorId: selector.id, selector: selector.selector, status: result.status, checks: result.checks.map(item => ({ type: item.type, status: item.status })) });
      req.session.senderNotice = 'DNS authentication check completed for ' + selector.domain + ' (' + selector.selector + '): ' + result.status.toUpperCase() + '.';
    } catch (error) { req.session.senderError = error.message || 'Unable to complete DNS authentication check.'; }
    res.redirect('/sender/domains');
  });

  router.post('/dkim/save', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const domainId = Number(req.body.domain_id);
      const accountId = req.body.sender_account_id ? Number(req.body.sender_account_id) : null;
      if (req.body.sender_account_id && (!Number.isSafeInteger(accountId) || accountId < 1)) throw new Error('Select a valid Sender Account.');
      const provider = String(req.body.provider_name || '').trim();
      const selector = String(req.body.selector || '').trim();
      if (!Number.isSafeInteger(domainId) || domainId < 1) throw new Error('Select a valid domain.');
      if (!provider || provider.length > 120) throw new Error('Enter the provider name (up to 120 characters).');
      if (!/^[A-Za-z0-9_-]{1,63}$/.test(selector)) throw new Error('Enter a valid DKIM selector supplied by the provider.');
      const [domain] = await db.execute('SELECT id FROM sender_domains WHERE id=? LIMIT 1', [domainId]);
      if (!domain.length) throw new Error('Sending domain not found.');
      if (accountId) { const [account] = await db.execute('SELECT id FROM sender_domain_accounts WHERE domain_id=? AND sender_account_id=? LIMIT 1', [domainId, accountId]); if (!account.length) throw new Error('Select a Sender Account associated with this domain.'); }
      const [duplicate] = await db.execute('SELECT id FROM sender_domain_dkim_selectors WHERE domain_id=? AND selector=? LIMIT 1', [domainId, selector]);
      if (duplicate.length) throw new Error('This DKIM selector is already registered for the domain.');
      const [insert] = await db.execute('INSERT INTO sender_domain_dkim_selectors (domain_id,sender_account_id,provider_name,selector,status) VALUES (?,?,?,? ,\'unknown\')', [domainId, accountId, provider, selector]);
      await audit(req, 'sender.dkim_selector_created', { domainId, selectorId: insert.insertId, provider, selector, senderAccountId: accountId });
      req.session.senderNotice = 'DKIM selector added. Run Check selector to inspect its DNS record.';
    } catch (error) { req.session.senderError = error.message || 'Unable to add DKIM selector.'; }
    res.redirect('/sender/domains');
  });

  router.post('/dkim/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid DKIM selector.');
      const [rows] = await db.execute('SELECT id,domain_id,selector FROM sender_domain_dkim_selectors WHERE id=? LIMIT 1', [id]);
      if (!rows.length) throw new Error('DKIM selector not found.');
      await db.execute('DELETE FROM sender_domain_dkim_selectors WHERE id=?', [id]);
      await audit(req, 'sender.dkim_selector_deleted', { selectorId: id, domainId: rows[0].domain_id, selector: rows[0].selector });
      req.session.senderNotice = 'DKIM selector removed. Historical DNS check records are retained without the selector link.';
    } catch (error) { req.session.senderError = error.message || 'Unable to remove DKIM selector.'; }
    res.redirect('/sender/domains');
  });

  router.post('/notes', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id); const notes = String(req.body.notes || '').trim();
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid domain.');
      if (notes.length > 2000) throw new Error('Domain notes must be 2,000 characters or fewer.');
      const [result] = await db.execute('UPDATE sender_domains SET notes=? WHERE id=?', [notes || null, id]);
      if (!result.affectedRows) { const [found] = await db.execute('SELECT id FROM sender_domains WHERE id=? LIMIT 1', [id]); if (!found.length) throw new Error('Domain not found.'); }
      await audit(req, 'sender.domain_notes_updated', { domainId: id });
      req.session.senderNotice = 'Domain operational notes saved.';
    } catch (error) { req.session.senderError = error.message || 'Unable to update domain notes.'; }
    res.redirect('/sender/domains');
  });

  router.post('/save', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id || 0);
      if (id && (!Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid domain.');
      const value = validateDomain(req.body);
      if (value.accountId) {
        const [account] = await db.execute('SELECT id FROM sender_accounts WHERE id=? LIMIT 1', [value.accountId]);
        if (!account.length) throw new Error('Selected sender account does not exist.');
      }
      const [duplicate] = await db.execute('SELECT id FROM sender_domains WHERE domain=? AND id<>? LIMIT 1', [value.domain, id]);
      if (duplicate.length) throw new Error('This sending domain is already registered.');
      if (id) {
        const [linked] = await db.execute('SELECT COUNT(*) AS account_count FROM sender_domain_accounts WHERE domain_id=?', [id]);
        if (Number(linked[0] && linked[0].account_count || 0) > 0) throw new Error('This domain is managed automatically by Sender Accounts and cannot be renamed here.');
        const [result] = await db.execute('UPDATE sender_domains SET domain=?,notes=? WHERE id=?', [value.domain,value.notes || null,id]);
        if (!result.affectedRows) {
          const [found] = await db.execute('SELECT id FROM sender_domains WHERE id=? LIMIT 1', [id]);
          if (!found.length) throw new Error('Domain not found.');
        }
      } else {
        await db.execute('INSERT INTO sender_domains (domain,verification_status,notes) VALUES (?,\'unknown\',?)', [value.domain,value.notes || null]);
      }
      await audit(req, id ? 'sender.domain_updated' : 'sender.domain_created', { domain: value.domain, source: 'manual_exception' });
      req.session.senderNotice = id ? 'Additional sending domain updated.' : 'Additional domain registered with verification status Unknown.';
    } catch (error) { req.session.senderError = error.message || 'Unable to save domain.'; }
    res.redirect('/sender/domains');
  });

  router.post('/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid domain.');
      const [linked] = await db.execute('SELECT COUNT(*) AS account_count FROM sender_domain_accounts WHERE domain_id=?', [id]);
      if (Number(linked[0] && linked[0].account_count || 0) > 0) throw new Error('This domain is managed by Sender Accounts. Remove or change the associated sender identities first.');
      const [result] = await db.execute('DELETE FROM sender_domains WHERE id=?', [id]);
      if (!result.affectedRows) throw new Error('Domain not found.');
      await audit(req, 'sender.domain_deleted', { domainId: id });
      req.session.senderNotice = 'Sending domain deleted. Associated IP domain links were cleared.';
    } catch (error) { req.session.senderError = error.message; }
    res.redirect('/sender/domains');
  });

  router.post('/ip/save', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id || 0);
      if (id && (!Number.isSafeInteger(id) || id < 1)) throw new Error('Invalid IP address.');
      const value = validateIp(req.body);
      if (value.accountId) {
        const [account] = await db.execute('SELECT id FROM sender_accounts WHERE id=? LIMIT 1', [value.accountId]);
        if (!account.length) throw new Error('Selected sender account does not exist.');
      }
      if (value.domainId) {
        const [domain] = await db.execute('SELECT id FROM sender_domains WHERE id=? LIMIT 1', [value.domainId]);
        if (!domain.length) throw new Error('Selected sending domain does not exist.');
      }
      const [duplicate] = await db.execute('SELECT id FROM sender_ip_addresses WHERE ip_address=? AND COALESCE(sender_account_id,0)=COALESCE(?,0) AND COALESCE(domain_id,0)=COALESCE(?,0) AND id<>? LIMIT 1', [value.ip,value.accountId,value.domainId,id]);
      if (duplicate.length) throw new Error('This IP is already registered with the same sender/domain association.');
      if (id) {
        const [result] = await db.execute('UPDATE sender_ip_addresses SET ip_address=?,sender_account_id=?,domain_id=?,ip_type=?,notes=? WHERE id=?', [value.ip,value.accountId,value.domainId,value.ipType,value.notes || null,id]);
        if (!result.affectedRows) {
          const [found] = await db.execute('SELECT id FROM sender_ip_addresses WHERE id=? LIMIT 1', [id]);
          if (!found.length) throw new Error('IP address not found.');
        }
      } else {
        await db.execute('INSERT INTO sender_ip_addresses (ip_address,sender_account_id,domain_id,ip_type,verification_status,notes) VALUES (?,?,?,?,\'unknown\',?)', [value.ip,value.accountId,value.domainId,value.ipType,value.notes || null]);
      }
      await audit(req, id ? 'sender.ip_updated' : 'sender.ip_created', { ipAddress: value.ip, senderAccountId: value.accountId, domainId: value.domainId, ipType: value.ipType });
      req.session.senderNotice = id ? 'Sending IP registration updated.' : 'Sending IP registered with verification status Unknown.';
    } catch (error) { req.session.senderError = error.message || 'Unable to save IP address.'; }
    res.redirect('/sender/domains');
  });

  router.post('/ip/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid IP address.');
      const [found] = await db.execute('SELECT ip_type,ip_address FROM sender_ip_addresses WHERE id=? LIMIT 1', [id]);
      if (!found.length) throw new Error('IP address not found.');
      if (found[0].ip_type === 'discovered') throw new Error('This IP is an automatically refreshed SMTP endpoint candidate. Update the SMTP host instead.');
      const [result] = await db.execute('DELETE FROM sender_ip_addresses WHERE id=?', [id]);
      if (!result.affectedRows) throw new Error('IP address not found.');
      await audit(req, 'sender.ip_deleted', { ipAddressId: id });
      req.session.senderNotice = 'Sending IP registration deleted.';
    } catch (error) { req.session.senderError = error.message; }
    res.redirect('/sender/domains');
  });

  router.get('/ui.js', (req, res) => res.type('application/javascript').send('document.addEventListener(\'click\',function(event){const toggle=event.target.closest(\'[data-toggle-panel]\');if(toggle){const panel=document.getElementById(toggle.dataset.togglePanel);if(panel){panel.hidden=!panel.hidden;toggle.setAttribute(\'aria-expanded\',String(!panel.hidden));if(!panel.hidden)panel.scrollIntoView({behavior:\'smooth\',block:\'nearest\'});}}const edit=event.target.closest(\'[data-domain-edit]\');if(edit){const details=edit.closest(\'.domain-card\').querySelector(\'.domain-details\');if(details){details.open=true;details.querySelector(\'.domain-inline-edit\').scrollIntoView({behavior:\'smooth\',block:\'center\'});}}});'));
  return router;
}

module.exports = { createSenderDomainsRouter, validateDomain, validateIp };
