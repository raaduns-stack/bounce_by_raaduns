'use strict';

const express = require('express');
const { loadSenderAccounts, loadSeedMailboxes, runSeedMailboxTests } = require('./sender-seed-testing');

function createSenderSeedRouter({ db, requireAuth, verifyCsrf, csrfToken, escapeHtml, layout, audit }) {
  const router = express.Router();
  const e = escapeHtml;

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const [senders, seeds] = await Promise.all([loadSenderAccounts(db), loadSeedMailboxes(db)]);
      const [runs] = await db.execute('SELECT * FROM sender_seed_test_runs ORDER BY id DESC LIMIT 20');
      const runIds = runs.map(run => Number(run.id));
      const [allResults] = runIds.length
        ? await db.execute('SELECT r.*,s.name AS sender_name,t.name AS seed_name FROM sender_seed_test_results r JOIN sender_accounts s ON s.id=r.sender_account_id JOIN sender_accounts t ON t.id=r.seed_sender_account_id WHERE r.run_id IN (' + runIds.map(() => '?').join(',') + ') ORDER BY r.run_id,r.id', runIds)
        : [[]];
      const resultsByRun = new Map();
      for (const result of allResults) { const key = Number(result.run_id); if (!resultsByRun.has(key)) resultsByRun.set(key, []); resultsByRun.get(key).push(result); }
      const runRows = runs.map(run => {
        const summary = typeof run.summary === 'string' ? JSON.parse(run.summary || '{}') : (run.summary || {});
        const details = resultsByRun.get(Number(run.id)) || [];
        const detailRows = details.map(row => { const state = String(row.status || 'pending').toLowerCase().replace(/[^a-z_]/g, '-'); const placement = String(row.placement || 'unknown').toLowerCase().replace(/[^a-z_]/g, '-'); return '<tr><td><strong>' + e(row.sender_email) + '</strong></td><td>' + e(row.recipient_email) + '</td><td><span class="seed-state seed-state-' + state + '">' + e(row.status || 'pending').replace(/_/g, ' ') + '</span></td><td><span class="seed-placement seed-placement-' + placement + '">' + e(row.placement || 'unknown').replace(/_/g, ' ') + '</span></td><td>' + e(row.folder_name || '—') + '</td><td class="seed-response">' + e(row.provider_response || 'Awaiting result') + '</td></tr>'; }).join('');
        const total = Number(run.tests_total) || 0; const done = Number(run.tests_completed) || 0; const progress = total ? Math.min(100, Math.round(done / total * 100)) : 0;
        const runState = String(run.status || 'unknown').toLowerCase().replace(/[^a-z_]/g, '-');
        return '<article class="seed-run-card"><div class="seed-run-top"><div><div class="seed-run-title"><span class="seed-run-number">Run #' + Number(run.id) + '</span><span class="seed-state seed-state-' + runState + '">' + e(run.status).replace(/_/g, ' ') + '</span></div><p class="seed-run-meta">' + e(run.trigger_type === 'manual_admin' ? 'Manual admin run' : 'Daily scheduled run') + ' <span>·</span> ' + e(new Date(run.started_at).toLocaleString()) + '</p></div><div class="seed-run-progress-label"><strong>' + done + '<span> / ' + total + '</span></strong><small>tests processed</small></div></div><div class="seed-progress-track"><span style="width:' + progress + '%"></span></div><div class="seed-run-stats"><span class="seed-stat-inbox"><i></i><strong>' + Number(summary.deliveredToInbox || 0) + '</strong> Inbox</span><span class="seed-stat-spam"><i></i><strong>' + Number(summary.foundInSpam || 0) + '</strong> Spam</span><span><i></i><strong>' + Number(summary.notFound || 0) + '</strong> Not found</span><span><i></i><strong>' + Number(summary.failed || 0) + '</strong> Failed</span><span><i></i><strong>' + Number(summary.awaitingImap || 0) + '</strong> Awaiting IMAP</span><span><i></i><strong>' + Number(summary.unsupported || 0) + '</strong> Unsupported</span></div>' + (details.length ? '<details class="seed-evidence"><summary><span>View test evidence</span><span class="seed-evidence-count">' + details.length + ' records</span></summary><div class="table-wrap"><table class="seed-evidence-table"><thead><tr><th>Sending account</th><th>Seed mailbox</th><th>Result</th><th>Placement</th><th>Folder</th><th>SMTP / diagnostic response</th></tr></thead><tbody>' + detailRows + '</tbody></table></div></details>' : '<div class="seed-empty-evidence">Test details will appear here as this run is processed.</div>') + '</article>';
      }).join('');
      const senderRows = seeds.map(seed => {
        const imap = seed.inbox_id && seed.connection_test_status === 'passed' && seed.connection_verified_at ? 'IMAP verified' : 'Awaiting IMAP Configuration';
        return '<tr><td><div class="seed-mailbox-identity"><span class="seed-mailbox-avatar">' + e(String(seed.sender_email || '?').charAt(0).toUpperCase()) + '</span><span><strong>' + e(seed.name) + '</strong><small>' + e(seed.sender_email) + '</small></span></div></td><td><span class="seed-email">' + e(seed.sender_email) + '</span></td><td><span class="seed-state ' + (imap === 'IMAP verified' ? 'seed-state-inspected' : 'seed-state-awaiting_imap') + '">' + e(imap) + '</span></td><td><span class="seed-host">' + e(seed.imap_host || 'Not configured') + '</span></td></tr>';
      }).join('');
      const body = '<div class="app-shell" data-nav-path="/sender/seeds"><main class="main settings-main sender-main seed-mailbox-page"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT <span>/</span> SEED MAILBOXES</p><h1>Seed mailbox testing</h1><p class="page-description">Monitor where controlled test messages land across your enabled sender accounts.</p></div><div class="user-menu"><a class="text-link" href="/dashboard">Back to dashboard</a></div></header>' +
        '<section class="seed-hero"><div class="seed-hero-copy"><span class="seed-overline"><i></i> DELIVERABILITY MONITORING</span><h2>Know where every test email lands.</h2><p>Each enabled sender tests every enabled seed mailbox. Messages are inspected through separately configured IMAP connections; SMTP acceptance alone is not counted as inbox delivery.</p><div class="seed-hero-note"><span class="seed-note-icon">↻</span><span><strong>Daily automated testing</strong><small>Manual runs are available to administrators when needed.</small></span></div></div><div class="seed-hero-action"><span class="seed-action-label">ADMINISTRATOR ACTION</span><form method="post" action="/sender/seeds/run"><input type="hidden" name="_csrf" value="' + e(csrfToken(req)) + '"><button class="button-primary seed-run-button" type="submit">Run manual test <span>→</span></button></form><small>Starts a controlled sender × mailbox test.</small></div></section>' +
        '<section class="seed-overview-grid"><article class="seed-overview-card"><span class="seed-card-icon">↗</span><div><small>Enabled senders</small><strong>' + senders.length + '</strong><span>Outbound accounts</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">✉</span><div><small>Seed recipients</small><strong>' + seeds.length + '</strong><span>Automatically included</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">▦</span><div><small>Tests per run</small><strong>' + (senders.length * seeds.length).toLocaleString() + '</strong><span>Sender × seed recipient</span></div></article></section>' +
        '<section class="seed-section"><div class="seed-section-heading"><div><span class="seed-section-kicker">YOUR TEST NETWORK</span><h2>Automatic seed pool</h2><p>Enabled senders are automatically included. Paused accounts are excluded.</p></div><span class="seed-section-count">' + seeds.length + ' mailboxes</span></div><div class="seed-table-card"><div class="table-wrap"><table class="seed-pool-table"><thead><tr><th>Mailbox identity</th><th>Seed email</th><th>Inspection readiness</th><th>IMAP server</th></tr></thead><tbody>' + (senderRows || '<tr><td colspan="4" class="seed-empty-cell">No enabled sender accounts are currently included.</td></tr>') + '</tbody></table></div></div><p class="seed-section-footnote">IMAP configuration is separate from SMTP/API credentials. Bounce mailbox activation is independent of seed inspection.</p></section>' +
        '<section class="seed-section seed-history-section"><div class="seed-section-heading"><div><span class="seed-section-kicker">ACTIVITY & EVIDENCE</span><h2>Test run history</h2><p>Review each run, its delivery outcomes and the underlying message evidence.</p></div><span class="seed-section-count">' + runs.length + ' recent runs</span></div>' + (runRows || '<div class="seed-empty-card"><strong>No test runs yet</strong><p>Your daily and administrator-triggered test runs will appear here.</p></div>') + '</section></main></div>';
      res.set('Cache-Control', 'no-store').type('html').send(layout('Seed mailbox testing', body));
    } catch (error) { next(error); }
  });

  router.post('/run', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const [active] = await db.execute("SELECT id FROM sender_seed_test_runs WHERE status='running' LIMIT 1");
      if (active.length) {
        req.session.senderNotice = 'A seed mailbox test run is already in progress.';
        return res.redirect('/sender/seeds');
      }
      await audit(req, 'sender.seed_test_started', { trigger: 'manual_admin' });
      setImmediate(() => runSeedMailboxTests({ db, trigger: 'manual_admin', logger: console }).catch(error => console.error('[seed-mailbox-manual] Failed:', error.message)));
      req.session.senderNotice = 'Manual seed mailbox test started. Refresh this page to follow its progress.';
    } catch (error) { req.session.senderError = error.message || 'Unable to start seed test.'; }
    res.redirect('/sender/seeds');
  });

  return router;
}

module.exports = { createSenderSeedRouter };
