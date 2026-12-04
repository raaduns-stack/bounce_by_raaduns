'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const { domainToASCII } = require('node:url');

function extractSenderDomain(email) {
  const value = String(email || '').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) throw new Error('Sender email address has no valid domain.');
  const domain = domainToASCII(value.slice(at + 1).replace(/\.$/, ''));
  if (!domain || domain.length > 253 || !domain.includes('.') || domain.split('.').some(label => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) throw new Error('Sender email address has an invalid domain.');
  return domain;
}

async function syncSenderDomain(connection, account) {
  const domain = extractSenderDomain(account.sender_email);
  await connection.execute("INSERT IGNORE INTO sender_domains (domain,verification_status) VALUES (?,'unknown')", [domain]);
  const [rows] = await connection.execute('SELECT id FROM sender_domains WHERE domain=? LIMIT 1', [domain]);
  if (!rows.length) throw new Error('Unable to resolve the sender domain registry record.');
  const domainId = Number(rows[0].id);
  await connection.execute('DELETE FROM sender_domain_accounts WHERE sender_account_id=? AND domain_id<>?', [account.id, domainId]);
  await connection.execute('INSERT IGNORE INTO sender_domain_accounts (domain_id,sender_account_id) VALUES (?,?)', [domainId, account.id]);
  return { domainId, domain };
}

async function discoverSmtpEndpointAddresses(host, resolver = dns) {
  const hostname = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!hostname) return [];
  if (net.isIP(hostname)) return [hostname];
  if (hostname.length > 255 || /[\s/]/.test(hostname)) return [];
  try {
    const results = await resolver.lookup(hostname, { all: true, verbatim: true });
    return [...new Set(results.filter(item => net.isIP(item.address)).map(item => item.address))].sort();
  } catch {
    return [];
  }
}

async function syncDiscoveredSmtpEndpoints(connection, accountId, domainId, host, addresses) {
  await connection.execute("DELETE FROM sender_ip_addresses WHERE sender_account_id=? AND ip_type='discovered'", [accountId]);
  const hostname = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  for (const address of [...new Set(addresses || [])]) {
    if (!net.isIP(address)) continue;
    await connection.execute(
      "INSERT IGNORE INTO sender_ip_addresses (ip_address,sender_account_id,domain_id,ip_type,verification_status,notes) VALUES (?,?,?,'discovered','unknown',?)",
      [address, accountId, domainId, 'DNS-resolved SMTP endpoint candidate for ' + hostname + '; not confirmed as outbound source IP.']
    );
  }
  return (addresses || []).length;
}

module.exports = { extractSenderDomain, syncSenderDomain, discoverSmtpEndpointAddresses, syncDiscoveredSmtpEndpoints };
