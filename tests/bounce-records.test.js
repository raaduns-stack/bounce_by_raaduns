'use strict';
const assert = require('node:assert/strict');
const { parseOptions, buildWhere } = require('../src/bounce-records');

const defaults = parseOptions({});
assert.equal(defaults.page, 1);
assert.equal(defaults.rows, 50);
assert.equal(defaults.sort, 'detected');
assert.equal(defaults.dir, 'DESC');
assert.equal(defaults.density, 'compact');

const bounded = parseOptions({page:'-4',rows:'999',sort:'id; DROP TABLE',dir:'sideways',q:'  recipient@example.com  ',scanId:'17',density:'comfortable'});
assert.equal(bounded.page, 1);
assert.equal(bounded.rows, 50);
assert.equal(bounded.sort, 'detected');
assert.equal(bounded.dir, 'DESC');
assert.equal(bounded.q, 'recipient@example.com');
assert.equal(bounded.scanId, 17);
assert.equal(bounded.density, 'comfortable');
assert.equal(parseOptions({scanId:'13junk'}).scanId, 0);
assert.equal(parseOptions({page:'2abc'}).page, 1);

const filtered = parseOptions({q:'a%_b',mailbox:'2',classification:'user_unknown',suppression:'dry_run_eligible',dateFrom:'2026-12-01',dateTo:'2026-12-02',scanId:'13'});
const where = buildWhere(filtered);
assert.match(where.sql, /EXISTS \(SELECT 1 FROM bounce_scan_records/);
assert.match(where.sql, /DATE_ADD/);
assert.equal(where.params.length, 12);
assert.equal(where.params[0], '%a\\%\\_b%');
assert.equal(where.params.at(-1), 13);

assert.throws(() => buildWhere(parseOptions({mailbox:'2 OR 1=1'})), /Invalid mailbox filter/);
console.log('Bounce Records query and pagination tests passed.');
