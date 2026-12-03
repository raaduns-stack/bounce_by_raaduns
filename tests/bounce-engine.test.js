const assert = require('node:assert/strict');
const { evaluateBounce, normalizeEmail, permanentEvidence } = require('../src/bounce-engine');

async function run() {
  assert.equal(normalizeEmail(' <USER@example.com> '), 'user@example.com');
  assert.equal(normalizeEmail('not-an-email'), null);
  assert.equal(permanentEvidence('550', '5.1.1', {}).corroborated, true);
  assert.equal(permanentEvidence('550', '5.7.1', {}).corroborated, false);
  assert.equal(permanentEvidence('450', '4.2.0', {}).corroborated, false);

  const permanent = await evaluateBounce({
    subject: 'Delivery Status Notification (Failure)',
    text: 'This is the mail system at host mailer.example.com.\n<bad@example.com>: host mx.example.net said: 550 5.1.1 User unknown (in reply to RCPT TO command)',
    attachments: []
  });
  assert.equal(permanent.isBounce, true);
  assert.equal(permanent.recipient, 'bad@example.com');
  assert.equal(permanent.classification, 'user_unknown');
  assert.equal(permanent.suppressionEligible, true);

  const alternatePermanentWording = await evaluateBounce({
    subject: 'Delivery Status Notification (Failure)',
    text: '<person@example.com>: 550 5.1.1 The email account that you tried to reach does not exist',
    attachments: []
  });
  assert.equal(alternatePermanentWording.classification, 'user_unknown');
  assert.equal(alternatePermanentWording.recipient, 'person@example.com');
  assert.equal(alternatePermanentWording.suppressionEligible, true);

  const unrouteableAddress = await evaluateBounce({
    subject: 'Michael, An Introduction',
    text: [
      'This message was created automatically by mail delivery software.',
      'A message that you sent could not be delivered to one or more of its recipients.',
      'This is a permanent error. The following address(es) failed:',
      'michael@simplysocialmedia.online',
      'Unrouteable address',
      'Reporting-MTA: dns; mail.quicrefill.com',
      'Action: failed',
      'Final-Recipient: rfc822; michael@simplysocialmedia.online',
      'Status: 5.0.0'
    ].join('\n'),
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; mail.quicrefill.com',
        'Action: failed',
        'Final-Recipient: rfc822; michael@simplysocialmedia.online',
        'Status: 5.0.0'
      ].join('\n'))
    }]
  });
  assert.equal(unrouteableAddress.isBounce, true);
  assert.equal(unrouteableAddress.recipient, 'michael@simplysocialmedia.online');
  assert.equal(unrouteableAddress.classification, 'unknown');
  assert.equal(unrouteableAddress.suppressionEligible, false);
  assert.equal(unrouteableAddress.suppressionDecision, 'not_eligible');

  const accessDenied = await evaluateBounce({
    subject: 'Vithasa, Business Funding Inquiry',
    text: [
      'This message was created automatically by mail delivery software.',
      'A message that you sent could not be delivered to one or more of its recipients.',
      'This is a permanent error. The following address(es) failed:',
      'vithasasaengchantara@luxasia.com',
      'host luxasia-com.mail.protection.outlook.com',
      'SMTP error from remote mail server after RCPT TO:<vithasasaengchantara@luxasia.com>:',
      '550 5.4.1 Recipient address rejected: Access denied.',
      'Reporting-MTA: dns; mail.consiti.uk',
      'Action: failed',
      'Final-Recipient: rfc822; vithasasaengchantara@luxasia.com',
      'Status: 5.0.0',
      'Remote-MTA: dns; luxasia-com.mail.protection.outlook.com',
      'Diagnostic-Code: smtp; 550 5.4.1 Recipient address rejected: Access denied.'
    ].join('\n'),
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; mail.consiti.uk',
        'Action: failed',
        'Final-Recipient: rfc822; vithasasaengchantara@luxasia.com',
        'Status: 5.0.0',
        'Remote-MTA: dns; luxasia-com.mail.protection.outlook.com',
        'Diagnostic-Code: smtp; 550 5.4.1 Recipient address rejected: Access denied.'
      ].join('\n'))
    }]
  });
  assert.equal(accessDenied.isBounce, true);
  assert.equal(accessDenied.recipient, 'vithasasaengchantara@luxasia.com');
  assert.equal(accessDenied.classification, 'policy_blocked');
  assert.equal(accessDenied.recommendedAction, 'review');
  assert.equal(accessDenied.suppressionEligible, false);
  assert.equal(accessDenied.suppressionDecision, 'not_eligible');

  const exchangeRecipientNotFound = await evaluateBounce({
    subject: 'Ali, Introduction to RaaDuns',
    text: [
      'Delivery has failed to these recipients or groups:',
      'ali@barsoo.com',
      'Remote Server returned 550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup',
      'Reporting-MTA: dns; Barsoo-EXC-FE01.Barsoo.local',
      'Final-Recipient: rfc822;ali@barsoo.com',
      'Action: failed',
      'Status: 5.0.0',
      'Diagnostic-Code: smtp;550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup'
    ].join('\n'),
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; Barsoo-EXC-FE01.Barsoo.local',
        'Final-Recipient: rfc822;ali@barsoo.com',
        'Action: failed',
        'Status: 5.0.0',
        'Diagnostic-Code: smtp;550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup'
      ].join('\n'))
    }]
  });
  assert.equal(exchangeRecipientNotFound.isBounce, true);
  assert.equal(exchangeRecipientNotFound.recipient, 'ali@barsoo.com');
  assert.equal(exchangeRecipientNotFound.enhancedCode, '5.1.10');
  assert.equal(exchangeRecipientNotFound.classification, 'user_unknown');
  assert.equal(exchangeRecipientNotFound.recommendedAction, 'remove');
  assert.equal(exchangeRecipientNotFound.suppressionEligible, true);

  const suzanneBounce = await evaluateBounce({
    subject: 'Suzanne, Seeking a Sourcing Partner',
    text: 'This message was created automatically by mail delivery software. This is a permanent error. The following address(es) failed: suzannefun@sino.com host mxa-00a60501.gslb.pphosted.com SMTP error from remote mail server after RCPT TO:<suzannefun@sino.com>: 550 5.1.1 User Unknown',
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; mail.bahaso.org',
        'Action: failed',
        'Final-Recipient: rfc822; suzannefun@sino.com',
        'Status: 5.0.0',
        'Remote-MTA: dns; mxa-00a60501.gslb.pphosted.com',
        'Diagnostic-Code: smtp; 550 5.1.1 User Unknown'
      ].join('\n'))
    }]
  });
  assert.equal(suzanneBounce.recipient, 'suzannefun@sino.com');
  assert.equal(suzanneBounce.classification, 'user_unknown');
  assert.equal(suzanneBounce.recommendedAction, 'remove');
  assert.equal(suzanneBounce.suppressionEligible, true);

  const mimecastInvalidRecipient = await evaluateBounce({
    subject: 'Shuangming, Potential Sourcing Partnership',
    text: [
      'This message was created automatically by mail delivery software.',
      'A message that you sent could not be delivered to one or more of its recipients.',
      'This is a permanent error. The following address(es) failed:',
      'shuangming.xiong@cockram.com',
      '  host au-smtp-inbound-2.mimecast.com [103.96.22.26]',
      '  SMTP error from remote mail server after RCPT TO:<shuangming.xiong@cockram.com>:',
      '  550 Invalid Recipient - https://community.mimecast.com/docs/DOC-1369#550 [npJ5NnnXP2eGsOm2HwRXxA.au84]',
      '',
      'Reporting-MTA: dns; mail.bahaso.org',
      'Action: failed',
      'Final-Recipient: rfc822; shuangming.xiong@cockram.com',
      'Status: 5.0.0',
      'Remote-MTA: dns; au-smtp-inbound-2.mimecast.com',
      'Diagnostic-Code: smtp; 550 Invalid Recipient - https://community.mimecast.com/docs/DOC-1369#550 [npJ5NnnXP2eGsOm2HwRXxA.au84]'
    ].join(String.fromCharCode(10)),
    attachments: []
  });
  assert.equal(mimecastInvalidRecipient.isBounce, true);
  assert.equal(mimecastInvalidRecipient.recipient, 'shuangming.xiong@cockram.com');
  assert.equal(mimecastInvalidRecipient.smtpCode, '550');
  assert.equal(mimecastInvalidRecipient.enhancedCode, '5.0.0');
  assert.equal(mimecastInvalidRecipient.classification, 'user_unknown');
  assert.equal(mimecastInvalidRecipient.recommendedAction, 'remove');
  assert.equal(mimecastInvalidRecipient.suppressionEligible, true);

  const temporary = await evaluateBounce({
    subject: 'Delivery Status Notification (Failure)',
    text: '<person@example.com>: 450 4.2.0 Mailbox temporarily unavailable',
    attachments: []
  });
  assert.equal(temporary.isBounce, true);
  assert.equal(temporary.suppressionEligible, false);

  const senderBlock = await evaluateBounce({
    subject: 'Delivery Status Notification (Failure)',
    text: '550 5.7.1 Message rejected due to sender policy',
    attachments: []
  });
  assert.equal(senderBlock.suppressionEligible, false);

  const serverTimeout = await evaluateBounce({
    subject: 'Mail delivery failed: returning message to sender',
    text: 'This is a permanent error. The following address(es) failed: freddie.chan@vincorn.com host vincorn-com.mail.protection.outlook.com retry timeout exceeded',
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; mail.bahaso.org',
        'Action: failed',
        'Final-Recipient: rfc822; freddie.chan@vincorn.com',
        'Status: 5.0.0',
        'Remote-MTA: dns; vincorn-com.mail.protection.outlook.com',
        'Diagnostic-Code: smtp; retry timeout exceeded'
      ].join('\n'))
    }]
  });
  assert.equal(serverTimeout.isBounce, true);
  assert.equal(serverTimeout.recipient, 'freddie.chan@vincorn.com');
  assert.equal(serverTimeout.classification, 'server_error');
  assert.equal(serverTimeout.recommendedAction, 'retry');
  assert.equal(serverTimeout.suppressionEligible, false);
  const jaySpamBlock = await evaluateBounce({
    subject: '[SUSPECTED SPAM] Jay, Exploring a Sourcing Partnership',
    text: [
      'Your message to jayliu@nwd.com.hk could not be delivered.',
      'nwd.com.hk suspects your message is spam and rejected it.',
      'Status code: 550 5.7.350.',
      'Remote server returned message detected as spam -> 550 5.7.1 Message rejected as spam by Content Filtering.'
    ].join('\n'),
    attachments: [{
      contentType: 'message/delivery-status',
      content: Buffer.from([
        'Reporting-MTA: dns; TYNPR02MB9472.apcprd02.prod.outlook.com',
        'Action: failed',
        'Final-Recipient: rfc822; jayliu@nwd.com.hk',
        'Status: 5.7.350',
        'Diagnostic-Code: smtp; 550 5.7.350 Remote server returned message detected as spam -> 550 5.7.1 Message rejected as spam by Content Filtering.',
        'Remote-MTA: dns; NWDEXSEEDG01.nwd.nws'
      ].join('\n'))
    }]
  });
  assert.equal(jaySpamBlock.isBounce, true);
  assert.equal(jaySpamBlock.recipient, 'jayliu@nwd.com.hk');
  assert.equal(jaySpamBlock.smtpCode, '550');
  assert.equal(jaySpamBlock.enhancedCode, '5.7.350');
  assert.equal(jaySpamBlock.classification, 'spam_blocked');
  assert.equal(jaySpamBlock.recommendedAction, 'review');
  assert.equal(jaySpamBlock.suppressionEligible, false);

  const mailboxOverQuota = await evaluateBounce({
    subject: 'Ivan, An Enquiry About Sourcing',
    text: [
      'Hi. This is the qmail-send program at mx105.abchk.net.',
      'I am afraid I was not able to deliver your message to the following addresses.',
      'This is a permanent error; I have given up.',
      '<ivan@ivanwatches.com>:',
      'ivan@ivanwatches.com is over quota',
      '--- Below this line is a copy of the message.'
    ].join('\\n'),
    attachments: []
  });
  assert.equal(mailboxOverQuota.isBounce, true);
  assert.equal(mailboxOverQuota.recipient, 'ivan@ivanwatches.com');
  assert.equal(mailboxOverQuota.classification, 'mailbox_full');
  assert.equal(mailboxOverQuota.recommendedAction, 'retry');
  assert.equal(mailboxOverQuota.suppressionEligible, false);

  console.log('Bounce engine tests passed.');
}
run().catch(error => { console.error(error); process.exit(1); });
