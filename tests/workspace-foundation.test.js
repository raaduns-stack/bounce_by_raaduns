'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const nav = require('../src/navigation');
for (const route of ['/sender','/sender/accounts','/sender/domains','/sender/health','/sender/blacklists','/sender/seeds','/sender/reports','/sender/integrations','/campaigns','/campaigns/manage','/campaigns/standard','/campaigns/query','/campaigns/n8n','/campaigns/recipients','/campaigns/activity']) {
  const html = nav.renderSidebar(route);
  assert.ok(html.includes('class="workspace-picker"'));
  assert.ok(html.includes('aria-label="Choose workspace"'));
  assert.ok(html.includes('YOUR WORKSPACES'));
  assert.ok(html.includes('href="/dashboard"'));
  assert.ok(html.includes('href="/sender"'));
  assert.ok(html.includes('href="/campaigns"'));
}
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
assert.ok(server.includes('app.get(senderWorkspacePaths, requireAuth'));
assert.ok(server.includes("app.use('/campaigns', createCampaignRouter"));
assert.ok(server.includes('FROM sender_accounts'));
const migration = fs.readFileSync(path.join(root, 'migrations', '009_sender_management.sql'), 'utf8');
for (const table of ['sender_accounts','sender_credentials','sender_domains','sender_ip_addresses','sender_seed_mailboxes','sender_integrations','sender_health_checks','sender_blacklist_checks','sender_health_reports']) {
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS ' + table), table + ' missing from migration');
}
assert.ok(!migration.includes('bounce_inboxes'));
assert.ok(!migration.includes('bounce_logs'));
console.log('Sender/Campaign workspace foundation tests passed.');
