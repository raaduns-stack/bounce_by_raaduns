'use strict';

const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { ImapFlow } = require('imapflow');
const { decryptSenderSecret } = require('./sender-crypto');
const { decryptMailboxPassword } = require('./mailbox-crypto');

const activeRuns = new Set();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function loadSenderAccounts(db) {
  const [rows] = await db.execute(
    "SELECT a.id,a.name,a.sender_email,a.transport_type,a.provider,a.host,a.port,a.security_mode,a.username,a.status,c.credential_type,c.encrypted_payload FROM sender_accounts a LEFT JOIN sender_credentials c ON c.sender_account_id=a.id WHERE a.status='enabled' ORDER BY a.id"
  );
  return rows;
}

async function loadSeedMailboxes(db) {
  const [rows] = await db.execute(
    "SELECT a.id AS sender_account_id,a.name,a.sender_email,b.id AS inbox_id,b.imap_host,b.imap_port,b.encryption,b.username,b.password_ciphertext,b.connection_verified_at,b.connection_verified_hash,b.connection_test_status FROM sender_accounts a LEFT JOIN bounce_inboxes b ON LOWER(b.email_address)=LOWER(a.sender_email) WHERE a.status='enabled' ORDER BY a.id"
  );
  return rows;
}

function smtpOptions(sender, secret) {
  if (sender.transport_type !== 'smtp') return null;
  const certificateValidationDisabled = ['vivian.may@bahaso.org', 'cordinators@advisorsme.uk'].includes(String(sender.sender_email || '').toLowerCase());
  return {
    host: sender.host,
    port: Number(sender.port),
    secure: sender.security_mode === 'tls' || Number(sender.port) === 465,
    requireTLS: sender.security_mode === 'starttls',
    auth: { user: sender.username, pass: secret },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: { rejectUnauthorized: !certificateValidationDisabled }
  };
}

async function inspectMessage(seed, messageId, timeoutMs = 30000) {
  if (!seed.inbox_id || !seed.password_ciphertext || !seed.connection_verified_at || seed.connection_test_status !== 'passed') {
    return { status: 'awaiting_imap', placement: 'unknown', summary: 'Awaiting a separately configured and verified IMAP connection.' };
  }
  const client = new ImapFlow({
    host: seed.imap_host,
    port: Number(seed.imap_port),
    secure: (seed.encryption || 'tls') === 'tls',
    doSTARTTLS: seed.encryption === 'starttls',
    auth: { user: seed.username, pass: decryptMailboxPassword(seed.password_ciphertext) },
    logger: false,
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: { rejectUnauthorized: true }
  });
  try {
    await client.connect();
    const folders = await client.list();
    const ordered = folders.filter(f => f && f.path).sort((a, b) => {
      const rank = path => /^(inbox)$/i.test(path) ? 0 : /(junk|spam)/i.test(path) ? 1 : 2;
      return rank(a.path) - rank(b.path);
    });
    const deadline = Date.now() + timeoutMs;
    do {
      for (const folder of ordered) {
        let lock;
        try {
          lock = await client.getMailboxLock(folder.path, { readOnly: true });
          const uids = await client.search({ header: { 'Message-ID': messageId } }, { uid: true });
          if (uids && uids.length) {
            const placement = /^(inbox)$/i.test(folder.path) ? 'inbox' : /(junk|spam)/i.test(folder.path) ? 'spam' : 'other';
            return { status: 'inspected', placement, folder: folder.path, summary: 'Exact test Message-ID found in receiving mailbox.' };
          }
        } finally {
          if (lock) lock.release();
        }
      }
      if (Date.now() < deadline) await sleep(Math.min(5000, deadline - Date.now()));
    } while (Date.now() < deadline);
    return { status: 'not_found', placement: 'not_found', summary: 'Message was not found in the inspected folders within the inspection window.' };
  } finally {
    if (client.usable) await client.logout().catch(() => {});
  }
}

