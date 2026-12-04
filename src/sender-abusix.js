'use strict';

const net = require('node:net');
const dns = require('node:dns/promises');

const ZONE = 'combined.mail.abusix.zone';

function reverseIpv4(ip) {
  if (net.isIP(ip) !== 4) throw new TypeError('Abusix initial adapter supports IPv4 addresses only.');
  return ip.split('.').reverse().join('.');
}

function buildAbusixQueryName(ip, apiKey) {
  const key = String(apiKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,256}$/.test(key)) throw new TypeError('Abusix DNSBL key is missing or invalid.');
  return reverseIpv4(ip) + '.' + key + '.' + ZONE;
}

function normalizeAbusixAnswer(records) {
  const answers = Array.isArray(records) ? records.map(String) : [];
  if (!answers.length) {
    return { status: 'clear', isListed: 0, summary: 'Abusix returned no listing for the combined IP zone.', evidence: { zone: ZONE, responseCodes: [] } };
  }
  return {
    status: 'listed',
    isListed: 1,
    summary: 'Abusix reported this IP in its combined mail blocklist.',
    evidence: { zone: ZONE, responseCodes: answers }
  };
}

function createAbusixLookup({ apiKey = process.env.ABUSIX_DNSBL_API_KEY, resolve4Impl = dns.resolve4 } = {}) {
  return async function lookupAbusixIp(ip) {
    if (!apiKey) return { status: 'unavailable', isListed: null, summary: 'Abusix DNSBL credentials are not configured.', evidence: { provider: 'Abusix' } };
    let queryName;
    try {
      queryName = buildAbusixQueryName(ip, apiKey);
      const records = await resolve4Impl(queryName);
      return { ...normalizeAbusixAnswer(records), provider: 'Abusix' };
    } catch (error) {
      if (error && ['ENOTFOUND', 'ENODATA', 'NXDOMAIN'].includes(error.code)) {
        return { ...normalizeAbusixAnswer([]), provider: 'Abusix' };
      }
      return {
        status: 'unknown',
        isListed: null,
        summary: 'Abusix DNSBL lookup was inconclusive; no clean result is asserted.',
        evidence: { provider: 'Abusix', zone: ZONE, errorCode: String(error?.code || 'DNS_ERROR') }
      };
    }
  };
}

module.exports = { ZONE, reverseIpv4, buildAbusixQueryName, normalizeAbusixAnswer, createAbusixLookup };
