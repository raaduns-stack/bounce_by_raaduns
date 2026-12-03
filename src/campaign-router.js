'use strict';

const express = require('express');
const crypto = require('crypto');
const { MAX_BYTES, MAX_ROWS, parseCsv, normalizeMapping, mapRecords, safeFileName } = require('./campaign-csv');
const { createCampaignDbSourceRouter } = require('./campaign-db-sources');

const CAMPAIGN_STATES = new Set(['draft', 'configured', 'paused', 'archived']);

function validateCampaignInput(body) {
  const name = String(body.name || '').trim();
  const description = String(body.description || '').trim();
  if (!name || name.length > 160) throw new Error('Campaign name is required and must be 160 characters or fewer.');
  if (description.length > 4000) throw new Error('Description must be 4,000 characters or fewer.');
  return { name, description: description || null };
}

function createCampaignRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml: e, layout }) {
  const router = express.Router();
  router.use(requireAuth);

  function page(req, title, content) {
    const navPath = req.baseUrl + (req.path === '/' ? '' : req.path);
    const body = '<div class="app-shell" data-nav-path="' + e(navPath) + '"><main class="main settings-main campaign-main">' +
      '<header class="topbar settings-topbar"><div><p class="eyebrow">CAMPAIGN MANAGEMENT / ' + e(title.toUpperCase()) +
      '</p><h1>' + e(title) + '</h1><p class="page-description">Configure audiences and orchestrate controlled, non-sending campaign workflows.</p></div>' +
      '<div class="user-menu"><span class="user-avatar">C</span><span>' + e(req.session.adminEmail || '') +
      '</span><a class="text-link" href="/sender">Sender</a></div></header>' + content +
      '<footer>Campaign Management · Non-sending foundation</footer></main></div>';
    return layout(title, body);
  }

  function flash(req) {
    const notice = req.session.campaignNotice || '';
    const error = req.session.campaignError || '';
    delete req.session.campaignNotice;
    delete req.session.campaignError;
    return (notice ? '<div class="campaign-alert success" role="status">' + e(notice) + '</div>' : '') +
      (error ? '<div class="campaign-alert error" role="alert">' + e(error) + '</div>' : '');
  }

  function statusPill(status) {
    const value = CAMPAIGN_STATES.has(status) ? status : 'draft';
    return '<span class="campaign-state ' + value + '">' + e(value.replace(/_/g, ' ')) + '</span>';
  }

  router.get('/', async (req, res, next) => {
    try {
      const [[counts]] = await db.query(
        "SELECT (SELECT COUNT(*) FROM campaign_campaigns) AS campaigns_total, " +
        "(SELECT COUNT(*) FROM campaign_campaigns WHERE status='draft') AS campaigns_draft, " +
        "(SELECT COUNT(*) FROM campaign_runs) AS runs_total, " +
        "(SELECT COUNT(*) FROM campaign_recipients) AS recipients_total, " +
        "(SELECT COUNT(*) FROM campaign_sources) AS sources_total"
      );
      const [recent] = await db.execute(
        'SELECT id,name,status,updated_at FROM campaign_campaigns ORDER BY updated_at DESC,id DESC LIMIT 8'
      );
      const cards = [
        ['Campaigns', counts.campaigns_total, 'Configured campaign records'],
        ['Drafts', counts.campaigns_draft, 'Awaiting source and stage configuration'],
        ['Runs', counts.runs_total, 'Committed campaign runs'],
        ['Recipients', counts.recipients_total, 'Recipient ledger records']
      ].map(([label, value, hint]) => '<article class="metric"><span>' + label + '</span><strong>' +
        Number(value || 0).toLocaleString() + '</strong><small>' + hint + '</small></article>').join('');
      const rows = recent.length ? recent.map(row => '<tr><td><a href="/campaigns/' + Number(row.id) + '"><strong>' +
        e(row.name) + '</strong></a><small>Campaign #' + Number(row.id) + '</small></td><td>' + statusPill(row.status) +
        '</td><td>' + e(row.updated_at) + '</td><td><a class="campaign-row-link" href="/campaigns/' +
        Number(row.id) + '">Open</a></td></tr>').join('') :
        '<tr><td colspan="4" class="campaign-empty">No campaigns created yet. Create a draft to begin configuration.</td></tr>';
      const content = flash(req) +
        '<section class="sender-intro campaign-intro"><div><span class="sender-kicker">CAMPAIGN OPERATIONS</span>' +
        '<h2>One campaign engine. Three ways to configure and orchestrate.</h2>' +
        '<p>Prepare audiences with Standard Configuration or Query Mode, then associate approved n8n workflows. Sending remains disabled.</p></div>' +
        '<a class="button-primary action-link" href="/campaigns/new">Create campaign</a></section>' +
        '<section class="sender-metrics campaign-metrics">' + cards + '</section>' +
        '<section class="campaign-modules"><a href="/campaigns/standard"><span>01</span><div><strong>Standard Configuration</strong><small>CSV, registered database and system subscriber sources</small></div><b>Open →</b></a>' +
        '<a href="/campaigns/query"><span>02</span><div><strong>Query Mode</strong><small>SQL audience selection and controlled stage actions</small></div><b>Open →</b></a>' +
        '<a href="/campaigns/n8n"><span>03</span><div><strong>Advanced n8n Integration</strong><small>Workflow discovery, control, monitoring and retry rules</small></div><b>Open →</b></a></section>' +
        '<section class="sender-accounts-list campaign-list"><div class="records-table-heading"><div><h2>Recent campaigns</h2><p>Draft configuration and run history remain separate.</p></div><a class="button-secondary action-link" href="/campaigns/manage">View all</a></div>' +
        '<div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Campaign</th><th>Status</th><th>Last updated</th><th></th></tr></thead><tbody>' +
        rows + '</tbody></table></div></div></section>' +
        '<div class="campaign-safety-note"><strong>Non-sending mode</strong><p>Campaign setup and workflow orchestration are being implemented. No SMTP, bulk email or test-send action is available or authorised.</p></div>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Overview', content));
    } catch (error) { next(error); }
  });

  router.get('/manage', async (req, res, next) => {
    try {
      const [rows] = await db.execute('SELECT id,name,status,updated_at,created_at FROM campaign_campaigns ORDER BY updated_at DESC,id DESC LIMIT 200');
      const body = rows.length ? rows.map(row => '<tr><td><a href="/campaigns/' + Number(row.id) + '"><strong>' +
        e(row.name) + '</strong></a><small>Campaign #' + Number(row.id) + '</small></td><td>' + statusPill(row.status) +
        '</td><td>' + e(row.created_at) + '</td><td>' + e(row.updated_at) + '</td><td><a class="campaign-row-link" href="/campaigns/' +
        Number(row.id) + '">Manage</a></td></tr>').join('') :
        '<tr><td colspan="5" class="campaign-empty">No campaigns found.</td></tr>';
      const content = flash(req) + '<section class="sender-accounts-list campaign-list"><div class="records-table-heading"><div><h2>Campaigns</h2><p>' +
        rows.length + ' recent records · newest activity first</p></div><a class="button-primary action-link" href="/campaigns/new">Create campaign</a></div>' +
        '<div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Campaign</th><th>Status</th><th>Created</th><th>Updated</th><th></th></tr></thead><tbody>' +
        body + '</tbody></table></div></div></section>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Campaigns', content));
    } catch (error) { next(error); }
  });

  router.get('/new', (req, res) => {
    const content = flash(req) + '<form class="sender-account-form campaign-form" method="post" action="/campaigns/create">' +
      '<input type="hidden" name="_csrf" value="' + e(csrfToken(req)) + '">' +
      '<div class="sender-form-heading"><div><p class="eyebrow">NEW CAMPAIGN / DRAFT</p><h2>Create campaign</h2><p>This creates a draft configuration only. It does not import recipients, activate workflows or send messages.</p></div></div>' +
      '<div class="sender-form-grid"><label class="field sender-secret-field">Campaign name<input name="name" maxlength="160" required placeholder="e.g. Customer re-engagement"></label>' +
      '<label class="field sender-secret-field">Description<textarea name="description" maxlength="4000" rows="4" placeholder="Purpose, audience context and internal notes"></textarea></label></div>' +
      '<div class="sender-form-actions"><span class="campaign-form-note">New campaigns are created in Draft status.</span><button class="button-primary" type="submit">Save draft</button></div></form>';
    res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Create campaign', content));
  });

  router.post('/create', verifyCsrf, async (req, res) => {
    try {
      const input = validateCampaignInput(req.body);
      const [result] = await db.execute(
        'INSERT INTO campaign_campaigns (name,description,status,created_by,updated_by) VALUES (?,?,\'draft\',?,?)',
        [input.name, input.description, req.session.adminId || null, req.session.adminId || null]
      );
      await audit(req, 'campaign.created', { campaignId: result.insertId, name: input.name, status: 'draft' });
      req.session.campaignNotice = 'Campaign draft created.';
      res.redirect('/campaigns/' + result.insertId);
    } catch (error) {
      req.session.campaignError = error.message || 'Unable to create campaign.';
      res.redirect('/campaigns/new');
    }
  });

  function verifyCsvCsrf(req, res, next) {
    const supplied = req.get('x-csrf-token') || '';
    const expected = req.session.csrfToken || '';
    const a = Buffer.from(supplied), b = Buffer.from(expected);
    if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'Your session expired. Refresh the page and try again.' });
    }
    next();
  }

  function readCsvRequest(req) {
    if (typeof req.body !== 'string') throw new Error('Upload a CSV file to continue.');
    const campaignId = Number(req.get('x-campaign-id'));
    if (!Number.isSafeInteger(campaignId) || campaignId < 1) throw new Error('Select a campaign draft.');
    const parsed = parseCsv(req.body);
    const mapping = normalizeMapping(parsed.headers, {
      email: req.get('x-email-column') || '',
      name: req.get('x-name-column') || '',
      phone: req.get('x-phone-column') || ''
    });
    return { campaignId, parsed, mapping, fileName: safeFileName(req.get('x-file-name')) };
  }

  router.post('/standard/preview', express.text({ type: 'text/csv', limit: MAX_BYTES }), verifyCsvCsrf, async (req, res) => {
    try {
      if (typeof req.body !== 'string') throw new Error('Upload a CSV file to continue.');
      const parsed = parseCsv(req.body);
      const guessed = parsed.headers.find(header => /^(email|email address|e-mail|recipient email)$/i.test(header)) || '';
      const mapped = guessed ? mapRecords(parsed, { email: guessed, name: '', phone: '' }) : [];
      const counts = mapped.reduce((out, item) => { out[item.eligibility] = (out[item.eligibility] || 0) + 1; return out; }, {});
      res.set('Cache-Control', 'no-store').json({
        headers: parsed.headers, rows: parsed.records.length, bytes: parsed.byteLength,
        suggestedMapping: { email: guessed, name: parsed.headers.find(h => /^(name|full name|contact name)$/i.test(h)) || '', phone: parsed.headers.find(h => /^(phone|mobile|telephone)$/i.test(h)) || '' },
        sample: parsed.records.slice(0, 8).map(row => Object.fromEntries(parsed.headers.map((header, index) => [header, row.values[index]]))),
        preliminaryCounts: counts
      });
    } catch (error) { res.status(400).json({ error: error.message || 'CSV preview failed.' }); }
  });

  router.post('/standard/import', express.text({ type: 'text/csv', limit: MAX_BYTES }), verifyCsvCsrf, async (req, res) => {
    let connection;
    let committed = false;
    try {
      const { campaignId, parsed, mapping, fileName } = readCsvRequest(req);
      const records = mapRecords(parsed, mapping);
      connection = await db.getConnection();
      await connection.beginTransaction();
      const [campaignRows] = await connection.execute('SELECT id,name,status FROM campaign_campaigns WHERE id=? FOR UPDATE', [campaignId]);
      if (!campaignRows.length) throw new Error('Campaign not found.');
      if (!['draft', 'configured'].includes(campaignRows[0].status)) throw new Error('Only draft or configured campaigns can receive a new audience import.');

      const emails = [...new Set(records.filter(item => item.email).map(item => item.email))];
      const suppressed = new Map();
      for (let offset = 0; offset < emails.length; offset += 500) {
        const batch = emails.slice(offset, offset + 500);
        if (!batch.length) continue;
        const [rows] = await connection.execute(
          'SELECT id,email_address FROM bounce_suppressions WHERE is_active=1 AND LOWER(email_address) IN (' + batch.map(() => '?').join(',') + ')', batch
        );
        for (const row of rows) suppressed.set(String(row.email_address).trim().toLowerCase(), Number(row.id));
      }
      const seen = new Set();
      let eligible = 0, invalid = 0, duplicates = 0, excluded = 0;
      for (const item of records) {
        if (item.eligibility === 'invalid') { invalid++; continue; }
        if (seen.has(item.email)) { item.eligibility = 'duplicate'; duplicates++; continue; }
        seen.add(item.email);
        if (suppressed.has(item.email)) { item.eligibility = 'suppressed'; item.suppressionId = suppressed.get(item.email); excluded++; }
        else eligible++;
      }

      const [runRows] = await connection.execute('SELECT COALESCE(MAX(run_number),0)+1 AS next_run FROM campaign_runs WHERE campaign_id=?', [campaignId]);
      const runNumber = Number(runRows[0].next_run);
      const fileHash = crypto.createHash('sha256').update(req.body, 'utf8').digest('hex');
      const config = { mode: 'csv', fileName, sha256: fileHash, bytes: parsed.byteLength, rowCount: records.length, mapping, maxBytes: MAX_BYTES, maxRows: MAX_ROWS, sourceFileRetained: false };
      const [sourceResult] = await connection.execute(
        "INSERT INTO campaign_sources (campaign_id,source_type,name,status,configuration,created_by) VALUES (?,'csv',?,'imported',?,?)",
        [campaignId, fileName, JSON.stringify(config), req.session.adminId || null]
      );
      const sourceId = Number(sourceResult.insertId);
      const [runResult] = await connection.execute(
        "INSERT INTO campaign_runs (campaign_id,run_number,status,configuration_snapshot,created_by,finished_at) VALUES (?, ?, 'audience_committed', ?, ?, NOW())",
        [campaignId, runNumber, JSON.stringify({ sourceId, ...config }), req.session.adminId || null]
      );
      const runId = Number(runResult.insertId);
      for (let offset = 0; offset < records.length; offset += 250) {
        const batch = records.slice(offset, offset + 250);
        const values = [];
        const placeholders = batch.map(item => {
          const status = item.eligibility;
          const identity = item.email ? 'email:' + item.email : null;
          const processing = status === 'eligible' ? 'pending' : 'skipped';
          values.push(campaignId, runId, sourceId, 'row:' + item.rowNumber, item.rowNumber, item.email, item.phone, item.name, identity, status, processing,
            item.suppressionId ? 'bounce_suppressions:' + item.suppressionId : null,
            JSON.stringify({ fileName, rowNumber: item.rowNumber, sourceType: 'csv' }));
          return '(?,?,?,?,?,?,?,?,?,?,?,?,?)';
        }).join(',');
        await connection.execute(
          'INSERT INTO campaign_recipients (campaign_id,run_id,source_id,source_record_key,source_row_number,email_address,phone_number,display_name,identity_key,eligibility_status,processing_status,suppression_reference,provenance) VALUES ' + placeholders,
          values
        );
      }
      await connection.commit();
      committed = true;
      let auditRecorded = true;
      try {
        await audit(req, 'campaign.csv_imported', { campaignId, runId, sourceId, fileName, fileHash, rowCount: records.length, eligible, invalid, duplicates, suppressed: excluded });
      } catch (_) { auditRecorded = false; }
      res.set('Cache-Control', 'no-store').status(201).json({ ok: true, campaignId, runId, sourceId, fileName, fileHash, rows: records.length, eligible, invalid, duplicates, suppressed: excluded, sourceFileRetained: false, auditRecorded, ...(auditRecorded ? {} : { warning: 'Audience import committed, but its audit event could not be recorded. Do not repeat this import; contact an administrator.' }) });
    } catch (error) {
      if (connection && !committed) await connection.rollback().catch(() => {});
      if (committed) return res.set('Cache-Control', 'no-store').status(201).json({ ok: true, committed: true, auditRecorded: false, warning: 'Audience import committed. Do not repeat this import; contact an administrator to reconcile the audit event.' });
      res.status(400).json({ error: error.message || 'CSV import failed. No recipient ledger changes were committed.' });
    } finally { if (connection) connection.release(); }
  });

  router.get('/standard', async (req, res, next) => {
    try {
      const [campaigns] = await db.execute("SELECT id,name,status FROM campaign_campaigns WHERE status IN ('draft','configured') ORDER BY updated_at DESC,id DESC LIMIT 200");
      const options = campaigns.map(item => '<option value="' + Number(item.id) + '">' + e(item.name) + ' · #' + Number(item.id) + '</option>').join('');
      const token = csrfToken(req);
      const content = '<input type="hidden" id="campaignCsvCsrf" value="' + e(token) + '">' +
        '<section class="campaign-module-panel"><span class="campaign-module-index">MODULE 01</span><h2>Standard Configuration</h2>' +
        '<p>Import a CSV audience into a campaign run. Files are parsed in memory, validated, mapped and discarded after the import; only a SHA-256 hash and import metadata are retained.</p><p><a class="button-secondary action-link" href="/campaigns/standard/database">Manage registered database sources</a></p>' +
        '<div class="campaign-import-grid"><label>Campaign draft<select id="campaignCsvCampaign" required><option value="">Select campaign</option>' + options + '</select></label>' +
        '<label>CSV file<input id="campaignCsvFile" type="file" accept=".csv,text/csv" required><small>UTF-8 · comma-delimited · maximum 5 MB and 10,000 rows</small></label></div>' +
        '<div id="campaignCsvMapping" class="campaign-csv-mapping" hidden><h3>Map CSV fields</h3><div class="campaign-import-grid">' +
        ['email:Email address','name:Contact name (optional)','phone:Phone number (optional)'].map(value => { const parts = value.split(':'); return '<label>' + parts[1] + '<select data-csv-map="' + parts[0] + '"><option value="">Not mapped</option></select></label>'; }).join('') +
        '</div><div id="campaignCsvSummary" class="campaign-csv-summary"></div><div id="campaignCsvSample" class="campaign-csv-sample"></div><div class="campaign-import-actions"><button type="button" class="button-primary" id="campaignCsvImport" disabled>Commit audience import</button><span>Import creates a new immutable campaign run.</span></div></div>' +
        '<div id="campaignCsvMessage" class="campaign-alert" role="status" hidden></div>' +
        '<div class="campaign-stage-list"><span>CSV upload and validation</span><span>Field mapping</span><span>Preview and deduplication</span><span>Bounce suppression check</span><span>Immutable recipient ledger</span></div>' +
        '<p class="campaign-module-state">Supported now: CSV import. Registered database, internal subscriber and custom adapters are separate implementation stages.</p></section>' +
        '<script src="/assets/campaign-csv.js?v=20261202-1" defer></script>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Standard Configuration', content));
    } catch (error) { next(error); }
  });

  router.get('/query', (req, res) => {
    const content = '<section class="campaign-module-panel"><span class="campaign-module-index">MODULE 02</span><h2>Query Mode</h2>' +
      '<p>Select recipients from registered database sources using validated, read-only SQL. Commit a stable recipient snapshot and track every recipient through campaign stages.</p>' +
      '<div class="campaign-stage-list"><span>Registered source and schema discovery</span><span>Read-only SQL validation</span><span>Preview and recipient snapshot</span><span>Stage-level parameterized SQL/API actions</span><span>Ledger reconciliation</span></div>' +
      '<p class="campaign-module-state">Foundation stage · Query execution and stage actions are not enabled.</p></section>';
    res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Query Mode', content));
  });

  router.get('/n8n', (req, res) => {
    const content = '<section class="campaign-module-panel"><span class="campaign-module-index">MODULE 03</span><h2>Advanced n8n Integration</h2>' +
      '<p>Connect to n8n, discover and associate workflows, control approved workflow activation, inspect executions and configure bounded retry/stop rules.</p>' +
      '<div class="campaign-stage-list"><span>Connection verification</span><span>Workflow discovery and import</span><span>Campaign/stage association</span><span>Execution monitoring and inspection</span><span>Configurable retry and failure thresholds</span></div>' +
      '<p class="campaign-module-state">Foundation stage · No n8n connection or workflow has been configured.</p></section>';
    res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Advanced n8n Integration', content));
  });

  router.get('/recipients', async (req, res, next) => {
    try {
      const [rows] = await db.execute(
        'SELECT r.id,r.campaign_id,r.run_id,r.source_record_key,r.email_address,r.phone_number,r.eligibility_status,r.processing_status,r.selected_at,c.name AS campaign_name FROM campaign_recipients r JOIN campaign_campaigns c ON c.id=r.campaign_id ORDER BY r.selected_at DESC,r.id DESC LIMIT 100'
      );
      const body = rows.length ? rows.map(row => '<tr><td>' + Number(row.id) + '</td><td><a href="/campaigns/' +
        Number(row.campaign_id) + '">' + e(row.campaign_name) + '</a></td><td>' + e(row.email_address || row.phone_number || '—') +
        '</td><td>' + e(row.source_record_key) + '</td><td>' + e(row.eligibility_status) + '</td><td>' +
        e(row.processing_status) + '</td><td>' + e(row.selected_at) + '</td></tr>').join('') :
        '<tr><td colspan="7" class="campaign-empty">No recipients have been committed. Audience previews do not create ledger records.</td></tr>';
      const content = '<section class="sender-accounts-list campaign-list"><div class="records-table-heading"><div><h2>Authoritative recipient ledger</h2><p>Latest 100 records · campaign-owned data only</p></div></div>' +
        '<div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Ledger ID</th><th>Campaign</th><th>Recipient</th><th>Source record</th><th>Eligibility</th><th>Processing</th><th>Selected</th></tr></thead><tbody>' +
        body + '</tbody></table></div></div></section>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Recipient Ledger', content));
    } catch (error) { next(error); }
  });

  router.get('/activity', async (req, res, next) => {
    try {
      const [rows] = await db.execute(
        "SELECT id,admin_user_id,action,details,created_at FROM audit_logs WHERE action LIKE 'campaign.%' ORDER BY created_at DESC,id DESC LIMIT 100"
      );
      const body = rows.length ? rows.map(row => '<tr><td>' + e(row.created_at) + '</td><td><strong>' + e(row.action) +
        '</strong></td><td>' + e(row.admin_user_id || 'System') + '</td><td>' + e(typeof row.details === 'string' ? row.details : JSON.stringify(row.details || {})) +
        '</td></tr>').join('') : '<tr><td colspan="4" class="campaign-empty">No Campaign activity recorded yet.</td></tr>';
      const content = '<section class="sender-accounts-list campaign-list"><div class="records-table-heading"><div><h2>Campaign activity</h2><p>Latest 100 Campaign audit events</p></div></div>' +
        '<div class="panel table-panel"><div class="table-scroll"><table class="sender-accounts-table"><thead><tr><th>Timestamp</th><th>Action</th><th>Actor</th><th>Details</th></tr></thead><tbody>' +
        body + '</tbody></table></div></div></section>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Activity / Audit', content));
    } catch (error) { next(error); }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return res.status(404).send('Campaign not found.');
      const [rows] = await db.execute('SELECT * FROM campaign_campaigns WHERE id=? LIMIT 1', [id]);
      if (!rows.length) return res.status(404).send('Campaign not found.');
      const campaign = rows[0];
      const [[counts]] = await db.execute(
        'SELECT (SELECT COUNT(*) FROM campaign_sources WHERE campaign_id=?) AS sources, (SELECT COUNT(*) FROM campaign_stages WHERE campaign_id=?) AS stages, (SELECT COUNT(*) FROM campaign_runs WHERE campaign_id=?) AS runs, (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id=?) AS recipients',
        [id,id,id,id]
      );
      const content = flash(req) + '<section class="sender-intro campaign-intro"><div><span class="sender-kicker">CAMPAIGN #' +
        Number(campaign.id) + '</span><h2>' + e(campaign.name) + '</h2><p>' + e(campaign.description || 'No description provided.') +
        '</p></div>' + statusPill(campaign.status) + '</section><section class="sender-metrics campaign-metrics">' +
        [['Sources',counts.sources],['Stages',counts.stages],['Runs',counts.runs],['Recipients',counts.recipients]].map(([label,value]) =>
          '<article class="metric"><span>' + label + '</span><strong>' + Number(value || 0).toLocaleString() + '</strong></article>').join('') +
        '</section><section class="campaign-module-panel"><h2>Configuration workspace</h2><p>Configure the audience source, processing stages and approved workflow associations. This draft has no execution or sending permission.</p>' +
        '<div class="campaign-detail-links"><a href="/campaigns/standard">Standard Configuration</a><a href="/campaigns/query">Query Mode</a><a href="/campaigns/n8n">n8n Integration</a><a href="/campaigns/recipients">Recipient Ledger</a></div>' +
        '<form method="post" action="/campaigns/' + Number(campaign.id) + '/archive"><input type="hidden" name="_csrf" value="' +
        e(csrfToken(req)) + '"><button class="button-secondary" type="submit" ' + (campaign.status === 'archived' ? 'disabled' : '') +
        '>Archive campaign</button></form></section>';
      res.set('Cache-Control', 'no-store').type('html').send(page(req, 'Campaign details', content));
    } catch (error) { next(error); }
  });

  router.post('/:id/archive', verifyCsrf, async (req, res) => {
    const id = Number(req.params.id);
    try {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid campaign.');
      const [result] = await db.execute(
        "UPDATE campaign_campaigns SET status='archived',updated_by=? WHERE id=? AND status<>'archived'",
        [req.session.adminId || null,id]
      );
      if (!result.affectedRows) {
        const [found] = await db.execute('SELECT id FROM campaign_campaigns WHERE id=? LIMIT 1',[id]);
        if (!found.length) throw new Error('Campaign not found.');
      } else {
        await audit(req, 'campaign.archived', { campaignId:id });
      }
      req.session.campaignNotice = 'Campaign archived. Its runs and recipient history are retained.';
    } catch (error) { req.session.campaignError = error.message || 'Unable to archive campaign.'; }
    res.redirect('/campaigns/' + id);
  });

  router.use('/', createCampaignDbSourceRouter({ db, verifyCsrf, audit, csrfToken, escapeHtml: e, layout }));

  return router;
}

module.exports = { createCampaignRouter, validateCampaignInput };
