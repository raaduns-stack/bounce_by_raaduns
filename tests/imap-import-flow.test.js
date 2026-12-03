'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

async function runImportScenario({ uids, failOnce = [], afterFirstScan = null }) {
  const currentUids = [...uids];
  const state = { uid_validity: '9001', import_status: 'running', last_uid: 0, total_messages: uids.length, processed_messages: 0, failed_messages: 0 };
  const processing = new Map();
  const failed = new Set(failOnce);
  const fetched = [];
  const flags = [];
  let nextProcessingId = 1;
  let nextScanId = 1;
  let scanType = null;
  const scans = [];

  const db = {
    async execute(sql, params = []) {
      if (sql.startsWith('SELECT * FROM bounce_inboxes')) return [[{ id: 7, imap_host: 'fixture.test', imap_port: 993, encryption: 'tls', username: 'fixture', password_ciphertext: 'cipher' }]];
      if (sql.startsWith('INSERT INTO bounce_scan_logs')) { const id = nextScanId++; scans.push({ id }); return [{ insertId: id }]; }
      if (sql.startsWith('SELECT * FROM bounce_mailbox_imports')) return [[{ ...state }]];
      if (sql.startsWith('INSERT INTO bounce_mailbox_imports')) { state.uid_validity = params[1]; state.import_status = params[2]; state.last_uid = 0; state.total_messages = params[3]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE bounce_mailbox_imports SET uid_validity')) { state.uid_validity = params[0]; state.import_status = params[1]; state.last_uid = 0; state.total_messages = params[2]; state.processed_messages = 0; state.failed_messages = 0; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE bounce_scan_logs SET scan_type')) { scanType = params[0]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('SELECT message_uid FROM bounce_processing')) return [[...processing.entries()].filter(([,v]) => ['failed','pending','processing'].includes(v.status)).sort((a,b)=>a[0]-b[0]).slice(0,100).map(([uid]) => ({ message_uid: uid }))];
      if (sql.startsWith('INSERT IGNORE INTO bounce_processing')) {
        const uid = Number(params[2]);
        if (processing.has(uid)) return [{ insertId: 0, affectedRows: 0 }];
        processing.set(uid, { id: nextProcessingId++, status: 'pending' });
        return [{ insertId: processing.get(uid).id, affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT id, processing_status FROM bounce_processing')) {
        const uid = Number(params[2]); const p = processing.get(uid);
        return [[p ? { id: p.id, processing_status: p.status } : undefined].filter(Boolean)];
      }
      if (sql.startsWith('UPDATE bounce_processing SET message_id = ?')) {
        const p = [...processing.values()].find(v => v.id === params[2]);
        if (p) p.status = params[1];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE bounce_processing SET processing_status = ?')) {
        const p = [...processing.values()].find(v => v.id === params[1]);
        if (p) p.status = params[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE bounce_processing SET processing_status = ?, error_message')) {
        const p = [...processing.values()].find(v => v.id === params[2]);
        if (p) p.status = params[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT COUNT(*) AS remaining')) return [[{ remaining: [...processing.values()].filter(v => ['pending','failed','processing'].includes(v.status)).length }]];
      if (sql.startsWith('SELECT last_uid FROM bounce_mailbox_imports')) return [[{ last_uid: state.last_uid }]];
      if (sql.startsWith('UPDATE bounce_mailbox_imports SET total_messages')) { state.total_messages = Number(params[0]); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE bounce_mailbox_imports SET last_uid')) {
        state.last_uid = Math.max(state.last_uid, Number(params[0]));
        state.processed_messages += Number(params[1]);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE bounce_mailbox_imports SET failed_messages')) { state.failed_messages += 1; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE bounce_mailbox_imports SET import_status')) { state.import_status = params[0]; return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE bounce_inboxes')) return [{ affectedRows: 1 }];
      if (sql.startsWith('UPDATE bounce_scan_logs SET status')) return [{ affectedRows: 1 }];
      throw new Error('Unexpected SQL in scanner test: ' + sql);
    }
  };

  class FakeImapFlow {
    constructor() { this.mailbox = { uidValidity: 9001 }; }
    async connect() {}
    async getMailboxLock() { return { release() {} }; }
    async search() { return [...currentUids]; }
    async fetchOne(uid) {
      fetched.push(Number(uid));
      if (failed.has(Number(uid))) { failed.delete(Number(uid)); throw new Error('fixture interrupted fetch'); }
      return { source: Buffer.from('fixture') };
    }
    async messageFlagsAdd(uid, flag, options) { flags.push({ uid: Number(uid), flag, options }); }
    async logout() {}
  }

  const keys = [
    require.resolve('../src/database'), require.resolve('imapflow'),
    require.resolve('mailparser'), require.resolve('../src/mailbox-crypto'),
    require.resolve('../src/bounce-engine'), require.resolve('../src/subscriber-suppression')
  ];
  const saved = keys.map(key => [key, require.cache[key]]);
  const put = (key, exports) => { require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
  put(keys[0], db);
  put(keys[1], { ImapFlow: FakeImapFlow });
  put(keys[2], { simpleParser: async () => ({ messageId: '<fixture@example.test>' }) });
  put(keys[3], { decryptMailboxPassword: value => value });
  put(keys[4], { evaluateBounce: async () => ({ isBounce: false }) });
  put(keys[5], { evaluateSubscriberSuppression: async () => ({ status: 'not_eligible' }) });
  const scannerPath = path.resolve(__dirname, '../src/imap-scanner.js');
  delete require.cache[scannerPath];
  try {
    const { scanInbox } = require(scannerPath);
    const first = await scanInbox(7);
    const stateAfterFirst = { ...state };
    if (afterFirstScan) afterFirstScan(currentUids);
    const second = await scanInbox(7);
    const third = await scanInbox(7);
    return { first, second, third, state, stateAfterFirst, processing, fetched, flags, scanType }
  } finally {
    delete require.cache[scannerPath];
    for (const [key, original] of saved) { delete require.cache[key]; if (original) require.cache[key] = original; }
  }
}

(async () => {
  const normal = await runImportScenario({ uids: Array.from({ length: 150 }, (_,i) => i + 1) });
  assert.equal(normal.first.messagesSeen, 100);
  assert.equal(normal.first.messagesProcessed, 100);
  assert.equal(normal.first.importStatus, 'running');
  assert.equal(normal.stateAfterFirst.last_uid, 100);
  assert.equal(normal.second.messagesSeen, 50);
  assert.equal(normal.second.importStatus, 'completed');
  assert.equal(normal.state.last_uid, 150);
  assert.equal(normal.state.processed_messages, 150);
  assert.equal(normal.second.scanType, 'historical_import');
  assert.equal(normal.third.scanType, 'incremental');
  assert.equal(normal.third.messagesSeen, 0);
  assert.equal(normal.flags.length, 150);
  assert.equal(new Set(normal.flags.map(x => x.uid)).size, 150);

  const arrivals = await runImportScenario({
    uids: Array.from({ length: 150 }, (_,i) => i + 1),
    afterFirstScan: current => current.push(...Array.from({ length: 25 }, (_,i) => i + 151))
  });
  assert.equal(arrivals.stateAfterFirst.total_messages, 150);
  assert.equal(arrivals.second.messagesSeen, 75);
  assert.equal(arrivals.state.total_messages, 175);
  assert.equal(arrivals.state.processed_messages, 175);
  assert.equal(arrivals.state.last_uid, 175);
  assert.equal(arrivals.second.importStatus, 'completed');
  assert.equal(arrivals.third.scanType, 'incremental');
  assert.equal(arrivals.third.messagesSeen, 0);

  const interrupted = await runImportScenario({ uids: Array.from({ length: 150 }, (_,i) => i + 1), failOnce: [1] });
  assert.equal(interrupted.first.messagesSeen, 100);
  assert.equal(interrupted.first.messagesFailed, 1);
  assert.equal(interrupted.stateAfterFirst.last_uid, 100);
  assert.equal(interrupted.second.messagesSeen, 51); // UID 1 retry plus UIDs 101-150
  assert.equal(interrupted.second.messagesFailed, 0);
  assert.equal(interrupted.second.importStatus, 'completed');
  assert.equal(interrupted.processing.get(1).status, 'ignored');
  assert.equal(interrupted.state.processed_messages, 150);
  assert.equal(interrupted.flags.length, 150);

  console.log('IMAP scanner historical import, live discovered-count updates, cursor, completion and retry tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
