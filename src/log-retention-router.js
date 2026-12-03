'use strict';

const express = require('express');
const { validatePolicy, previewPolicy, executePolicy } = require('./log-retention');

function createLogRetentionRouter({ db, requireAuth, verifyCsrf, audit, csrfToken, escapeHtml, layout }) {
  const router = express.Router();
  const e = escapeHtml;
  router.use(requireAuth);

  router.get('/log-retention', async (req, res, next) => {
    try {
      const [policies] = await db.query(
        'SELECT p.*, (CASE WHEN p.scope_all_mailboxes=1 THEN (SELECT COUNT(*) FROM bounce_inboxes WHERE is_enabled=1) ELSE (SELECT COUNT(*) FROM bounce_retention_policy_mailboxes pm JOIN bounce_inboxes i ON i.id=pm.inbox_id WHERE pm.policy_id=p.id AND i.is_enabled=1) END) AS mailbox_count,' +
        '(SELECT MAX(r.finished_at) FROM bounce_retention_runs r WHERE r.policy_id=p.id) AS last_run,' +
        '(SELECT COUNT(*) FROM bounce_retention_runs r WHERE r.policy_id=p.id) AS run_count,' +
        '(SELECT COUNT(*) FROM bounce_retention_audit a WHERE a.policy_id=p.id) AS audit_count ' +
        'FROM bounce_retention_policies p ORDER BY p.id DESC'
      );
      const [mailboxes] = await db.query('SELECT id,name,email_address,is_enabled FROM bounce_inboxes ORDER BY name');
      const [runs] = await db.query('SELECT r.*,p.name AS policy_name FROM bounce_retention_runs r JOIN bounce_retention_policies p ON p.id=r.policy_id ORDER BY r.id DESC LIMIT 20');
      const [auditRows] = await db.query('SELECT a.*,p.name AS policy_name,i.name AS mailbox_name FROM bounce_retention_audit a JOIN bounce_retention_policies p ON p.id=a.policy_id LEFT JOIN bounce_inboxes i ON i.id=a.inbox_id ORDER BY a.id DESC LIMIT 50');
      const token = csrfToken(req);
      const policyRows = policies.map(p => {
        const archived = Boolean(p.archived_at);
        const hasHistory = Number(p.run_count || 0) > 0 || Number(p.audit_count || 0) > 0;
        const actions = archived
          ? '<form method="post" action="/log-retention/archive"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(p.id) + '"><input type="hidden" name="restore" value="1"><button class="button-secondary" type="submit">Restore</button></form><span class="retention-archive-note">History preserved</span>'
          : '<form method="post" action="/log-retention/toggle"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(p.id) + '"><input type="hidden" name="enabled" value="' + (p.is_enabled ? '0' : '1') + '"><button class="button-secondary" type="submit">' + (p.is_enabled ? 'Pause' : 'Enable') + '</button></form>' +
            '<form method="post" action="/log-retention/preview"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(p.id) + '"><button class="button-secondary" type="submit">Preview</button></form>' +
            (p.is_enabled ? '<span class="retention-action-hint">Pause before ' + (hasHistory ? 'archiving' : 'deleting') + '</span>' :
              '<div class="retention-inline-delete"><button class="button-danger retention-reveal-action" type="button" aria-expanded="false">' + (hasHistory ? 'Archive' : 'Delete') + '</button><div class="retention-inline-confirm" hidden><span>' + (hasHistory ? 'Archive this policy? Its execution and audit history will be preserved.' : 'Permanently delete this policy? This cannot be undone.') + '</span><form method="post" action="/log-retention/delete"><input type="hidden" name="_csrf" value="' + token + '"><input type="hidden" name="id" value="' + Number(p.id) + '"><button class="button-danger" type="submit">' + (hasHistory ? 'Confirm archive' : 'Confirm delete') + '</button></form><button class="button-secondary retention-cancel-action" type="button">Cancel</button></div></div>');
        return '<tr class="' + (archived ? 'retention-archived-row' : '') + '"><td><strong>' + e(p.name) + '</strong><small class="table-subtext">' + Number(p.age_value) + ' ' + e(p.age_unit) + ' · ' + e(p.capture_status.replace('_',' ')) + '</small></td><td>' + (p.scope_all_mailboxes ? 'All active + future' : Number(p.mailbox_count) + ' selected') + '</td><td><span class="classification-pill ' + (archived ? 'neutral' : p.is_enabled ? 'address' : 'neutral') + '">' + (archived ? 'Archived' : p.is_enabled ? 'Enabled' : 'Disabled') + '</span></td><td>' + e(p.last_run || 'Never') + '</td><td>' + Number(p.audit_count || 0).toLocaleString() + '</td><td class="retention-policy-actions">' + actions + '</td></tr>';
      }).join('');
      const mailboxOptions = mailboxes.filter(m => m.is_enabled).map(m => '<label class="retention-mailbox-option"><input type="checkbox" name="mailbox_ids" value="' + Number(m.id) + '"><span><strong>' + e(m.name) + '</strong><small>' + e(m.email_address) + ' · Active</small></span></label>').join('');
      const notice = req.query.saved ? '<div class="notice success">Retention policy saved. It remains disabled until you enable it.</div>' :
        req.query.deleted ? '<div class="notice success">Retention policy permanently deleted.</div>' :
        req.query.archived ? '<div class="notice success">Policy archived. Its execution and audit history has been preserved.</div>' :
        req.query.restored ? '<div class="notice success">Policy restored. It remains disabled until you enable it.</div>' :
        req.query.error ? '<div class="notice error">' + e(req.query.error === 'enabled' ? 'Pause this policy before removing it.' : 'The policy could not be removed. Check its status and audit history, then retry.') + '</div>' : '';
      const activeMailboxCount = mailboxes.filter(m => m.is_enabled).length;
      const enabledCount = policies.filter(p => p.is_enabled).length;
      const body = '<div class="app-shell" data-nav-path="/log-retention"><main class="main settings-main admin-list-main retention-page"><header class="topbar settings-topbar"><div><p class="eyebrow">OPERATIONS / DATA LIFECYCLE</p><h1>Log retention</h1><p class="page-description">Control when processed mailbox messages and their Bounce records are removed.</p></div><div class="user-menu">' + e(req.session.adminEmail || '') + '</div></header>' + notice +
        '<section class="retention-overview"><div class="retention-stat"><span>Policies</span><strong>' + policies.length + '</strong><small>Configured rules</small></div><div class="retention-stat"><span>Active policies</span><strong>' + enabledCount + '</strong><small>Administrator enabled</small></div><div class="retention-stat"><span>Active mailboxes</span><strong>' + activeMailboxCount + '</strong><small>Eligible mailbox accounts</small></div><div class="retention-stat"><span>Audit entries</span><strong>' + auditRows.length + '</strong><small>Latest 50 shown</small></div></section>' +
        '<section class="retention-builder"><div class="retention-builder-heading"><div><span class="retention-kicker">POLICY CONFIGURATION</span><h2>Create a retention policy</h2><p>Define the age and capture conditions, then choose which mailboxes are covered.</p></div><span class="retention-disabled-tag">Disabled until enabled</span></div>' +
        '<form method="post" action="/log-retention/save" class="retention-form"><input type="hidden" name="_csrf" value="' + token + '">' +
        '<section class="retention-form-section"><div class="retention-section-title"><span>01</span><div><h3>Policy details</h3><p>Give this rule a name and define its retention threshold.</p></div></div><div class="retention-fields"><label class="field retention-field-wide">Policy name<input name="name" required maxlength="120" placeholder="e.g. Captured messages older than 90 days"></label><label class="field">Message age<input type="number" name="age_value" min="1" max="3650" value="90" required></label><label class="field">Age unit<select name="age_unit"><option value="day">Days</option><option value="week">Weeks</option><option value="month">Months</option><option value="year">Years</option></select></label><label class="field retention-field-wide">Capture status<select name="capture_status"><option value="either">Captured or not captured</option><option value="captured">Captured only</option><option value="not_captured">Not captured only</option></select><span class="field-hint">All conditions must match before a message becomes eligible.</span></label></div></section>' +
        '<section class="retention-form-section"><div class="retention-section-title"><span>02</span><div><h3>Mailbox scope</h3><p>Choose whether this policy follows your mailbox inventory as it changes.</p></div></div><div class="retention-scope-options"><label class="retention-scope-card"><input type="radio" name="scope_all_mailboxes" value="1" checked><span class="retention-scope-copy"><strong>All mailboxes</strong><small>Includes every active mailbox now and automatically covers future active mailboxes.</small><em>' + activeMailboxCount + ' active mailboxes currently covered</em></span><span class="retention-scope-check"></span></label><label class="retention-scope-card"><input type="radio" name="scope_all_mailboxes" value="0"><span class="retention-scope-copy"><strong>Selected mailboxes</strong><small>Limit this policy to specific mailboxes. Future mailboxes are not added automatically.</small></span><span class="retention-scope-check"></span></label></div><div class="retention-mailbox-picker"><div class="retention-mailbox-toolbar"><strong>Select mailboxes</strong><span>' + mailboxes.filter(m => m.is_enabled).length + ' active accounts</span></div><input class="retention-mailbox-search" type="search" placeholder="Search by mailbox name or email" aria-label="Search mailboxes"><div class="retention-mailbox-grid">' + (mailboxOptions || '<p class="retention-empty">No active mailboxes are available.</p>') + '</div><p class="field-hint">Paused mailboxes are excluded from execution. They can be selected again when reactivated.</p></div></section>' +
        '<section class="retention-form-section"><div class="retention-section-title"><span>03</span><div><h3>Audit history</h3><p>Choose how long deletion evidence should be retained.</p></div></div><label class="field retention-field-wide">Deletion audit retention<select name="audit_retention_days"><option value="">Keep indefinitely (recommended)</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option><option value="730">2 years</option></select><span class="field-hint">This controls audit evidence only, not the messages selected for deletion.</span></label></section>' +
        '<div class="retention-submit-row"><div><strong>Safe by default</strong><span>Saving creates a disabled policy. No data is deleted until an administrator enables it.</span></div><button class="button-primary" type="submit">Save disabled policy</button></div></form></section>' +
        '<script src="/assets/log-retention.js?v=20261202-1" defer></script>' +
        '<section class="retention-safeguards"><strong>Deletion safeguards</strong><span>Only processed or ignored messages</span><span>Source age verified against IMAP internal date</span><span>UIDVALIDITY and UIDPLUS required</span><span>Suppression history preserved</span><span>Deletion actions recorded in audit history</span></section>' +
        '<section class="records-table-section"><div class="records-table-heading"><div><h2>Retention policies</h2><p>Review, preview, activate or remove rules. Historical policies are archived to preserve their audit trail.</p></div></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Policy</th><th>Scope</th><th>Status</th><th>Last run</th><th>Audit entries</th><th>Actions</th></tr></thead><tbody>' + (policyRows || '<tr><td colspan="6" class="records-empty">No retention policies configured.</td></tr>') + '</tbody></table></div></div></section>' +
        '<section class="records-table-section"><div class="records-table-heading"><div><h2>Recent executions</h2><p>Latest 20 scheduled policy runs.</p></div></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Started</th><th>Policy</th><th>Status</th><th>Candidates</th><th>Source deleted</th><th>DB deleted</th><th>Failed</th></tr></thead><tbody>' + (runs.length ? runs.map(r => '<tr><td>' + e(r.started_at) + '</td><td>' + e(r.policy_name) + '</td><td>' + e(r.status) + '</td><td>' + Number(r.candidates) + '</td><td>' + Number(r.source_deleted) + '</td><td>' + Number(r.database_deleted) + '</td><td>' + Number(r.failed) + '</td></tr>').join('') : '<tr><td colspan="7" class="records-empty">No executions yet.</td></tr>') + '</tbody></table></div></div></section>' +
        '<section class="records-table-section"><div class="records-table-heading"><div><h2>Deletion audit</h2><p>Latest 50 deletion outcomes. Audit evidence is retained indefinitely by default.</p></div></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Timestamp</th><th>Policy / mailbox</th><th>UID</th><th>Capture</th><th>Original email</th><th>Bounce record</th><th>Details</th></tr></thead><tbody>' + (auditRows.length ? auditRows.map(a => '<tr><td>' + e(a.created_at) + '</td><td><strong>' + e(a.policy_name) + '</strong><small class="table-subtext">' + e(a.mailbox_name || 'Mailbox removed') + '</small></td><td>' + Number(a.message_uid) + '</td><td>' + e(a.capture_status) + '</td><td>' + e(a.source_delete_status) + '</td><td>' + e(a.database_delete_status) + '</td><td>' + e(a.detail || '—') + '</td></tr>').join('') : '<tr><td colspan="7" class="records-empty">No deletion events recorded.</td></tr>') + '</tbody></table></div></div></section><footer>Bounce · Internal administrative system</footer></main></div>';
      res.set('Cache-Control','no-store').type('html').send(layout('Log Retention', body));
    } catch (error) { next(error); }
  });

  router.post('/log-retention/save', verifyCsrf, async (req, res, next) => {
    try {
      const config = validatePolicy(req.body);
      const auditDays = req.body.audit_retention_days === '' ? null : Number(req.body.audit_retention_days);
      if (auditDays !== null && ![90,180,365,730].includes(auditDays)) throw new Error('Invalid audit retention period.');
      if (!config.scopeAllMailboxes) {
        const placeholders = config.mailboxIds.map(() => '?').join(',');
        const [validMailboxes] = await db.execute('SELECT id FROM bounce_inboxes WHERE id IN (' + placeholders + ') AND is_enabled=1', config.mailboxIds);
        if (validMailboxes.length !== config.mailboxIds.length) throw new Error('A selected mailbox is no longer active. Refresh and try again.');
      }
      const connection = await db.getConnection();
      let policyId;
      try {
        await connection.beginTransaction();
        const [result] = await connection.execute('INSERT INTO bounce_retention_policies (name,age_value,age_unit,capture_status,scope_all_mailboxes,is_enabled,audit_retention_days,created_by,updated_by) VALUES (?,?,?,?,?,0,?,?,?)',
          [config.name,config.ageValue,config.ageUnit,config.captureStatus,config.scopeAllMailboxes ? 1 : 0,auditDays,req.session.adminId || null,req.session.adminId || null]);
        policyId = result.insertId;
        if (!config.scopeAllMailboxes) for (const mailboxId of config.mailboxIds) await connection.execute('INSERT INTO bounce_retention_policy_mailboxes (policy_id,inbox_id) VALUES (?,?)',[policyId,mailboxId]);
        await connection.commit();
      } catch (error) { await connection.rollback(); throw error; }
      finally { connection.release(); }
      await audit(req,'retention.policy_created',{policyId,scope:config.scopeAllMailboxes ? 'all_active_current_and_future' : 'selected',mailboxes:config.mailboxIds,age:config.ageValue,unit:config.ageUnit,captureStatus:config.captureStatus});
      res.redirect(303,'/log-retention?saved=1');
    } catch(error) { res.status(400).send(e(error.message || 'Unable to save retention policy.')); }
  });

  router.post('/log-retention/toggle', verifyCsrf, async (req,res,next) => {
    try {
      const id=Number(req.body.id), enabled=req.body.enabled==='1'?1:0;
      if(!Number.isSafeInteger(id)||id<1) return res.status(400).send('Invalid policy.');
      if(enabled) {
        const [check]=await db.execute('SELECT scope_all_mailboxes,archived_at,(SELECT COUNT(*) FROM bounce_retention_policy_mailboxes WHERE policy_id=?) AS selected_count FROM bounce_retention_policies WHERE id=?',[id,id]);
        if(!check.length || check[0].archived_at) return res.status(400).send('Archived policies must be restored before activation.');
        if(!check[0].scope_all_mailboxes && !Number(check[0].selected_count)) return res.status(400).send('A policy must cover at least one active mailbox.');
      }
      await db.execute('UPDATE bounce_retention_policies SET is_enabled=?,updated_by=? WHERE id=?',[enabled,req.session.adminId||null,id]);
      await audit(req,enabled?'retention.policy_enabled':'retention.policy_paused',{policyId:id});
      res.redirect(303,'/log-retention');
    } catch(error){next(error);}
  });

  router.post('/log-retention/delete', verifyCsrf, async (req,res,next) => {
    const id=Number(req.body.id);
    if(!Number.isSafeInteger(id)||id<1) return res.status(400).send('Invalid policy.');
    let connection;
    try {
      connection=await db.getConnection();
      await connection.beginTransaction();
      const [rows]=await connection.execute('SELECT id,is_enabled,archived_at FROM bounce_retention_policies WHERE id=? FOR UPDATE',[id]);
      if(!rows.length) { await connection.rollback(); return res.status(404).send('Policy not found.'); }
      const policy=rows[0];
      if(policy.archived_at) { await connection.rollback(); return res.redirect(303,'/log-retention?error=removed'); }
      if(policy.is_enabled) { await connection.rollback(); return res.redirect(303,'/log-retention?error=enabled'); }
      const [history]=await connection.execute('SELECT (SELECT COUNT(*) FROM bounce_retention_runs WHERE policy_id=?) AS run_count,(SELECT COUNT(*) FROM bounce_retention_audit WHERE policy_id=?) AS audit_count',[id,id]);
      const hasHistory=Number(history[0].run_count)>0||Number(history[0].audit_count)>0;
      if(hasHistory) {
        await connection.execute('UPDATE bounce_retention_policies SET archived_at=CURRENT_TIMESTAMP,is_enabled=0,updated_by=? WHERE id=?',[req.session.adminId||null,id]);
      } else {
        const [deleted]=await connection.execute('DELETE FROM bounce_retention_policies WHERE id=? AND is_enabled=0 AND archived_at IS NULL',[id]);
        if(!deleted.affectedRows) throw new Error('Policy was not deleted; it may have changed concurrently.');
      }
      await connection.commit();
      // Audit failure must not turn a successful committed deletion into a misleading failed response.
      try { await audit(req,hasHistory?'retention.policy_archived':'retention.policy_deleted',{policyId:id,historyPreserved:hasHistory}); }
      catch(auditError) { console.error('[retention-policy-audit] Mutation committed; audit write failed:',auditError.message); }
      return res.redirect(303,hasHistory?'/log-retention?archived=1':'/log-retention?deleted=1');
    } catch(error) {
      if(connection) await connection.rollback().catch(()=>{});
      console.error('[retention-policy-remove] Failed:',error.message);
      return next(error);
    } finally { if(connection) connection.release(); }
  });

  router.post('/log-retention/archive', verifyCsrf, async (req,res,next) => {
    try {
      const id=Number(req.body.id);
      if(!Number.isSafeInteger(id)||id<1) return res.status(400).send('Invalid policy.');
      if(req.body.restore==='1') {
        const [result]=await db.execute('UPDATE bounce_retention_policies SET archived_at=NULL,updated_by=? WHERE id=? AND archived_at IS NOT NULL AND is_enabled=0',[req.session.adminId||null,id]);
        if(!result.affectedRows) return res.status(400).send('Archived policy could not be restored.');
        try { await audit(req,'retention.policy_restored',{policyId:id}); }
        catch(auditError) { console.error('[retention-policy-audit] Restore committed; audit write failed:',auditError.message); }
      } else {
        return res.status(400).send('Use the inline archive action.');
      }
      res.redirect(303,req.body.restore==='1'?'/log-retention?restored=1':'/log-retention');
    } catch(error){next(error);}
  });

  router.post('/log-retention/preview', verifyCsrf, async (req,res,next) => {
    try {
      const id=Number(req.body.id);
      if(!Number.isSafeInteger(id)||id<1) return res.status(400).send('Invalid policy.');
      const result=await previewPolicy(db,id);
      await audit(req,'retention.previewed',{policyId:id,candidates:result.candidates});
      const rows=result.items.map(item=>'<tr><td>'+e(item.mailbox)+'</td><td>'+e(item.email)+'</td><td>'+Number(item.uid)+'</td><td>'+e(item.receivedAt)+'</td><td>'+e(item.captureStatus)+'</td><td>'+e(item.bounceRecordId||'—')+'</td></tr>').join('');
      const body='<div class="app-shell" data-nav-path="/log-retention"><main class="main settings-main admin-list-main"><header class="topbar settings-topbar"><div><p class="eyebrow">LOG RETENTION / PREVIEW</p><h1>Deletion preview</h1><p class="page-description">'+e(result.policy.name)+' · '+e(result.policy.ageValue+' '+result.policy.ageUnit)+'</p></div><a class="button-secondary action-link" href="/log-retention">Back to policies</a></header><section class="ops-detail-grid"><div class="metric"><span>Eligible records</span><strong>'+result.candidates+'</strong></div><div class="metric"><span>Original messages pending</span><strong>'+result.sourceMessagesPending+'</strong></div><div class="metric"><span>Bounce records pending</span><strong>'+result.databaseRecordsPending+'</strong></div></section><section class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Mailbox</th><th>Address</th><th>UID</th><th>Received</th><th>Capture</th><th>Bounce ID</th></tr></thead><tbody>'+(rows||'<tr><td colspan="6" class="records-empty">No eligible records found.</td></tr>')+'</tbody></table></div></section><p class="admin-readonly-note">Preview only. No messages or database records were deleted.</p></main></div>';
      res.set('Cache-Control','no-store').type('html').send(layout('Deletion preview',body));
    }catch(error){next(error);}
  });

  return router;
}

module.exports = { createLogRetentionRouter };
