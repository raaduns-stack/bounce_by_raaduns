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
    const [accountResult, domainResult, ipResult] = await Promise.all([
      db.query('SELECT id,name,sender_email,status FROM sender_accounts ORDER BY name,id'),
      db.query('SELECT d.id,d.domain,d.sender_account_id,d.verification_status,d.verified_at,d.dns_evidence,d.notes,d.created_at,a.name AS account_name FROM sender_domains d LEFT JOIN sender_accounts a ON a.id=d.sender_account_id ORDER BY d.domain'),
      db.query('SELECT i.id,i.ip_address,i.sender_account_id,i.domain_id,i.ip_type,i.verification_status,i.notes,a.name AS account_name,d.domain FROM sender_ip_addresses i LEFT JOIN sender_accounts a ON a.id=i.sender_account_id LEFT JOIN sender_domains d ON d.id=i.domain_id ORDER BY i.ip_address')
    ]);
    return { accounts: accountResult[0], domains: domainResult[0], ips: ipResult[0] };
  }

  function renderPage(req, data, notice = '', error = '', editDomain = null, editIp = null) {
    const token = csrfToken(req);
    const accountOptions = (selected) => '<option value="">Unassigned</option>' + data.accounts.map(a => '<option value="' + Number(a.id) + '"' + (Number(selected) === Number(a.id) ? ' selected' : '') + '>' + e(a.name) + ' · ' + e(a.sender_email) + '</option>').join('');
    const domainOptions = (selected) => '<option value="">No domain association</option>' + data.domains.map(d => '<option value="' + Number(d.id) + '"' + (Number(selected) === Number(d.id) ? ' selected' : '') + '>' + e(d.domain) + '</option>').join('');
    const note = notice ? '<div class="notice success" role="status">' + e(notice) + '</div>' : '';
    const problem = error ? '<div class="notice error" role="alert">' + e(error) + '</div>' : '';
    const d = editDomain || {};
    const ip = editIp || {};
    const domainForm = '<section class="settings-card sender-account-form"><div class="sender-form-heading"><div><span class="eyebrow">DOMAIN REGISTRY</span><h2>' + (editDomain ? 'Edit sending domain' : 'Register a sending domain') + '</h2><p>Record ownership and associate a domain with a sender identity. Run read-only SPF, DKIM and DMARC DNS checks from the domain registry below.</p></div><span class="sender-status">Verification: unknown</span></div><form method="post" action="/sender/domains/save"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(d.id || 0) + '"><div class="sender-form-grid"><label class="field">Sending domain<input name="domain" maxlength="253" required value="' + e(d.domain || '') + '" placeholder="example.com"></label><label class="field">Associated sender account<select name="sender_account_id">' + accountOptions(d.sender_account_id) + '</select></label><label class="field full">Ownership / operational notes<textarea name="notes" rows="2" maxlength="2000" placeholder="Optional notes">' + e(d.notes || '') + '</textarea></label></div><div class="sender-form-actions"><span class="sender-form-note">New domains start as Unknown — never assumed verified.</span><button class="button-primary" type="submit">' + (editDomain ? 'Save domain' : 'Add domain') + '</button></div></form></section>';
    const ipForm = '<section class="settings-card sender-account-form"><div class="sender-form-heading"><div><span class="eyebrow">SENDING IP REGISTRY</span><h2>' + (editIp ? 'Edit sending IP' : 'Register a sending IP') + '</h2><p>Associate an IPv4 or IPv6 asset with its sender and domain. Registration does not probe or verify the address.</p></div><span class="sender-status">Verification: unknown</span></div><form method="post" action="/sender/domains/ip/save"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(ip.id || 0) + '"><div class="sender-form-grid"><label class="field">IP address<input name="ip_address" maxlength="45" required value="' + e(ip.ip_address || '') + '" placeholder="203.0.113.10"></label><label class="field">IP classification<select name="ip_type"><option value="sending"' + (!ip.ip_type || ip.ip_type === 'sending' ? ' selected' : '') + '>Sending</option><option value="dedicated"' + (ip.ip_type === 'dedicated' ? ' selected' : '') + '>Dedicated</option><option value="shared"' + (ip.ip_type === 'shared' ? ' selected' : '') + '>Shared</option></select></label><label class="field">Associated sender account<select name="sender_account_id">' + accountOptions(ip.sender_account_id) + '</select></label><label class="field">Associated domain<select name="domain_id">' + domainOptions(ip.domain_id) + '</select></label><label class="field full">Operational notes<textarea name="notes" rows="2" maxlength="2000" placeholder="Optional notes">' + e(ip.notes || '') + '</textarea></label></div><div class="sender-form-actions"><span class="sender-form-note">New IP assets start as Unknown — no reachability check is performed.</span><button class="button-primary" type="submit">' + (editIp ? 'Save IP' : 'Add IP') + '</button></div></form></section>';

    const domainRows = data.domains.length ? data.domains.map(row => {
      let evidence = row.dns_evidence || null;
      if (typeof evidence === 'string') { try { evidence = JSON.parse(evidence); } catch { evidence = null; } }
      const checks = evidence && Array.isArray(evidence.checks) ? evidence.checks : [];
      const status = evidence && evidence.status ? evidence.status : (row.verification_status || 'unknown');
      const detail = checks.map(item => item.type + ': ' + item.status).join(' · ');
      const selector = evidence && evidence.selector ? evidence.selector : '';
      return '<tr><td><strong>' + e(row.domain) + '</strong><small>Added ' + e(row.created_at || '') + '</small></td><td>' + e(row.account_name || 'Unassigned') + '</td><td><span class="sender-credential-state">' + e(status) + '</span><small>' + e(detail || 'DNS check not run') + '</small></td><td>' + e(evidence && evidence.checkedAt ? new Date(evidence.checkedAt).toLocaleString() : (row.verified_at || 'Not checked')) + '</td><td class="sender-row-actions sender-dns-actions"><form method="post" action="/sender/domains/dns/check"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="domain_id" value="' + Number(row.id) + '"><label class="field">DKIM selector<input name="selector" maxlength="63" pattern="[A-Za-z0-9_-]{1,63}" required value="' + e(selector) + '" placeholder="default" title="Enter the DKIM selector supplied by your email provider"></label><button class="button-primary" type="submit">Check DNS</button></form><a class="button-secondary action-link" href="/sender/domains?editDomain=' + Number(row.id) + '">Edit</a><form method="post" action="/sender/domains/delete" onsubmit="return confirm(\'Delete this domain registration? Associated IP links will be cleared.\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-danger" type="submit">Delete</button></form></td></tr>';
    }).join('') : '<tr><td colspan="5" class="sender-empty-row">No sending domains registered yet.</td></tr>';
    const ipRows = data.ips.length ? data.ips.map(row => '<tr><td><strong>' + e(row.ip_address) + '</strong><small>' + e(row.ip_type) + '</small></td><td>' + e(row.account_name || 'Unassigned') + '</td><td>' + e(row.domain || 'Unassigned') + '</td><td><span class="sender-credential-state">' + e(row.verification_status || 'unknown') + '</span></td><td class="sender-row-actions"><a class="button-secondary action-link" href="/sender/domains?editIp=' + Number(row.id) + '">Edit</a><form method="post" action="/sender/domains/ip/delete" onsubmit="return confirm(\'Delete this IP registration?\')"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(row.id) + '"><button class="button-danger" type="submit">Delete</button></form></td></tr>').join('') : '<tr><td colspan="5" class="sender-empty-row">No sending IP addresses registered yet.</td></tr>';

    const body = '<div class="app-shell sender-domain-page" data-nav-path="/sender/domains"><main class="main settings-main sender-main sender-accounts-page"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT / INFRASTRUCTURE</p><h1>Domains &amp; IPs</h1><p class="page-description">A single registry for sending domains, IP assets and their sender associations.</p></div><div class="user-menu"><span>' + e(req.session.adminEmail || '') + '</span><a class="text-link" href="/sender">Overview</a></div></header>' + note + problem + '<section class="sender-intro"><div><span class="sender-kicker">SENDER INFRASTRUCTURE INVENTORY</span><h2>Keep every sending asset connected to its owner.</h2><p>Register domains and IP addresses, link them to sender accounts, and preserve notes for later reputation checks, and run read-only SPF, DKIM and DMARC DNS inspections. No DNS configuration changes run here.</p></div><span class="sender-status">Read-only DNS checks</span></section><section class="sender-metrics"><article class="metric"><span>Registered domains</span><strong>' + data.domains.length + '</strong><small>All verification states</small></article><article class="metric"><span>Registered IPs</span><strong>' + data.ips.length + '</strong><small>IPv4 and IPv6 assets</small></article><article class="metric"><span>Sender accounts</span><strong>' + data.accounts.length + '</strong><small>Available associations</small></article></section>' + domainForm + ipForm + '<section class="sender-accounts-list"><div class="settings-section-heading"><div><h2>Sending domains</h2><p>Run an on-demand SPF, DKIM and DMARC check. Enter the DKIM selector supplied by your email provider.</p></div><span class="sender-count">' + data.domains.length + ' domains</span></div><div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Domain</th><th>Sender account</th><th>DNS result</th><th>Last checked</th><th>DNS check / actions</th></tr></thead><tbody>' + domainRows + '</tbody></table></div></div></section><section class="sender-accounts-list"><div class="settings-section-heading"><div><h2>Sending IP addresses</h2><p>IP assets are independently associated with sender accounts and registered domains.</p></div><span class="sender-count">' + data.ips.length + ' IPs</span></div><div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>IP address</th><th>Sender account</th><th>Domain</th><th>Verification</th><th>Actions</th></tr></thead><tbody>' + ipRows + '</tbody></table></div></div></section><section class="sender-safety-note"><strong>DNS check boundary</strong><p>Checks query public DNS only and retain evidence. They do not change DNS, prove message alignment or inbox placement, test SMTP, perform blacklist/reverse-DNS checks, or send email. Missing records and lookup failures are never reported as passing.</p></section><footer>Sender Management · Raaduns operations</footer></main></div>';
    return layout('Domains & IPs', body);
  }

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const data = await loadPage(req);
      let editDomain = null, editIp = null;
      if (req.query.editDomain) {
        const id = Number(req.query.editDomain);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).send('Invalid domain.');
        const [rows] = await db.execute('SELECT id,domain,sender_account_id,notes FROM sender_domains WHERE id=? LIMIT 1', [id]);
        if (!rows.length) return res.status(404).send('Domain not found.');
        editDomain = rows[0];
      }
      if (req.query.editIp) {
        const id = Number(req.query.editIp);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).send('Invalid IP address.');
        const [rows] = await db.execute('SELECT id,ip_address,sender_account_id,domain_id,ip_type,notes FROM sender_ip_addresses WHERE id=? LIMIT 1', [id]);
        if (!rows.length) return res.status(404).send('IP address not found.');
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
      const domainId = Number(req.body.domain_id);
      const selector = String(req.body.selector || '').trim();
      if (!Number.isSafeInteger(domainId) || domainId < 1) throw new Error('Select a valid registered domain.');
      if (!/^[A-Za-z0-9_-]{1,63}$/.test(selector)) throw new Error('Enter the DKIM selector supplied by your email provider (1–63 letters, numbers, underscores or hyphens).');
      const [rows] = await db.execute('SELECT id,domain,sender_account_id FROM sender_domains WHERE id=? LIMIT 1', [domainId]);
      if (!rows.length) throw new Error('Registered domain not found.');
      const domain = rows[0];
      const result = await checkDnsAuthentication(domain.domain, selector, dnsResolver);
      const verification = result.status === 'pass' ? 'verified' : result.status === 'fail' ? 'invalid' : result.status;
      await db.execute("INSERT INTO sender_health_checks (sender_account_id,domain_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (?,?,'dns_authentication',?,?,?,NOW(),NOW())", [domain.sender_account_id, domain.id, result.status, result.summary, JSON.stringify(result)]);
      await db.execute('UPDATE sender_domains SET verification_status=?,verified_at=?,dns_evidence=? WHERE id=?', [verification, result.status === 'pass' ? new Date(result.checkedAt) : null, JSON.stringify(result), domain.id]);
      await audit(req, 'sender.dns_authentication_checked', { domainId: domain.id, domain: domain.domain, selector, status: result.status, checks: result.checks.map(item => ({ type: item.type, status: item.status })) });
      req.session.senderNotice = 'DNS authentication check completed for ' + domain.domain + ': ' + result.status.toUpperCase() + '.';
    } catch (error) { req.session.senderError = error.message || 'Unable to complete DNS authentication check.'; }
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
        const [result] = await db.execute('UPDATE sender_domains SET domain=?,sender_account_id=?,notes=? WHERE id=?', [value.domain,value.accountId,value.notes || null,id]);
        if (!result.affectedRows) {
          const [found] = await db.execute('SELECT id FROM sender_domains WHERE id=? LIMIT 1', [id]);
          if (!found.length) throw new Error('Domain not found.');
        }
      } else {
        await db.execute('INSERT INTO sender_domains (domain,sender_account_id,verification_status,notes) VALUES (?,?,\'unknown\',?)', [value.domain,value.accountId,value.notes || null]);
      }
      await audit(req, id ? 'sender.domain_updated' : 'sender.domain_created', { domain: value.domain, senderAccountId: value.accountId });
      req.session.senderNotice = id ? 'Sending domain updated.' : 'Sending domain registered with verification status Unknown.';
    } catch (error) { req.session.senderError = error.message || 'Unable to save domain.'; }
    res.redirect('/sender/domains');
  });

  router.post('/delete', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid domain.');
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
      const [result] = await db.execute('DELETE FROM sender_ip_addresses WHERE id=?', [id]);
      if (!result.affectedRows) throw new Error('IP address not found.');
      await audit(req, 'sender.ip_deleted', { ipAddressId: id });
      req.session.senderNotice = 'Sending IP registration deleted.';
    } catch (error) { req.session.senderError = error.message; }
    res.redirect('/sender/domains');
  });

  return router;
}

module.exports = { createSenderDomainsRouter, validateDomain, validateIp };
