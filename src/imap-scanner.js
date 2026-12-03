'use strict';

const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const db = require('./database');
const { decryptMailboxPassword } = require('./mailbox-crypto');
const { evaluateBounce } = require('./bounce-engine');
const { BATCH_SIZE, selectBatchUids, isNewInsert } = require('./imap-batch');
const { evaluateSubscriberSuppression } = require('./subscriber-suppression');

const activeInboxScans = new Set();

async function processUid(client, inboxId, uidValidity, uid, result) {
  let processingId;
  try {
    const [insert] = await db.execute(
      'INSERT IGNORE INTO bounce_processing (inbox_id, uid_validity, message_uid, processing_status) VALUES (?, ?, ?, ?)',
      [inboxId, uidValidity, uid, 'pending']
    );
    if (!insert.insertId) {
      const [existing] = await db.execute(
        'SELECT id, processing_status FROM bounce_processing WHERE inbox_id = ? AND uid_validity = ? AND message_uid = ? LIMIT 1',
        [inboxId, uidValidity, uid]
      );
      if (!existing.length || !['failed', 'pending', 'processing'].includes(existing[0].processing_status)) return 'skipped';
      processingId = existing[0].id;
      await db.execute('UPDATE bounce_processing SET processing_status = ?, error_message = NULL WHERE id = ?', ['processing', processingId]);
    } else {
      processingId = insert.insertId;
      await db.execute('UPDATE bounce_processing SET processing_status = ? WHERE id = ?', ['processing', processingId]);
    }

    const message = await client.fetchOne(uid, { source: true, envelope: true, uid: true, internalDate: true }, { uid: true });
    if (!message || !message.source) throw new Error('Unable to retrieve message source.');
    if (message.internalDate instanceof Date && !Number.isNaN(message.internalDate.getTime())) {
      await db.execute('UPDATE bounce_processing SET received_at = COALESCE(received_at, ?) WHERE id = ?', [message.internalDate, processingId]);
    }
    const parsed = await simpleParser(message.source);
    const evaluation = await evaluateBounce(parsed);

    if (evaluation.isBounce) {
      const [logged] = await db.execute(
        'INSERT INTO bounce_logs (inbox_id, processing_id, recipient_email, smtp_code, enhanced_code, classification, diagnostic, parser_result, classifier_result, suppression_eligible) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)',
        [inboxId, processingId, evaluation.recipient, evaluation.smtpCode, evaluation.enhancedCode,
          evaluation.classification, evaluation.diagnostic,
          JSON.stringify(evaluation.parserResult), JSON.stringify(evaluation.classifierResult),
          evaluation.suppressionEligible ? 1 : 0]
      );
      // INSERT IGNORE returns affectedRows=1 only for a newly persisted bounce log.
      await db.execute('INSERT IGNORE INTO bounce_scan_records (scan_id, bounce_log_id) VALUES (?, ?)', [result.scanId, logged.insertId]);
      if (isNewInsert(logged)) {
        result.bouncesFound += 1;
        await db.execute('INSERT INTO audit_logs (action, details) VALUES (?, ?)', [
          'bounce.classified', JSON.stringify({
            inboxId, processingId, bounceLogId: logged.insertId,
            classification: evaluation.classification, confidence: evaluation.confidence,
            suppressionDecision: evaluation.suppressionDecision
          })
        ]);
      }
      const suppressionCheck = await evaluateSubscriberSuppression({
        bounceLogId: logged.insertId,
        recipient: evaluation.recipient,
        eligible: evaluation.suppressionEligible
      });
      await db.execute('INSERT INTO audit_logs (action, details) VALUES (?, ?)', [
        'subscriber.suppression_result',
        JSON.stringify({ bounceLogId: logged.insertId, recipient: evaluation.recipient, status: suppressionCheck.status })
      ]);
    }

    // Only acknowledge the source message after all Bounce records and decisions are persisted.
    // If the IMAP flag operation fails, the catch path leaves this processing row retryable.
    await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
    await db.execute(
      'UPDATE bounce_processing SET message_id = ?, processing_status = ?, processed_at = NOW(), error_message = NULL WHERE id = ?',
      [parsed.messageId || null, evaluation.isBounce ? 'processed' : 'ignored', processingId]
    );
    result.messagesProcessed += 1;
    return 'processed';
  } catch (error) {
    result.messagesFailed += 1;
    if (processingId) {
      await db.execute(
        'UPDATE bounce_processing SET processing_status = ?, error_message = ? WHERE id = ?',
        ['failed', String(error.message || 'Processing failed').slice(0, 4000), processingId]
      );
    }
    return 'failed';
  }
}

