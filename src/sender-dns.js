'use strict';

const dns = require('node:dns').promises;

function classifyDnsError(error) {
  if (error && ['ENODATA', 'NXDOMAIN'].includes(error.code)) return 'missing';
  return 'unknown';
}

async function readTxt(name, resolver = dns) {
  try {
    const records = await resolver.resolveTxt(name);
    return { state: records.length ? 'found' : 'missing', records: records.map(parts => parts.join('')) };
  } catch (error) {
    return { state: classifyDnsError(error), records: [], errorCode: error && error.code ? String(error.code) : 'DNS_ERROR' };
  }
}

function parseTags(record) {
  const tags = {};
  for (const part of String(record || '').split(';')) {
    const item = part.trim();
    if (!item) continue;
    const index = item.indexOf('=');
    if (index < 1) continue;
    const key = item.slice(0, index).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(tags, key)) tags[key] = null;
    else tags[key] = item.slice(index + 1).trim();
  }
  return tags;
}

async function checkSpf(domain, resolver) {
  const lookup = await readTxt(domain, resolver);
  if (lookup.state !== 'found') return { type: 'SPF', status: lookup.state, name: domain, records: [], errorCode: lookup.errorCode || null, summary: lookup.state === 'missing' ? 'No SPF TXT record found.' : 'SPF DNS lookup could not be completed.' };
  const spf = lookup.records.filter(value => /^v=spf1(?:\s|$)/i.test(value.trim()));
  if (!spf.length) return { type: 'SPF', status: 'missing', name: domain, records: [], summary: 'No SPF policy is published.' };
  if (spf.length > 1) return { type: 'SPF', status: 'fail', name: domain, records: spf, summary: 'Multiple SPF records found; receivers may treat the policy as invalid.' };
  return { type: 'SPF', status: 'pass', name: domain, records: spf, summary: 'One SPF policy is published.' };
}

async function checkDmarc(domain, resolver) {
  const name = '_dmarc.' + domain;
  const lookup = await readTxt(name, resolver);
  if (lookup.state !== 'found') return { type: 'DMARC', status: lookup.state, name, records: [], errorCode: lookup.errorCode || null, summary: lookup.state === 'missing' ? 'No DMARC TXT record found.' : 'DMARC DNS lookup could not be completed.' };
  const records = lookup.records.filter(value => /^v=DMARC1(?:\s*;|$)/i.test(value.trim()));
  if (!records.length) return { type: 'DMARC', status: 'missing', name, records: [], summary: 'No DMARC policy record found.' };
  if (records.length > 1) return { type: 'DMARC', status: 'fail', name, records, summary: 'Multiple DMARC policy records found.' };
  const tags = parseTags(records[0]);
  const policy = String(tags.p || '').toLowerCase();
  if (tags.v === null || tags.p === null || !['none', 'quarantine', 'reject'].includes(policy)) return { type: 'DMARC', status: 'fail', name, records, summary: 'DMARC record contains duplicate or invalid required tags.' };
  if (tags.v && tags.v.toUpperCase() !== 'DMARC1') return { type: 'DMARC', status: 'fail', name, records, summary: 'Unsupported DMARC version.' };
  return { type: 'DMARC', status: 'pass', name, records, policy, summary: 'DMARC policy published: p=' + policy + '.' };
}

async function checkDkim(domain, selector, resolver) {
  const name = selector + '._domainkey.' + domain;
  let lookup = await readTxt(name, resolver);
  let cnameTarget = null;
  if (lookup.state === 'missing' && typeof resolver.resolveCname === 'function') {
    try {
      const aliases = await resolver.resolveCname(name);
      if (aliases && aliases.length) {
        cnameTarget = aliases[0].replace(/\.$/, '');
        lookup = await readTxt(cnameTarget, resolver);
      }
    } catch (error) {
      const state = classifyDnsError(error);
      if (state === 'unknown') return { type: 'DKIM', status: 'unknown', name, cnameTarget: null, records: [], errorCode: error.code || 'DNS_ERROR', summary: 'DKIM TXT/CNAME lookup could not be completed.' };
    }
  }
  if (lookup.state !== 'found') return { type: 'DKIM', status: lookup.state, name, cnameTarget, records: [], errorCode: lookup.errorCode || null, summary: lookup.state === 'missing' ? 'No DKIM TXT record found for selector ' + selector + '.' : 'DKIM DNS lookup could not be completed.' };
  const records = lookup.records.filter(value => /(?:^|;)\s*p\s*=/i.test(value));
  if (records.length !== 1) return { type: 'DKIM', status: 'fail', name, cnameTarget, records, summary: records.length ? 'Multiple DKIM key records found for this selector.' : 'DKIM record does not contain a public-key tag.' };
  const tags = parseTags(records[0]);
  if (tags.p === null || !Object.prototype.hasOwnProperty.call(tags, 'p')) return { type: 'DKIM', status: 'fail', name, cnameTarget, records, summary: 'DKIM record contains duplicate or missing public-key tags.' };
  if (!tags.p) return { type: 'DKIM', status: 'fail', name, cnameTarget, records, summary: 'DKIM key is revoked (empty p= tag).' };
  if (tags.v && tags.v.toUpperCase() !== 'DKIM1') return { type: 'DKIM', status: 'fail', name, cnameTarget, records, summary: 'Unsupported DKIM key version.' };
  return { type: 'DKIM', status: 'pass', name, cnameTarget, records, keyType: tags.k || 'rsa-unspecified', summary: 'DKIM public-key record found for selector ' + selector + '.' };
}

async function checkDnsAuthentication(domain, selector, resolver = dns) {
  const checks = await Promise.all([checkSpf(domain, resolver), checkDmarc(domain, resolver), checkDkim(domain, selector, resolver)]);
  const statuses = checks.map(check => check.status);
  const status = statuses.includes('fail') ? 'fail' : statuses.includes('unknown') ? 'unknown' : statuses.every(value => value === 'pass') ? 'pass' : 'warning';
  return {
    domain,
    selector,
    status,
    summary: status === 'pass' ? 'SPF, DKIM and DMARC records were found and passed structural checks.' : status === 'fail' ? 'One or more published authentication records are invalid.' : status === 'unknown' ? 'One or more DNS lookups could not be completed; no pass is assumed.' : 'One or more authentication records are missing.',
    checks,
    checkedAt: new Date().toISOString(),
    limitations: ['DNS publication and basic record structure only; this does not prove sender authorization, key ownership, message signing, SPF/DKIM alignment or inbox placement.']
  };
}

module.exports = { checkDnsAuthentication, checkSpf, checkDkim, checkDmarc, parseTags, classifyDnsError };
