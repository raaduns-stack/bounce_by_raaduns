'use strict';
const BATCH_SIZE = 100;
function selectBatchUids(allUids, lastUid, batchSize = BATCH_SIZE, retryUids = []) {
  const retries = retryUids.map(Number).filter(Number.isSafeInteger);
  const newer = allUids.map(Number).filter(uid => Number.isSafeInteger(uid) && uid > Number(lastUid));
  return [...new Set([...retries, ...newer])].sort((a, b) => a - b).slice(0, batchSize);
}
function isNewInsert(result) {
  return Number(result && result.affectedRows) === 1;
}

module.exports = { BATCH_SIZE, selectBatchUids, isNewInsert };