async function runSeedMailboxTests({ db, trigger = 'daily_schedule', logger = console, inspectionTimeoutMs = 30000 }) {
  if (activeRuns.size) return { status: 'skipped_locked', reason: 'A seed test run is already active.' };
  const lockKey = 'global';
  activeRuns.add(lockKey);
  let runId;
  try {
    const senders = await loadSenderAccounts(db);
    const seeds = await loadSeedMailboxes(db);
    const [run] = await db.execute(
      "INSERT INTO sender_seed_test_runs (trigger_type,status,senders_total,seed_mailboxes_total,tests_total) VALUES (?, 'running',?,?,?)",
      [trigger, senders.length, seeds.length, senders.length * seeds.length]
    );
    runId = run.insertId;
    let completed = 0;
    let failed = 0;
    let delivered = 0;
    let spam = 0;
    let unsupported = 0;
    let awaitingImap = 0;
    let notFound = 0;

    for (const sender of senders) {
      for (const seed of seeds) {
        const messageId = '<bounce-seed-' + runId + '-' + sender.id + '-' + seed.sender_account_id + '-' + crypto.randomUUID() + '@bounce.raaduns.com>';
        const [record] = await db.execute(
          "INSERT INTO sender_seed_test_results (run_id,sender_account_id,seed_sender_account_id,sender_email,recipient_email,message_id,status) VALUES (?,?,?,?,?,?,'pending')",
          [runId, sender.id, seed.sender_account_id, sender.sender_email, seed.sender_email, messageId]
        );
        const resultId = record.insertId;
        let smtpStatus = 'not_attempted';
        let status;
        let placement = 'unknown';
        let folder = null;
        let response = null;
        let evidence = {};
        try {
          if (sender.transport_type !== 'smtp') {
            status = 'unsupported_sender';
            smtpStatus = 'unsupported';
            response = 'No sending adapter is implemented for this sender transport.';
            unsupported += 1;
          } else {
            const credential = sender.credential_type === 'smtp_password' ? sender.encrypted_payload : null;
            if (!credential) throw new Error('Protected SMTP credential is missing.');
            const secret = decryptSenderSecret(credential);
            const transporter = nodemailer.createTransport(smtpOptions(sender, secret));
            try {
              const sent = await transporter.sendMail({
                from: { name: sender.name, address: sender.sender_email },
                to: seed.sender_email,
                subject: '[Bounce Seed Test] ' + runId + ' / ' + sender.id + ' to ' + seed.sender_account_id,
                text: 'This is an authorised automated deliverability diagnostic from Bounce. Run: ' + runId + '. Sender: ' + sender.sender_email + '. Recipient: ' + seed.sender_email + '. Message-ID: ' + messageId + '. No reply is required.',
                messageId,
                headers: { 'X-Bounce-Seed-Test': 'true', 'X-Bounce-Seed-Run': String(runId) }
              });
              smtpStatus = 'accepted';
              response = String(sent.response || 'SMTP server accepted the message.').slice(0, 1000);
              evidence = { accepted: true, envelope: sent.envelope || null, messageId: sent.messageId || messageId };
              await db.execute("UPDATE sender_seed_test_results SET smtp_status='accepted',sent_at=UTC_TIMESTAMP(),provider_response=?,evidence=? WHERE id=?", [response, JSON.stringify(evidence), resultId]);
              const inspected = await inspectMessage(seed, messageId, inspectionTimeoutMs);
              status = inspected.status;
              placement = inspected.placement;
              folder = inspected.folder || null;
              evidence = { ...evidence, inspection: inspected };
              if (status === 'awaiting_imap') awaitingImap += 1;
              if (placement === 'inbox') delivered += 1;
              if (placement === 'spam') spam += 1;
              if (placement === 'not_found') notFound += 1;
            } finally {
              transporter.close();
            }
          }
        } catch (error) {
          status = 'failed';
          smtpStatus = smtpStatus === 'accepted' ? smtpStatus : 'failed';
          response = String(error && (error.response || error.message) || 'Test failed').replace(/[\\r\\n\\t]+/g, ' ').slice(0, 1000);
          evidence = { errorCode: String(error.code || 'TEST_FAILED').slice(0, 80) };
          failed += 1;
        }
        completed += 1;
        await db.execute(
          'UPDATE sender_seed_test_results SET status=?,smtp_status=?,placement=?,provider_response=?,folder_name=?,evidence=?,inspected_at=UTC_TIMESTAMP() WHERE id=?',
          [status, smtpStatus, placement, response, folder, JSON.stringify(evidence), resultId]
        );
        await db.execute('UPDATE sender_seed_test_runs SET tests_completed=?,tests_failed=? WHERE id=?', [completed, failed, runId]);
      }
    }
    const status = failed || unsupported || awaitingImap || notFound ? 'completed_with_issues' : 'completed';
    const summary = { deliveredToInbox: delivered, foundInSpam: spam, notFound, unsupported, awaitingImap, failed, completed };
    await db.execute("UPDATE sender_seed_test_runs SET status=?,finished_at=UTC_TIMESTAMP(),summary=? WHERE id=?", [status, JSON.stringify(summary), runId]);
    logger.info('[seed-mailbox-tests]', JSON.stringify({ runId, trigger, senders: senders.length, seedMailboxes: seeds.length, tests: completed, summary }));
    return { runId, status, senders: senders.length, seedMailboxes: seeds.length, tests: completed, summary };
  } catch (error) {
    if (runId) await db.execute("UPDATE sender_seed_test_runs SET status='failed',finished_at=UTC_TIMESTAMP(),summary=? WHERE id=?", [JSON.stringify({ error: String(error.message || 'Run failed').slice(0, 500) }), runId]).catch(() => {});
    throw error;
  } finally {
    activeRuns.delete(lockKey);
  }
}

module.exports = { loadSenderAccounts, loadSeedMailboxes, smtpOptions, inspectMessage, runSeedMailboxTests };
