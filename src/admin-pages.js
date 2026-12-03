'use strict';

const express = require('express');

function createAdminPagesRouter({ db, escapeHtml: e, layout, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/suppression-list', async (req, res, next) => {
    try {
      const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
      const rows = [25, 50, 100].includes(Number(req.query.rows)) ? Number(req.query.rows) : 50;
      const q = String(req.query.q || '').trim().slice(0, 120);
      const status = ['active', 'reinstated'].includes(req.query.status) ? req.query.status : 'active';
      const where = ['s.is_active = ?'];
      const params = [status === 'active' ? 1 : 0];
      if (q) {
        where.push('(s.email_address LIKE ? OR s.reason LIKE ? OR CAST(s.source_bounce_id AS CHAR) LIKE ?)');
        const term = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
        params.push(term, term, term);
      }
      const clause = ' WHERE ' + where.join(' AND ');
      const [[count]] = await db.execute('SELECT COUNT(*) AS total FROM bounce_suppressions s' + clause, params);
      const total = Number(count.total || 0);
      const pages = Math.max(1, Math.ceil(total / rows));
      const current = Math.min(page, pages);
      const offset = (current - 1) * rows;
      const [items] = await db.execute(
        'SELECT s.id,s.email_address,s.reason,s.source_bounce_id,s.is_active,s.suppressed_at,s.reinstated_at,s.reinstated_by,b.smtp_code,b.enhanced_code,b.classification,b.diagnostic FROM bounce_suppressions s LEFT JOIN bounce_logs b ON b.id=s.source_bounce_id' + clause + ' ORDER BY s.suppressed_at DESC,s.id DESC LIMIT ? OFFSET ?',
        [...params, rows, offset]
      );
      const options = '<option value="active"' + (status === 'active' ? ' selected' : '') + '>Active suppressions</option><option value="reinstated"' + (status === 'reinstated' ? ' selected' : '') + '>Reinstated history</option>';
      const body = '<div class="app-shell" data-nav-path="/suppression-list"><main class="main settings-main admin-list-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SUPPRESSION / ADDRESS CONTROL</p><h1>Suppression List</h1><p class="page-description">Persisted address suppression history and its originating bounce evidence.</p></div><div class="user-menu"><span>' + e(req.session.adminEmail || '') + '</span></div></header>' +
        '<section class="records-toolbar panel"><form class="records-search" method="get"><label class="records-search-box"><span>⌕</span><input type="search" name="q" value="' + e(q) + '" placeholder="Search email, reason or source record"></label><input type="hidden" name="rows" value="' + rows + '"><button class="button-primary" type="submit">Search</button><a class="button-secondary action-link" href="/suppression-list">Clear</a></form><form class="records-filters" method="get"><input type="hidden" name="q" value="' + e(q) + '"><label>Status<select name="status">' + options + '</select></label><label>Show rows<select name="rows">' + [25,50,100].map(n => '<option value="' + n + '"' + (n === rows ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label><button class="button-secondary" type="submit">Apply</button></form></section>' +
        '<section class="records-table-section"><div class="records-table-heading"><div><h2>' + (status === 'active' ? 'Active suppressed addresses' : 'Reinstated addresses') + '</h2><p>' + total.toLocaleString() + ' matching entries · read-only audit view</p></div></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Email address</th><th>Reason / classification</th><th>SMTP evidence</th><th>Source record</th><th>Suppressed at</th><th>Reinstated at</th><th>Status</th></tr></thead><tbody>' +
        (items.length ? items.map(s => '<tr><td><strong>' + e(s.email_address) + '</strong></td><td>' + e(String(s.reason || s.classification || '—').replace(/_/g, ' ')) + (s.diagnostic ? '<small class="table-subtext">' + e(s.diagnostic) + '</small>' : '') + '</td><td>' + e(s.smtp_code || '—') + (s.enhanced_code ? '<small class="table-subtext">' + e(s.enhanced_code) + '</small>' : '') + '</td><td>' + (s.source_bounce_id ? '<a href="/bounce-records?q=' + encodeURIComponent(String(s.email_address)) + '">Bounce #' + Number(s.source_bounce_id) + '</a>' : '—') + '</td><td>' + e(s.suppressed_at || '—') + '</td><td>' + e(s.reinstated_at || '—') + '</td><td><span class="classification-pill ' + (s.is_active ? 'address' : 'neutral') + '">' + (s.is_active ? 'Active' : 'Reinstated') + '</span></td></tr>').join('') : '<tr><td colspan="7" class="records-empty">No suppression entries match this view.</td></tr>') +
        '</tbody></table></div></div><div class="records-pagination"><div>Showing <strong>' + (total ? offset + 1 : 0) + '–' + Math.min(offset + rows, total) + '</strong> of <strong>' + total.toLocaleString() + '</strong></div><nav>' +
        '<a class="records-page-link' + (current === 1 ? ' disabled' : '') + '" href="/suppression-list?' + new URLSearchParams({q,status,rows:String(rows),page:String(Math.max(1,current-1))}) + '">Previous</a><span class="records-page-link active">' + current + ' / ' + pages + '</span><a class="records-page-link' + (current === pages ? ' disabled' : '') + '" href="/suppression-list?' + new URLSearchParams({q,status,rows:String(rows),page:String(Math.min(pages,current+1))}) + '">Next</a></nav></div></section>' +
        '<p class="admin-readonly-note">Reinstatement remains unavailable here because production subscriber writes are disabled pending separate CTO authorisation. No subscriber records are modified by this page.</p><footer>Bounce · Internal administrative system</footer></main></div>';
      res.set('Cache-Control', 'no-store').type('html').send(layout('Suppression List', body));
    } catch (error) { next(error); }
  });

  router.get('/activity-logs', async (req, res, next) => {
    try {
      const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
      const rows = [25, 50, 100].includes(Number(req.query.rows)) ? Number(req.query.rows) : 50;
      const q = String(req.query.q || '').trim().slice(0, 120);
      const action = String(req.query.action || '').trim().slice(0, 100);
      const where = [], params = [];
      if (q) {
        where.push('(a.action LIKE ? OR a.ip_address LIKE ? OR u.email LIKE ? OR CAST(a.details AS CHAR) LIKE ?)');
        const term = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
        params.push(term, term, term, term);
      }
      if (action) { where.push('a.action = ?'); params.push(action); }
      const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
      const [[count]] = await db.execute('SELECT COUNT(*) AS total FROM audit_logs a LEFT JOIN admin_users u ON u.id=a.admin_user_id' + clause, params);
      const total = Number(count.total || 0);
      const pages = Math.max(1, Math.ceil(total / rows));
      const current = Math.min(page, pages);
      const offset = (current - 1) * rows;
      const [items] = await db.execute('SELECT a.id,a.admin_user_id,a.action,a.ip_address,a.user_agent,a.details,a.created_at,u.email AS admin_email FROM audit_logs a LEFT JOIN admin_users u ON u.id=a.admin_user_id' + clause + ' ORDER BY a.created_at DESC,a.id DESC LIMIT ? OFFSET ?', [...params, rows, offset]);
      const [actions] = await db.execute('SELECT DISTINCT action FROM audit_logs ORDER BY action LIMIT 100');
      const body = '<div class="app-shell" data-nav-path="/activity-logs"><main class="main settings-main admin-list-main"><header class="topbar settings-topbar"><div><p class="eyebrow">SYSTEM / AUDIT TRAIL</p><h1>Activity Logs</h1><p class="page-description">Administrator actions, authentication events and system processing audit entries.</p></div><div class="user-menu"><span>' + e(req.session.adminEmail || '') + '</span></div></header>' +
        '<section class="records-toolbar panel"><form class="records-search" method="get"><label class="records-search-box"><span>⌕</span><input type="search" name="q" value="' + e(q) + '" placeholder="Search action, administrator, IP or details"></label><input type="hidden" name="rows" value="' + rows + '"><input type="hidden" name="action" value="' + e(action) + '"><button class="button-primary" type="submit">Search</button><a class="button-secondary action-link" href="/activity-logs">Clear</a></form><form class="records-filters" method="get"><input type="hidden" name="q" value="' + e(q) + '"><label>Action<select name="action"><option value="">All actions</option>' + actions.map(a => '<option value="' + e(a.action) + '"' + (action === a.action ? ' selected' : '') + '>' + e(a.action) + '</option>').join('') + '</select></label><label>Show rows<select name="rows">' + [25,50,100].map(n => '<option value="' + n + '"' + (n === rows ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label><button class="button-secondary" type="submit">Apply</button></form></section>' +
        '<section class="records-table-section"><div class="records-table-heading"><div><h2>Audit events</h2><p>' + total.toLocaleString() + ' matching events · newest first</p></div></div><div class="panel table-panel"><div class="table-scroll"><table class="scan-table admin-data-table"><thead><tr><th>Timestamp</th><th>Action</th><th>Administrator</th><th>IP address</th><th>Details</th></tr></thead><tbody>' +
        (items.length ? items.map(a => { let details = a.details; if (typeof details === 'string') { try { details = JSON.parse(details); } catch (_) {} } const json = details && typeof details === 'object' ? JSON.stringify(details, null, 2) : String(details || '—'); return '<tr><td>' + e(a.created_at) + '</td><td><strong>' + e(a.action) + '</strong></td><td>' + e(a.admin_email || (a.admin_user_id ? 'Administrator #' + a.admin_user_id : 'System')) + '</td><td>' + e(a.ip_address || '—') + '</td><td><details class="audit-details"><summary>Inspect</summary><pre>' + e(json) + '</pre></details></td></tr>'; }).join('') : '<tr><td colspan="5" class="records-empty">No audit events match these filters.</td></tr>') +
        '</tbody></table></div></div><div class="records-pagination"><div>Showing <strong>' + (total ? offset + 1 : 0) + '–' + Math.min(offset + rows, total) + '</strong> of <strong>' + total.toLocaleString() + '</strong></div><nav><a class="records-page-link' + (current === 1 ? ' disabled' : '') + '" href="/activity-logs?' + new URLSearchParams({q,action,rows:String(rows),page:String(Math.max(1,current-1))}) + '">Previous</a><span class="records-page-link active">' + current + ' / ' + pages + '</span><a class="records-page-link' + (current === pages ? ' disabled' : '') + '" href="/activity-logs?' + new URLSearchParams({q,action,rows:String(rows),page:String(Math.min(pages,current+1))}) + '">Next</a></nav></div></section><footer>Bounce · Internal administrative system</footer></main></div>';
      res.set('Cache-Control', 'no-store').type('html').send(layout('Activity Logs', body));
    } catch (error) { next(error); }
  });

  return router;
}

module.exports = { createAdminPagesRouter };
