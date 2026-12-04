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
        const detailRows = details.map(row => { const smtp = String(row.smtp_status || 'not_attempted').toLowerCase(); const smtpClass = smtp === 'accepted' ? 'inspected' : (smtp === 'failed' ? 'failed' : (smtp === 'unsupported' ? 'unsupported_sender' : 'awaiting_imap')); const imap = smtp === 'failed' || smtp === 'unsupported' || smtp === 'not_attempted' ? 'Not reached' : (row.status === 'awaiting_imap' ? 'Awaiting IMAP' : (row.status === 'failed' ? 'Inspection failed' : String(row.placement || 'unknown').replace(/_/g, ' '))); const imapClass = row.status === 'failed' ? 'failed' : (row.status === 'awaiting_imap' ? 'awaiting_imap' : String(row.placement || 'unknown').replace(/[^a-z_]/g, '-')); return '<tr><td><strong>' + e(row.sender_email) + '</strong></td><td>' + e(row.recipient_email) + '</td><td><span class="seed-state seed-state-' + smtpClass + '">' + e(smtp.replace(/_/g, ' ')) + '</span></td><td><span class="seed-placement seed-placement-' + imapClass + '">' + e(imap) + '</span></td><td>' + e(row.folder_name || '—') + '</td><td class="seed-response">' + e(row.provider_response || 'Awaiting result') + '</td></tr>'; }).join('');
        const total = Number(run.tests_total) || 0; const done = Number(run.tests_completed) || 0; const progress = total ? Math.min(100, Math.round(done / total * 100)) : 0;
        const runState = String(run.status || 'unknown').toLowerCase().replace(/[^a-z_]/g, '-');
        return '<article class="seed-run-card" data-seed-run-id="' + Number(run.id) + '"><div class="seed-run-top"><div><div class="seed-run-title"><span class="seed-run-number">Run #' + Number(run.id) + '</span><span class="seed-state seed-state-' + runState + '">' + e(run.status).replace(/_/g, ' ') + '</span></div><p class="seed-run-meta">' + e(run.trigger_type === 'manual_admin' ? 'Manual admin run' : 'Daily scheduled run') + ' <span>·</span> ' + e(new Date(run.started_at).toLocaleString()) + '</p></div><div class="seed-run-progress-label"><strong><b data-seed-done>' + done + '</b><span> / ' + total + '</span></strong><small>tests processed</small></div></div><div class="seed-progress-track"><span data-seed-progress style="width:' + progress + '%"></span></div><div class="seed-run-stats"><span class="seed-stat-inbox"><i></i><strong data-seed-inbox>' + Number(summary.deliveredToInbox || 0) + '</strong> Inbox</span><span class="seed-stat-spam"><i></i><strong data-seed-spam>' + Number(summary.foundInSpam || 0) + '</strong> Spam</span><span><i></i><strong data-seed-not-found>' + Number(summary.notFound || 0) + '</strong> Not found</span><span><i></i><strong data-seed-failed>' + Number(summary.failed || 0) + '</strong> Failed</span><span><i></i><strong data-seed-awaiting>' + Number(summary.awaitingImap || 0) + '</strong> Awaiting IMAP</span><span><i></i><strong data-seed-unsupported>' + Number(summary.unsupported || 0) + '</strong> Unsupported</span></div>' + (details.length ? '<details class="seed-evidence"><summary><span>View test evidence</span><span class="seed-evidence-count">' + details.length + ' records</span></summary><div class="table-wrap"><table class="seed-evidence-table"><thead><tr><th>Sending account</th><th>Seed mailbox</th><th>SMTP result</th><th>IMAP inspection</th><th>Folder</th><th>SMTP / diagnostic response</th></tr></thead><tbody>' + detailRows + '</tbody></table></div></details>' : '<div class="seed-empty-evidence">Test details will appear here as this run is processed.</div>') + '</article>';
      }).join('');
      const senderRows = seeds.map(seed => {
        const imapReady = seed.inbox_id && seed.connection_test_status === 'passed' && seed.connection_verified_at; const imap = imapReady ? 'Verified' : (seed.inbox_id ? 'Not verified' : 'Awaiting configuration'); const smtp = String(seed.smtp_verification_status || 'not_tested').toLowerCase(); const smtpClass = smtp === 'passed' ? 'inspected' : (smtp === 'failed' ? 'failed' : 'awaiting_imap');
        return '<tr><td><div class="seed-mailbox-identity"><span class="seed-mailbox-avatar">' + e(String(seed.sender_email || '?').charAt(0).toUpperCase()) + '</span><span><strong>' + e(seed.name) + '</strong><small>' + e(seed.sender_email) + '</small></span></div></td><td><span class="seed-email">' + e(seed.sender_email) + '</span></td><td><span class="seed-state seed-state-' + smtpClass + '">' + e(smtp.replace(/_/g, ' ')) + '</span>' + (seed.smtp_verified_at ? '<small class="seed-verified-at">Checked ' + e(new Date(seed.smtp_verified_at).toLocaleString()) + '</small>' : '') + '</td><td><span class="seed-state ' + (imapReady ? 'seed-state-inspected' : 'seed-state-awaiting_imap') + '">' + e(imap) + '</span></td><td><span class="seed-host">' + e(seed.imap_host || 'Not configured') + '</span></td></tr>';
      }).join('');
      const body = '<div class="app-shell" data-nav-path="/sender/seeds"><main class="main settings-main sender-main seed-mailbox-page"><header class="topbar settings-topbar"><div><p class="eyebrow">SENDER MANAGEMENT <span>/</span> SEED MAILBOXES</p><h1>Seed mailbox testing</h1><p class="page-description">Monitor where controlled test messages land across your enabled sender accounts.</p></div><div class="user-menu"><a class="text-link" href="/dashboard">Back to dashboard</a></div></header>' +
        '<section class="seed-hero"><div class="seed-hero-copy"><span class="seed-overline"><i></i> DELIVERABILITY MONITORING</span><h2>Know where every test email lands.</h2><p>Each enabled sender tests every enabled seed mailbox. Messages are inspected through separately configured IMAP connections; SMTP acceptance alone is not counted as inbox delivery.</p><div class="seed-hero-note"><span class="seed-note-icon">↻</span><span><strong>Daily automated testing</strong><small>Manual runs are available to administrators when needed.</small></span></div></div><div class="seed-hero-action"><span class="seed-action-label">ADMINISTRATOR ACTION</span><form method="post" action="/sender/seeds/run"><input type="hidden" name="_csrf" value="' + e(csrfToken(req)) + '"><button class="button-primary seed-run-button" type="submit">Run manual test <span>→</span></button></form><small>Starts a controlled sender × mailbox test.</small></div></section>' +
        '<section class="seed-overview-grid"><article class="seed-overview-card"><span class="seed-card-icon">↗</span><div><small>Enabled senders</small><strong>' + senders.length + '</strong><span>Outbound accounts</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">✉</span><div><small>Seed recipients</small><strong>' + seeds.length + '</strong><span>Automatically included</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">▦</span><div><small>Tests per run</small><strong>' + (senders.length * seeds.length).toLocaleString() + '</strong><span>Sender × seed recipient</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">✓</span><div><small>SMTP verified</small><strong>' + senders.filter(sender => sender.smtp_verification_status === 'passed').length + ' / ' + senders.length + '</strong><span>Saved authentication checks</span></div></article><article class="seed-overview-card"><span class="seed-card-icon">▣</span><div><small>IMAP verified</small><strong>' + seeds.filter(seed => seed.inbox_id && seed.connection_test_status === 'passed' && seed.connection_verified_at).length + ' / ' + seeds.length + '</strong><span>Inspection-ready mailboxes</span></div></article></section>' +
        '<section class="seed-section"><div class="seed-section-heading"><div><span class="seed-section-kicker">YOUR TEST NETWORK</span><h2>Automatic seed pool</h2><p>Enabled senders are automatically included. Paused accounts are excluded. SMTP verification and IMAP inspection readiness are shown independently.</p></div><span class="seed-section-count">' + seeds.length + ' mailboxes</span></div><div class="seed-table-card"><div class="table-wrap"><table class="seed-pool-table"><thead><tr><th>Mailbox identity</th><th>Seed email</th><th>SMTP verification</th><th>IMAP inspection</th><th>IMAP server</th></tr></thead><tbody>' + (senderRows || '<tr><td colspan="5" class="seed-empty-cell">No enabled sender accounts are currently included.</td></tr>') + '</tbody></table></div></div><p class="seed-section-footnote">IMAP configuration is separate from SMTP/API credentials. Bounce mailbox activation is independent of seed inspection.</p></section>' +
        '<section class="seed-section seed-history-section" id="seed-run-history"><div class="seed-section-heading"><div><span class="seed-section-kicker">ACTIVITY & EVIDENCE</span><h2>Test run history</h2><p>Review SMTP acceptance separately from receiving-mailbox inspection and delivery placement.</p></div><span class="seed-section-count">' + runs.length + ' recent runs</span></div>' + (runRows || '<div class="seed-empty-card"><strong>No test runs yet</strong><p>Your daily and administrator-triggered test runs will appear here.</p></div>') + '</section></main></div>';
      res.set('Cache-Control', 'no-store').type('html').send(layout('Seed mailbox testing', body).replace('</body>', '<script src="/assets/seed-mailboxes.js?v=20261204-02" defer></script></body>'));
    } catch (error) { next(error); }
  });

  router.get('/progress', requireAuth, async (req, res, next) => {
    try {
      const [runs] = await db.execute("SELECT id,status,tests_completed,tests_total,tests_failed,finished_at FROM sender_seed_test_runs ORDER BY id DESC LIMIT 20");
      const ids = runs.map(run => Number(run.id));
      const [counts] = ids.length ? await db.execute(
        'SELECT run_id, SUM(placement=\'inbox\') AS inbox_count, SUM(placement=\'spam\') AS spam_count, SUM(placement=\'not_found\') AS not_found_count, SUM(status=\'failed\') AS failed_count, SUM(status=\'awaiting_imap\') AS awaiting_count, SUM(status=\'unsupported_sender\') AS unsupported_count, COUNT(*) AS records_count FROM sender_seed_test_results WHERE run_id IN (' + ids.map(() => '?').join(',') + ') GROUP BY run_id', ids
      ) : [[]];
      const byId = new Map(counts.map(row => [Number(row.run_id), row]));
      res.set('Cache-Control', 'no-store').json({ runs: runs.map(run => { const c = byId.get(Number(run.id)) || {}; return { id: Number(run.id), status: run.status, completed: Number(run.tests_completed || 0), total: Number(run.tests_total || 0), failed: Number(c.failed_count || 0), inbox: Number(c.inbox_count || 0), spam: Number(c.spam_count || 0), notFound: Number(c.not_found_count || 0), awaitingImap: Number(c.awaiting_count || 0), unsupported: Number(c.unsupported_count || 0), records: Number(c.records_count || 0), finishedAt: run.finished_at }; } ) });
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
