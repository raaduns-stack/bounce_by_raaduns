'use strict';
const assert = require('node:assert/strict');
const { validatePolicy } = require('../src/log-retention');

const valid = { name:'Older bounce logs', age_value:'90', age_unit:'day', capture_status:'captured', mailbox_ids:['1','2','2'] };
const result = validatePolicy(valid);
assert.equal(result.ageValue,90);
assert.deepEqual(result.mailboxIds,[1,2]);
assert.equal(result.scopeAllMailboxes,false);
const futureScope = validatePolicy({...valid,mailbox_ids:[],scope_all_mailboxes:'1'});
assert.equal(futureScope.scopeAllMailboxes,true);
assert.deepEqual(futureScope.mailboxIds,[]);
for (const patch of [{age_unit:'hour'},{age_value:'0'},{capture_status:'unknown'},{mailbox_ids:[],scope_all_mailboxes:'0'}]) {
  assert.throws(() => validatePolicy({...valid,...patch}));
}
console.log('Log retention policy validation tests passed.');
