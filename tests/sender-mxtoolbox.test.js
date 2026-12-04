'use strict';
const assert=require('node:assert/strict');
const {normalizeMxToolboxResult}=require('../src/sender-blacklist-router');
assert.equal(normalizeMxToolboxResult({Failed:[{Name:'Listed'}],Passed:[]}).status,'listed');
assert.equal(normalizeMxToolboxResult({Failed:[],Passed:[{Name:'Not listed'}],Timeouts:[]}).status,'clear');
assert.equal(normalizeMxToolboxResult({Failed:[],Passed:[],Timeouts:[{Name:'Timeout'}]}).status,'unknown');
assert.equal(normalizeMxToolboxResult({}).isListed,null);
console.log('sender MxToolbox result tests passed');
