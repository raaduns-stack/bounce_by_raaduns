'use strict';

const { createAbusixLookup } = require('./sender-abusix');
const { normalizeMxToolboxResult } = require('./sender-blacklist-router');

async function getMxToolboxQuota(fetchImpl, apiKey) {
  if (!apiKey) return { available: false, reason: 'API key not configured.' };
  try {
    const response = await fetchImpl('https://api.mxtoolbox.com/api/v1/Usage', {
      headers: { Authorization: apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return { available: false, reason: 'Usage endpoint returned HTTP ' + response.status + '.' };
    const usage = await response.json();
    const requests = Number(usage.NetworkRequests);
    const maximum = Number(usage.NetworkMax);
    if (!Number.isFinite(requests) || !Number.isFinite(maximum)) {
      return { available: false, reason: 'Network quota was not reported by MxToolbox.' };
    }
    return { available: maximum > requests, requests, maximum, reason: maximum > requests ? null : 'MxToolbox network lookup quota is exhausted.' };
  } catch (error) {
    return { available: false, reason: 'Unable to verify MxToolbox network quota: ' + String(error.code || 'provider error') };
  }
}

async function saveResult(db, ip, source, result, trigger) {
  const evidence = JSON.stringify({
    provider: source,
    trigger,
    summary: result.summary,
    details: result.evidence || {},
    checkedAt: new Date().toISOString()
  });
  const [health] = await db.execute(
    "INSERT INTO sender_health_checks (sender_account_id,domain_id,ip_address_id,check_type,status,summary,evidence,started_at,finished_at) VALUES (?,?,?,'blacklist',?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())",
    [ip.sender_account_id || null, ip.domain_id || null, ip.id, result.status, result.summary, evidence]
  );
  await db.execute(
    "INSERT INTO sender_blacklist_checks (health_check_id,asset_type,asset_value,source_name,source_status,is_listed,checked_at,evidence) VALUES (?,'ip',?,?,?,?,UTC_TIMESTAMP(),?)",
    [health.insertId, ip.ip_address, source, result.status, result.isListed, evidence]
  );
  return { ip: ip.ip_address, source, status: result.status };
}

async function runDailySenderReputation({ db, fetchImpl = global.fetch, abusixLookup = createAbusixLookup(), logger = console, trigger = 'daily_schedule' }) {
  const [ips] = await db.execute(
    "SELECT id,ip_address,sender_account_id,domain_id FROM sender_ip_addresses WHERE verification_status='verified' ORDER BY ip_address,id"
  );
  const results = [];
  const abusixEnabled = Boolean(process.env.ABUSIX_DNSBL_API_KEY);
  const mxKey = process.env.MXTOOLBOX_API_KEY || '';
  const mxQuota = await getMxToolboxQuota(fetchImpl, mxKey);
  for (const ip of ips) {
    if (abusixEnabled) {
      try {
        const result = await abusixLookup(ip.ip_address);
        results.push(await saveResult(db, ip, 'Abusix', result, trigger));
      } catch (error) {
        const result = { status: 'unknown', isListed: null, summary: 'Abusix lookup failed; no clean result is asserted.', evidence: { errorCode: String(error.code || 'LOOKUP_ERROR') } };
        results.push(await saveResult(db, ip, 'Abusix', result, trigger));
      }
    } else {
      results.push(await saveResult(db, ip, 'Abusix', { status: 'unavailable', isListed: null, summary: 'Abusix credentials are not configured.', evidence: { reason: 'missing_credentials' } }, trigger));
    }
    if (mxQuota.available) {
      try {
        const response = await fetchImpl('https://api.mxtoolbox.com/api/v1/lookup/blacklist/' + encodeURIComponent(ip.ip_address), {
          headers: { Authorization: mxKey, Accept: 'application/json' },
          signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw Object.assign(new Error('MxToolbox HTTP ' + response.status), { code: 'HTTP_' + response.status });
        const payload = await response.json();
        const normalized = normalizeMxToolboxResult(payload);
        results.push(await saveResult(db, ip, 'MxToolbox', { ...normalized, evidence: { ...normalized.evidence, uid: payload.UID || null } }, trigger));
      } catch (error) {
        results.push(await saveResult(db, ip, 'MxToolbox', { status: 'unknown', isListed: null, summary: 'MxToolbox lookup failed; no clean result is asserted.', evidence: { errorCode: String(error.code || 'LOOKUP_ERROR') } }, trigger));
      }
    } else {
      results.push(await saveResult(db, ip, 'MxToolbox', { status: 'unavailable', isListed: null, summary: mxQuota.reason || 'MxToolbox network lookup is unavailable.', evidence: { reason: 'network_quota_unavailable', requests: mxQuota.requests ?? null, maximum: mxQuota.maximum ?? null } }, trigger));
    }
  }
  logger.info('[sender-reputation]', JSON.stringify({ trigger, eligibleIps: ips.length, providerChecks: results.length, mxToolboxQuota: mxQuota }));
  return { eligibleIps: ips.length, results, mxToolboxQuota: mxQuota };
}

module.exports = { getMxToolboxQuota, runDailySenderReputation };
