'use strict';
const assert = require('node:assert/strict');
const { extractSenderDomain, syncSenderDomain, discoverSmtpEndpointAddresses, syncDiscoveredSmtpEndpoints } = require('../src/sender-infrastructure');

assert.equal(extractSenderDomain(' Info@Example.COM '), 'example.com');
assert.equal(extractSenderDomain('person@xn--bcher-kva.example'), 'xn--bcher-kva.example');
assert.throws(() => extractSenderDomain('invalid-address'));
assert.throws(() => extractSenderDomain('person@-bad.example'));

(async () => {
  const statements=[];
  const connection={async execute(sql,params){statements.push({sql,params});if(sql.startsWith('SELECT id FROM sender_domains'))return [[{id:21}]];return [{affectedRows:1}];}};
  const linked=await syncSenderDomain(connection,{id:7,sender_email:'one@Example.test'});
  assert.deepEqual(linked,{domainId:21,domain:'example.test'});
  assert.ok(statements.some(x=>x.sql.includes('INSERT IGNORE INTO sender_domains')));
  assert.ok(statements.some(x=>x.sql.includes('DELETE FROM sender_domain_accounts')));
  assert.ok(statements.some(x=>x.sql.includes('INSERT IGNORE INTO sender_domain_accounts')));

  const resolver={async lookup(host,options){assert.equal(host,'smtp.example.test');assert.equal(options.all,true);return [{address:'192.0.2.10',family:4},{address:'2001:db8::10',family:6},{address:'192.0.2.10',family:4}];}};
  assert.deepEqual(await discoverSmtpEndpointAddresses('smtp.example.test',resolver),['192.0.2.10','2001:db8::10']);
  assert.deepEqual(await discoverSmtpEndpointAddresses('',resolver),[]);
  assert.deepEqual(await discoverSmtpEndpointAddresses('smtp.example.test',{async lookup(){throw new Error('NXDOMAIN')}}),[]);
  assert.deepEqual(await discoverSmtpEndpointAddresses('192.0.2.55',resolver),['192.0.2.55']);

  const ipStatements=[];
  const ipConnection={async execute(sql,params){ipStatements.push({sql,params});return [{affectedRows:1}];}};
  await syncDiscoveredSmtpEndpoints(ipConnection,7,21,'smtp.example.test',['192.0.2.10','invalid','2001:db8::10']);
  assert.ok(ipStatements[0].sql.includes("ip_type='discovered'"));
  assert.equal(ipStatements.filter(x=>x.sql.includes('INSERT IGNORE INTO sender_ip_addresses')).length,2);
  assert.ok(ipStatements.filter(x=>x.sql.includes('INSERT IGNORE INTO sender_ip_addresses')).every(x=>String(x.params[3]).includes('not confirmed as outbound source IP')));
  console.log('Sender infrastructure tests passed: automatic domain derivation, one-to-many association, SMTP endpoint DNS candidates and safe unknown handling.');
})().catch(error=>{console.error(error);process.exitCode=1;});
