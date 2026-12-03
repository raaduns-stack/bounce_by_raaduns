'use strict';
const assert = require('node:assert/strict');
const { selectBatchUids, BATCH_SIZE, isNewInsert } = require('../src/imap-batch');

assert.equal(BATCH_SIZE, 100);
assert.deepEqual(selectBatchUids([1,2,3,4,5], 2, 3), [3,4,5]);
assert.deepEqual(selectBatchUids([1,2,3,4,5], 3, 2, [1,2]), [1,2]);
assert.deepEqual(selectBatchUids([1,2,3,4,5], 3, 3, [2,4]), [2,4,5]);
assert.deepEqual(selectBatchUids([1,2,2,3,4], 0, 100), [1,2,3,4]);
assert.deepEqual(selectBatchUids([1,2,3], 3, 100), []);
assert.deepEqual(selectBatchUids([101,102,103], 100, 2), [101,102]);
console.log('IMAP scanner batch selection tests passed.');

assert.equal(isNewInsert({ affectedRows: 1, insertId: 42 }), true);
assert.equal(isNewInsert({ affectedRows: 0, insertId: 0 }), false);
assert.equal(isNewInsert({ affectedRows: 2, insertId: 42 }), false);
assert.equal(isNewInsert(null), false);
console.log('IMAP scanner duplicate-bounce regression tests passed.');
