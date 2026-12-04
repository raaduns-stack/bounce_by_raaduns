'use strict';

const { checkSpf, checkDmarc, checkDkim } = require('./sender-dns');
const { discoverSmtpEndpointAddresses, syncDiscoveredSmtpEndpoints } = require('./sender-infrastructure');

async function discoverSenderDomain(db, domainId, resolver, options = {}) {
  const trigger = options.trigger || 'sender_account_saved';
  const [domains] = await db.execute('SELECT id,domain FROM sender_domains WHERE id=? LIMIT 1', [domainId]);
  if (!domains.length) return { skipped: true, reason: 'domain_not_found' };
  const domain = domains[0].domain;
  const [selectors] = await db.execute('SELECT id,selector,provider_name FROM sender_domain_dkim_selectors WHERE domain_id=? ORDER BY id', [domainId]);
  const [accounts] = await db.execute('SELECT a.id,a.host,a.transport_type FROM sender_domain_accounts da JOIN sender_accounts a ON a.id=da.sender_account_id WHERE da.domain_id=?', [domainId]);
  const [spf, dmarc] = await Promise.all([checkSpf(domain, resolver), checkDmarc(domain, resolver)]);
  const selectorResults = await Promise.all(selectors.map(async selector => ({ selector, result: await checkDkim(domain, selector.selector, resolver) })));
  const evidence = { domain, discoveredAt: new Date().toISOString(), trigger, checks: [spf, ...selectorResults.map(item => item.result), dmarc], limitations: ['DNS publication and structural checks only; does not prove message signing, alignment, outbound source IP or inbox placement.'] };
  const failed = evidence.checks.some(item => item.status === 'fail');
  const unknown = evidence.checks.some(item => item.status === 'unknown');
  const overall = failed ? 'fail' : unknown ? 'unknown' : evidence.checks.every(item => item.status === 'pass') ? 'pass' : 'warning';
  evidence.status = overall;
  await db.execute('UPDATE sender_domains SET dns_evidence=? WHERE id=?', [JSON.stringify(evidence), domainId]);
  await db.execute("INSERT INTO sender_health_checks (sender_account_id,domain_id,selector_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (NULL,?,NULL,'dns_discovery',?,?,?,NOW(),NOW())", [domainId, overall, 'Automatic domain DNS discovery completed.', JSON.stringify(evidence)]);
  for (const item of selectorResults) {
    await db.execute('UPDATE sender_domain_dkim_selectors SET status=?,last_checked_at=NOW(),last_evidence=? WHERE id=?', [item.result.status, JSON.stringify({ ...item.result, checkedAt: evidence.discoveredAt, trigger }), item.selector.id]);
    await db.execute("INSERT INTO sender_health_checks (sender_account_id,domain_id,selector_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (NULL,?,?,'dns_authentication',?,?,?,NOW(),NOW())", [domainId, item.selector.id, item.result.status, item.result.summary, JSON.stringify(item.result)]);
  }
  const endpointSummary = [];
  for (const account of accounts) {
    if (account.transport_type !== 'smtp' || !account.host) continue;
    const addresses = await discoverSmtpEndpointAddresses(account.host, resolver);
    await syncDiscoveredSmtpEndpoints(db, account.id, domainId, account.host, addresses);
    endpointSummary.push({ senderAccountId: Number(account.id), hostname: account.host, candidateCount: addresses.length });
  }
  return { domainId: Number(domainId), domain, status: overall, selectorsChecked: selectorResults.length, endpointSummary, evidence };
}

module.exports = { discoverSenderDomain };
