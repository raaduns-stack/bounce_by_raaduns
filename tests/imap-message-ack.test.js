'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

async function runScenario({ isBounce = false, failFlag = false, failAudit = false, retry = false } = {}) {
  const events = [];
  let processingStatus = null;
  let bounceLogInsertCount = 0;
  let classifiedAuditCount = 0;
  let scanRecordKeys = new Set();
  let flagCalls = [];
  let currentFlagFailure = failFlag;

  const db = {
    async execute(sql, params = []) {
      if (sql.startsWith('INSERT IGNORE INTO bounce_processing')) {
        events.push('processing-insert');
        if (processingStatus === null) {
          processingStatus = 'pending';
          return [{ insertId: 11, affectedRows: 1 }];
        }
        return [{ insertId: 0, affectedRows: 0 }];
      }
      if (sql.startsWith('SELECT id, processing_status FROM bounce_processing')) {
        events.push('processing-select');
        return [[{ id: 11, processing_status: processingStatus }]];
      }
      if (sql.startsWith('UPDATE bounce_processing SET message_id = ?')) {
        processingStatus = params[1];
        events.push('processing-' + processingStatus);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE bounce_processing SET processing_status = ?')) {
        processingStatus = params[0];
        events.push('processing-' + processingStatus);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO bounce_logs')) {
        events.push('bounce-persist');
        bounceLogInsertCount += 1;
        return [{ insertId: 77, affectedRows: bounceLogInsertCount === 1 ? 1 : 0 }];
      }
      if (sql.startsWith('INSERT IGNORE INTO bounce_scan_records')) {
        const key = params.join(':');
        scanRecordKeys.add(key);
        events.push('scan-link-persist');
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO audit_logs')) {
        if (params[0] === 'bounce.classified') classifiedAuditCount += 1;
        events.push('audit-' + params[0]);
        if (failAudit && params[0] === 'subscriber.suppression_result') throw new Error('audit write failed');
        return [{ affectedRows: 1 }];
      }
      events.push('db-other');
      return [{ affectedRows: 1 }];
    }
  };

  const databasePath = require.resolve('../src/database');
  const parserPath = require.resolve('mailparser');
  const enginePath = require.resolve('../src/bounce-engine');
  const cryptoPath = require.resolve('../src/mailbox-crypto');
  const suppressionPath = require.resolve('../src/subscriber-suppression');
  const originals = [databasePath, parserPath, enginePath, cryptoPath, suppressionPath]
    .map(key => [key, require.cache[key]]);
  require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: db };
  require.cache[parserPath] = { id: parserPath, filename: parserPath, loaded: true, exports: {
    simpleParser: async () => { events.push('parse'); return { messageId: '<fixture@example.test>' }; }
  }};
  require.cache[enginePath] = { id: enginePath, filename: enginePath, loaded: true, exports: {
    evaluateBounce: async () => { events.push('classify'); return {
      isBounce, recipient: 'recipient@example.test', smtpCode: '550',
      enhancedCode: '5.1.1', classification: 'user_unknown', diagnostic: 'fixture',
      parserResult: {}, classifierResult: {}, suppressionEligible: true,
      confidence: 0.99, suppressionDecision: 'dry_run'
    }; }
  }};
  require.cache[cryptoPath] = { id: cryptoPath, filename: cryptoPath, loaded: true, exports: { decryptMailboxPassword: value => value }};
  require.cache[suppressionPath] = { id: suppressionPath, filename: suppressionPath, loaded: true, exports: {
    evaluateSubscriberSuppression: async () => { events.push('suppression-check'); return { status: 'suppressed' }; }
  }};

  const scannerPath = path.resolve(__dirname, '../src/imap-scanner.js');
  delete require.cache[scannerPath];
  const { processUid } = require(scannerPath);
  const client = {
    async fetchOne() { events.push('fetch'); return { source: Buffer.from('fixture') }; },
    async messageFlagsAdd(uid, flags, options) {
      events.push('flag');
      flagCalls.push({ uid, flags, options });
      if (currentFlagFailure) throw new Error('IMAP flag failed');
    }
  };
  const result = { scanId: 5, messagesProcessed: 0, messagesFailed: 0, bouncesFound: 0 };
  try {
    const first = await processUid(client, 3, '900', 42, result);
    let second;
    if (retry) {
      assert.equal(first, 'failed');
      currentFlagFailure = false;
      second = await processUid(client, 3, '900', 42, result);
    }
    return { first, second, result, events, flagCalls, processingStatus, bounceLogInsertCount, classifiedAuditCount, scanRecordCount: scanRecordKeys.size };
  } finally {
    delete require.cache[scannerPath];
    for (const [key, original] of originals) {
      delete require.cache[key];
      if (original) require.cache[key] = original;
    }
  }
}

(async () => {
  const nonBounce = await runScenario();
  assert.equal(nonBounce.first, 'processed');
  assert.equal(nonBounce.processingStatus, 'ignored');
  assert.deepEqual(nonBounce.flagCalls[0], { uid: 42, flags: ['\\Seen'], options: { uid: true } });
  assert.ok(nonBounce.events.indexOf('flag') > nonBounce.events.indexOf('classify'));

  const bounce = await runScenario({ isBounce: true });
  assert.equal(bounce.first, 'processed');
  assert.equal(bounce.processingStatus, 'processed');
  assert.ok(bounce.events.indexOf('flag') > bounce.events.indexOf('audit-subscriber.suppression_result'));

  const parseOrPersistenceFailure = await runScenario({ isBounce: true, failAudit: true });
  assert.equal(parseOrPersistenceFailure.first, 'failed');
  assert.equal(parseOrPersistenceFailure.flagCalls.length, 0);
  assert.equal(parseOrPersistenceFailure.processingStatus, 'failed');

  const flagFailure = await runScenario({ isBounce: true, failFlag: true });
  assert.equal(flagFailure.first, 'failed');
  assert.equal(flagFailure.flagCalls.length, 1);
  assert.equal(flagFailure.processingStatus, 'failed');

  const retry = await runScenario({ isBounce: true, failFlag: true, retry: true });
  assert.equal(retry.second, 'processed');
  assert.equal(retry.processingStatus, 'processed');
  assert.equal(retry.bounceLogInsertCount, 2); // second INSERT resolves to the existing unique record
  assert.equal(retry.classifiedAuditCount, 1);
  assert.equal(retry.scanRecordCount, 1);
  assert.equal(retry.flagCalls.length, 2);

  console.log('IMAP message acknowledgement and retry tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
