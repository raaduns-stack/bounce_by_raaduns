'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { createAdminPagesRouter } = require('../src/admin-pages');
const { renderSidebar } = require('../src/navigation');

const db = {
  async execute(sql) {
    if (sql.startsWith('SELECT COUNT(*)')) return [[{ total: 0 }]];
    if (sql.startsWith('SELECT DISTINCT action')) return [[]];
    if (sql.startsWith('SELECT s.id')) return [[]];
    if (sql.startsWith('SELECT a.id')) return [[]];
    throw new Error('Unexpected SQL in admin page test: ' + sql);
  }
};
const app = express();
app.use((req, res, next) => { req.session = { adminEmail: 'test@example.invalid' }; next(); });
const layout = (title, body) => {
  const path = (body.match(/data-nav-path="([^"]+)"/) || [])[1] || '/dashboard';
  return body.replace(/(<div\b[^>]*class="app-shell"[^>]*>)/, '$1' + renderSidebar(path));
};
app.use(createAdminPagesRouter({ db, escapeHtml: value => String(value).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])), layout, requireAuth: (req,res,next) => next() }));

(async () => {
  const server = app.listen(0);
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const [path, active] of [['/suppression-list','/suppression-list'],['/activity-logs','/activity-logs']]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes('class="sidebar"'), path + ' missing shared sidebar');
      assert.ok(html.includes('href="' + active + '" class="active"'), path + ' missing active nav state');
      assert.ok(!html.includes('href="#"'), path + ' contains placeholder navigation');
    }
    console.log('Suppression List and Activity Logs route rendering tests passed.');
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
