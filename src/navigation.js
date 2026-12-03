'use strict';

// Add future platform workspaces here. Each workspace owns its route groups;
// the selector and sidebar are rendered from this registry without fixed tabs.
const WORKSPACES = [
  {
    id: 'bounce', label: 'Bounce Management', shortLabel: 'Bounce', description: 'Inbound bounce monitoring and suppression',
    href: '/dashboard', brandMark: 'B', footer: 'Inbound operations',
    groups: [
      { section: 'WORKSPACE', links: [['/dashboard','Overview'], ['/mailboxes','Mailboxes'], ['/bounce-records','Bounce Records'], ['/scan-history','Scan History']] },
      { section: 'CONTROLS', links: [['/suppression-list','Suppression List'], ['/activity-logs','Activity Logs'], ['/log-retention','Log Retention']] },
      { section: 'SETTINGS', links: [['/settings/subscriber-database','Subscriber Database']] }
    ]
  },
  {
    id: 'sender', label: 'Sender Management', shortLabel: 'Sender', description: 'Outbound sender configuration and health',
    href: '/sender', brandMark: 'S', footer: 'Sender health workspace',
    groups: [
      { section: 'SENDER MANAGEMENT', links: [
        ['/sender','Overview'], ['/sender/accounts','Sender Accounts'], ['/sender/domains','Domains & IPs'],
        ['/sender/health','Health Checks'], ['/sender/blacklists','Blacklist Monitoring'],
        ['/sender/seeds','Seed Mailboxes'], ['/sender/reports','Reports'], ['/sender/integrations','Integrations']
      ] }
    ]
  },
  {
    id: 'campaigns', label: 'Campaign Management', shortLabel: 'Campaigns', description: 'Audience configuration and workflow orchestration',
    href: '/campaigns', brandMark: 'C', footer: 'Campaign workspace · non-sending mode',
    groups: [
      { section: 'WORKSPACE', links: [['/campaigns','Overview'], ['/campaigns/manage','Campaigns'], ['/campaigns/recipients','Recipient Ledger']] },
      { section: 'AUDIENCE CONFIGURATION', links: [['/campaigns/standard','Standard Configuration'], ['/campaigns/query','Query Mode']] },
      { section: 'WORKFLOW ORCHESTRATION', links: [['/campaigns/n8n','Advanced n8n Integration'], ['/campaigns/activity','Activity / Audit']] }
    ]
  }
];

function workspaceForPath(path) {
  return WORKSPACES.find(item => item.id !== 'bounce' && path.startsWith(item.href)) || WORKSPACES[0];
}

function activePathFor(path) {
  if (path.startsWith('/scan-history/')) return '/scan-history';
  if (path.startsWith('/settings/')) return '/settings/subscriber-database';
  const campaignChild = path.slice('/campaigns/'.length);
  if (path.startsWith('/campaigns/') && (/^[0-9]+$/.test(campaignChild) || campaignChild === 'new')) return '/campaigns/manage';
  return path;
}

function renderSidebar(currentPath) {
  const path = String(currentPath || '/dashboard');
  const workspace = workspaceForPath(path);
  const activePath = activePathFor(path);
  const pickerItems = WORKSPACES.map(item => {
    const selected = item.id === workspace.id;
    return '<a class="workspace-option' + (selected ? ' active' : '') + '" href="' + item.href + '"' +
      (selected ? ' aria-current="page"' : '') + '><span class="workspace-option-mark">' + item.brandMark + '</span>' +
      '<span class="workspace-option-copy"><strong>' + item.label + '</strong><small>' + item.description + '</small></span>' +
      (selected ? '<span class="workspace-option-check" aria-hidden="true">✓</span>' : '') + '</a>';
  }).join('');
  const groups = workspace.groups.map(group => '<div class="nav-section">' + group.section + '</div>' +
    group.links.map(([href, label]) => '<a href="' + href + '"' +
      (activePath === href ? ' class="active" aria-current="page"' : '') + '>' +
      '<span class="nav-indicator" aria-hidden="true"></span><span>' + label + '</span></a>').join('')).join('');

  return '<aside class="sidebar"><a class="brand brand-link" href="/dashboard"><span class="brand-mark small">B</span>' +
    '<span>Bounce Platform<small>RAADUNS OPERATIONS</small></span></a>' +
    '<details class="workspace-picker"><summary aria-label="Choose workspace"><span class="workspace-picker-label">CURRENT WORKSPACE</span>' +
    '<span class="workspace-picker-current"><span class="workspace-picker-mark">' + workspace.brandMark + '</span>' +
    '<span class="workspace-picker-name">' + workspace.label + '</span><span class="workspace-picker-chevron" aria-hidden="true"></span></span>' +
    '<span class="workspace-picker-hint">Switch workspace</span></summary><div class="workspace-picker-menu" aria-label="Available workspaces">' +
    '<div class="workspace-picker-menu-title">YOUR WORKSPACES</div>' + pickerItems + '</div></details>' +
    '<nav aria-label="' + workspace.label + ' navigation">' + groups + '</nav>' +
    '<div class="sidebar-bottom"><span class="sidebar-status-dot"></span>' + workspace.footer + '</div></aside>';
}

module.exports = { renderSidebar, WORKSPACES, workspaceForPath, activePathFor };
