'use strict';
const assert = require('node:assert/strict');
const { renderSidebar, WORKSPACES, workspaceForPath } = require('../src/navigation');

assert.equal(WORKSPACES.length, 3);
assert.deepEqual(WORKSPACES.map(item => item.id), ['bounce', 'sender', 'campaigns']);

const pathSets = {
  bounce: ['/dashboard','/mailboxes','/bounce-records','/scan-history','/suppression-list','/activity-logs','/log-retention','/settings/subscriber-database'],
  sender: ['/sender','/sender/accounts','/sender/domains','/sender/health','/sender/blacklists','/sender/seeds','/sender/reports','/sender/integrations'],
  campaigns: ['/campaigns','/campaigns/manage','/campaigns/recipients','/campaigns/standard','/campaigns/query','/campaigns/n8n','/campaigns/activity']
};
for (const [workspaceId, paths] of Object.entries(pathSets)) {
  for (const path of paths) {
    const html = renderSidebar(path);
    assert.ok(html.includes('href="' + path + '" class="active"'), path + ' active route missing');
    for (const expected of paths) assert.ok(html.includes('href="' + expected + '"'), path + ' missing ' + expected);
    for (const item of WORKSPACES) assert.ok(html.includes('href="' + item.href + '"'), path + ' missing workspace ' + item.id);
    assert.ok(html.includes('class="workspace-picker"'), path + ' workspace selector missing');
    assert.ok(html.includes('aria-label="Choose workspace"'), path + ' selector accessibility missing');
    assert.ok(html.includes('class="workspace-picker-menu"'), path + ' workspace choices missing');
    assert.ok(!html.includes('href="#"'), path + ' contains a dead navigation link');
    assert.equal(workspaceForPath(path).id, workspaceId);
  }
}
assert.ok(renderSidebar('/scan-history/123').includes('href="/scan-history" class="active"'));
assert.ok(renderSidebar('/campaigns/17').includes('href="/campaigns/manage" class="active"'));
assert.ok(renderSidebar('/campaigns/new').includes('href="/campaigns/manage" class="active"'));
assert.ok(renderSidebar('/settings/subscriber-database').includes('Bounce Management'));
console.log('Central workspace registry and navigation tests passed.');
