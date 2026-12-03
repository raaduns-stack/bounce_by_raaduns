'use strict';
const assert = require('node:assert/strict');
const express = require('express');
const { createBounceRecordsRouter } = require('../src/bounce-records');

(async () => {
  const app = express();
  app.use((req, _res, next) => { req.session = { adminEmail: 'test@example.com' }; next(); });
  const record = {
    id: 1800, recipient_email: 'review@example.com', smtp_code: '550', enhanced_code: '5.1.1',
    classification: 'user_unknown', diagnostic: 'Recipient address rejected', parser_result: { action: 'failed' },
    classifier_result: { category: 'user_unknown', action: 'remove' }, suppression_eligible: 0,
    suppression_status: 'not_eligible', subscriber_id: null, subscriber_previous_status: null,
    suppression_checked_at: null, suppression_error: null, created_at: '2026-12-02 15:40:00',
    mailbox_name: 'Operations', mailbox_address: 'ops@example.com', message_id: '<bounce@example.com>',
    message_uid: 10652, uid_validity: 12345, scan_ids: '18,17'
  };
  const db = { execute: async (sql, params) => {
    if (sql.includes('WHERE b.id=?')) return [Number(params[0]) === 1800 ? [{ ...record }] : []];
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    if (sql.includes('SELECT b.id,b.recipient_email')) return [[{ id: 1800, recipient_email: 'review@example.com', smtp_code: '550', enhanced_code: '5.1.1', classification: 'user_unknown', suppression_eligible: 0, suppression_status: 'not_eligible', created_at: '2026-12-02 15:40:00', mailbox_name: 'Operations', latest_scan_id: 18, scan_count: 1 }]];
    if (sql.includes('SELECT id,name FROM bounce_inboxes')) return [[]];
    if (sql.includes('SELECT DISTINCT classification')) return [[]];
    if (sql.includes('SELECT DISTINCT suppression_status')) return [[]];
    throw new Error('Unexpected test SQL: ' + sql);
  }};
  const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  app.use('/bounce-records', createBounceRecordsRouter({ db, escapeHtml, layout: (_title, body) => '<!doctype html><html><body>' + body + '</body></html>' }));
  const server = await new Promise(resolve => { const s=app.listen(0,'127.0.0.1',()=>resolve(s)); });
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const page = await fetch(base + '/bounce-records?scanId=18');
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /id="record-modal"/);
    assert.match(html, /role="dialog"/);
    assert.match(html, /bounce-records\.js\?v=20261202-2/);
    assert.match(html, /data-record-id=/);
    assert.doesNotMatch(html, /record-detail-row/);

    const detail = await fetch(base + '/bounce-records/api/1800');
    const body = await detail.json();
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get('cache-control'), 'no-store');
    assert.deepEqual(body.scan_ids, [18, 17]);
    assert.equal(body.recipient_email, 'review@example.com');
    assert.equal(body.classifier_result.category, 'user_unknown');
    const missing = await fetch(base + '/bounce-records/api/999999');
    assert.equal(missing.status, 404);
  } finally {
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
  console.log('Bounce Records modal rendering and detail API tests passed.');
})().catch(error => { console.error(error); process.exitCode=1; });