async function scanInbox(inboxId) {
  const id = Number(inboxId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid inbox id.');
  if (activeInboxScans.has(id)) return { inboxId: id, status: 'skipped_locked' };
  activeInboxScans.add(id);

  let scanId;
  let client;
  const result = {
    inboxId: id, status: 'running', messagesSeen: 0,
    messagesProcessed: 0, messagesFailed: 0, bouncesFound: 0,
    batchSize: BATCH_SIZE, importStatus: 'unknown', scanId: null, scanType: 'historical_import'
  };

  try {
    const [rows] = await db.execute('SELECT * FROM bounce_inboxes WHERE id = ? AND is_enabled = 1 LIMIT 1', [id]);
    const inbox = rows[0];
    if (!inbox) throw new Error('Enabled mailbox not found.');

    const [scan] = await db.execute(
      'INSERT INTO bounce_scan_logs (inbox_id, status, started_at) VALUES (?, ?, NOW())',
      [id, 'running']
    );
    scanId = scan.insertId;
    result.scanId = scanId;

    client = new ImapFlow({
      host: inbox.imap_host,
      port: Number(inbox.imap_port),
      secure: (inbox.encryption || 'tls') === 'tls',
      doSTARTTLS: inbox.encryption === 'starttls',
      auth: { user: inbox.username, pass: decryptMailboxPassword(inbox.password_ciphertext) },
      logger: false, connectionTimeout: 15000, greetingTimeout: 10000,
      socketTimeout: 30000, tls: { rejectUnauthorized: true }
    });

    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uidValidity = String(client.mailbox.uidValidity);
      const [stateRows] = await db.execute('SELECT * FROM bounce_mailbox_imports WHERE inbox_id = ? LIMIT 1', [id]);
      let state = stateRows[0];

      if (!state) {
        const allUids = await client.search({ all: true }, { uid: true });
        await db.execute(
          'INSERT INTO bounce_mailbox_imports (inbox_id, uid_validity, import_status, last_uid, total_messages, started_at) VALUES (?, ?, ?, 0, ?, NOW())',
          [id, uidValidity, 'running', allUids.length]
        );
        const [created] = await db.execute('SELECT * FROM bounce_mailbox_imports WHERE inbox_id = ? LIMIT 1', [id]);
        state = created[0];
      } else if (String(state.uid_validity || '') !== uidValidity) {
        const allUids = await client.search({ all: true }, { uid: true });
        await db.execute(
          'UPDATE bounce_mailbox_imports SET uid_validity = ?, import_status = ?, last_uid = 0, total_messages = ?, processed_messages = 0, failed_messages = 0, started_at = NOW(), completed_at = NULL WHERE inbox_id = ?',
          [uidValidity, 'running', allUids.length, id]
        );
        const [reset] = await db.execute('SELECT * FROM bounce_mailbox_imports WHERE inbox_id = ? LIMIT 1', [id]);
        state = reset[0];
      }

      const allUids = await client.search({ all: true }, { uid: true });
      // Keep the displayed discovered count aligned with the current INBOX while preserving the UID cursor and processed totals.
      await db.execute(
        'UPDATE bounce_mailbox_imports SET total_messages = ?, updated_at = NOW() WHERE inbox_id = ?',
        [allUids.length, id]
      );
      result.scanType = state.import_status === 'completed' ? 'incremental' : 'historical_import';
      await db.execute('UPDATE bounce_scan_logs SET scan_type = ? WHERE id = ?', [result.scanType, scanId]);
      // Retry failed/interrupted work first, then select the next bounded UID window.
      const [retryRows] = await db.execute(
        'SELECT message_uid FROM bounce_processing WHERE inbox_id = ? AND uid_validity = ? AND processing_status IN (?, ?, ?) ORDER BY message_uid ASC LIMIT ?',
        [id, uidValidity, 'failed', 'pending', 'processing', BATCH_SIZE]
      );
      const selected = selectBatchUids(allUids, state.last_uid, BATCH_SIZE, retryRows.map(row => row.message_uid));
      result.messagesSeen = selected.length;
      for (const uid of selected) {
        const outcome = await processUid(client, id, uidValidity, uid, result);
        if (outcome !== 'failed') {
          await db.execute(
            'UPDATE bounce_mailbox_imports SET last_uid = GREATEST(last_uid, ?), processed_messages = processed_messages + ?, updated_at = NOW() WHERE inbox_id = ?',
            [uid, outcome === 'processed' ? 1 : 0, id]
          );
        } else {
          await db.execute(
            'UPDATE bounce_mailbox_imports SET failed_messages = failed_messages + 1 WHERE inbox_id = ?',
            [id]
          );
        }
      }

      const [remainingRows] = await db.execute(
        'SELECT COUNT(*) AS remaining FROM bounce_processing WHERE inbox_id = ? AND uid_validity = ? AND processing_status IN (?, ?, ?)',
        [id, uidValidity, 'pending', 'failed', 'processing']
      );

      const [latestState] = await db.execute('SELECT last_uid FROM bounce_mailbox_imports WHERE inbox_id = ? LIMIT 1', [id]);
      const cursor = Number(latestState[0].last_uid || 0);
      const hasUnseenUids = allUids.some(uid => Number(uid) > cursor);
      const importComplete = !hasUnseenUids && Number(remainingRows[0].remaining) === 0;

      if (importComplete) {
        await db.execute(
          'UPDATE bounce_mailbox_imports SET import_status = ?, completed_at = COALESCE(completed_at, NOW()) WHERE inbox_id = ?',
          ['completed', id]
        );
        result.importStatus = 'completed';
      } else {
        await db.execute(
          'UPDATE bounce_mailbox_imports SET import_status = ?, completed_at = NULL WHERE inbox_id = ?',
          ['running', id]
        );
        result.importStatus = 'running';
      }

      result.status = result.messagesFailed ? 'completed_with_errors' : 'completed';
      await db.execute('UPDATE bounce_inboxes SET last_scan_at = NOW(), last_scan_status = ? WHERE id = ?', [result.status, id]);
      await db.execute(
        'UPDATE bounce_scan_logs SET status = ?, finished_at = NOW(), messages_seen = ?, messages_processed = ?, messages_failed = ? WHERE id = ?',
        [result.status, result.messagesSeen, result.messagesProcessed, result.messagesFailed, scanId]
      );
    } finally {
      lock.release();
    }
    return result;
  } catch (error) {
    result.status = 'failed';
    result.error = String(error.message || 'Mailbox scan failed').slice(0, 1000);
    if (scanId) {
      await db.execute(
        'UPDATE bounce_scan_logs SET status = ?, finished_at = NOW(), messages_seen = ?, messages_processed = ?, messages_failed = ?, error_message = ? WHERE id = ?',
        ['failed', result.messagesSeen, result.messagesProcessed, result.messagesFailed + 1, result.error, scanId]
      );
    }
    await db.execute('UPDATE bounce_inboxes SET last_scan_at = NOW(), last_scan_status = ? WHERE id = ?', ['failed', id]).catch(() => {});
    return result;
  } finally {
    if (client) await client.logout().catch(() => {});
    activeInboxScans.delete(id);
  }
}

async function scanAllEnabledInboxes() {
  const [rows] = await db.query('SELECT id FROM bounce_inboxes WHERE is_enabled = 1 ORDER BY id');
  const results = [];
  for (const row of rows) results.push(await scanInbox(row.id));
  return results;
}

module.exports = { scanInbox, scanAllEnabledInboxes, processUid, BATCH_SIZE, selectBatchUids }
