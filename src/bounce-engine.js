'use strict';

const EmailBounceParse = require('email-bounce-parser');
const { classify } = require('@postalsys/bounce-classifier');

const parser = new EmailBounceParse();
const PERMANENT_ADDRESS_LABELS = new Set(['user_unknown', 'invalid_address', 'mailbox_disabled']);
const RECIPIENT_ENHANCED_CODES = new Set(['5.1.1', '5.1.3', '5.1.10', '5.2.1']);
const PERMANENT_SMTP_CODES = new Set(['550', '551', '553']);

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().replace(/^<|>$/g, '').toLowerCase();
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return email;
}

function extractDsnFields(parsed) {
  const parts = parsed && parsed.attachments ? parsed.attachments : [];
  const dsn = parts.find(part => /message\/delivery-status/i.test(part.contentType || ''));
  const text = dsn
    ? (Buffer.isBuffer(dsn.content) ? dsn.content.toString('utf8') : String(dsn.content || ''))
    : String(parsed && parsed.text || '');
  const field = name => {
    const match = text.match(new RegExp('^' + name + ':\\s*(.+)$', 'im'));
    return match ? match[1].trim() : null;
  };
  return {
    action: field('Action'),
    status: field('Status'),
    diagnosticCode: field('Diagnostic-Code'),
    finalRecipient: field('Final-Recipient') || field('Original-Recipient')
  };
}

function permanentEvidence(smtpCode, enhancedCode, dsn) {
  const diagnostic = String(dsn.diagnosticCode || '');
  const diagnosticEnhanced = diagnostic.match(/\b([245]\.\d{1,3}\.\d{1,3})\b/);
  const enhancedStatus = diagnosticEnhanced && RECIPIENT_ENHANCED_CODES.has(diagnosticEnhanced[1])
    ? diagnosticEnhanced[1]
    : (String(enhancedCode || dsn.status || (diagnosticEnhanced && diagnosticEnhanced[1]) || '').match(/\b([245]\.\d{1,3}\.\d{1,3})\b/) || [])[1] || null;
  const smtp = String(smtpCode || diagnostic).match(/\b([245]\d\d)\b/);
  const basic = smtp ? smtp[1] : null;
  const action = String(dsn.action || '').toLowerCase();
  const recipientEnhanced = RECIPIENT_ENHANCED_CODES.has(enhancedStatus);
  const explicitInvalidRecipient = /\b(?:invalid|unknown|non[- ]existent)\s+recipient\b/i.test(diagnostic);
  const explicitPermanentAction = action === 'failed';
  return {
    smtpCode: basic,
    enhancedCode: enhancedStatus,
    corroborated: Boolean(
      PERMANENT_SMTP_CODES.has(basic) &&
      (recipientEnhanced || explicitInvalidRecipient) &&
      (!action || explicitPermanentAction)
    )
  };
}

async function evaluateBounce(parsedMail) {
  const text = [parsedMail.text || '', parsedMail.subject || ''].filter(Boolean).join('\n');
  const parserResult = parser.read(text);
  const dsn = extractDsnFields(parsedMail);
  const recipient = normalizeEmail(parserResult && parserResult.data && parserResult.data.recipient) ||
    normalizeEmail(dsn.finalRecipient && dsn.finalRecipient.replace(/^[^;]+;\s*/, ''));
  const error = parserResult && parserResult.data && parserResult.data.error || {};
  const parsedDiagnostic = [
    dsn.diagnosticCode,
    error.data && error.data.message,
    error.label,
    error.code && error.code.basic,
    error.code && error.code.enhanced
  ].filter(Boolean).join(' | ');
  const lines = String(parsedMail.text || '').split(String.fromCharCode(10));
  const recipientLine = recipient
    ? lines.findIndex(line => line.toLowerCase().includes(recipient))
    : -1;
  const contextualDiagnostic = recipientLine >= 0
    ? lines.slice(recipientLine, recipientLine + 3).join(' ').trim()
    : '';
  const classifierInput = dsn.diagnosticCode ||
    (error.data && error.data.message) || error.label || contextualDiagnostic;
  const diagnostic = (parsedDiagnostic || contextualDiagnostic).slice(0, 12000);
  let classifierResult = { label: 'unknown', confidence: 0, action: 'review' };
  if (classifierInput) classifierResult = await classify(String(classifierInput).slice(0, 12000));
  const evidence = permanentEvidence(error.code && error.code.basic, error.code && error.code.enhanced, dsn);
  const classifierLabel = classifierResult.label || 'unknown';
  // PostalSys may infer invalid_address from routing-only wording. That is not
  // recipient-specific proof: retain its raw output, but keep policy classification review-only.
  const diagnosticText = String(classifierInput || '');
  const routingFailure = /\\b(?:unrouteable|unroutable|no\\s+route\\s+to\\s+host|unable\\s+to\\s+route|routing\\s+(?:failure|error)|route\\s+unavailable)\\b/i.test(diagnosticText);
  const accessDenied = /\\baccess\\s+denied\\b/i.test(diagnosticText) &&
    (evidence.enhancedCode === '5.4.1' || /\\brecipient\\s+address\\s+rejected\\b/i.test(diagnosticText));
  const exchangeRecipientNotFound = evidence.enhancedCode === '5.1.10' &&
    /RESOLVER\.ADR\.RecipientNotFound/i.test(diagnosticText);
  const label = accessDenied ? 'policy_blocked' :
    (exchangeRecipientNotFound ? 'user_unknown' :
      (routingFailure && !evidence.corroborated ? 'unknown' : classifierLabel));
  const effectiveAction = exchangeRecipientNotFound ? 'remove' :
    (accessDenied ? 'review' : (classifierResult.action || 'review'));
  const recommendedAction = effectiveAction;
  const eligible = Boolean(
    parserResult && parserResult.bounce === true &&
    recipient &&
    PERMANENT_ADDRESS_LABELS.has(label) &&
    effectiveAction === 'remove' &&
    evidence.corroborated
  );
  return {
    isBounce: Boolean(parserResult && parserResult.bounce),
    recipient,
    smtpCode: evidence.smtpCode,
    enhancedCode: evidence.enhancedCode,
    classification: label,
    confidence: Number(classifierResult.confidence || 0),
    recommendedAction, 
    diagnostic,
    dsn,
    parserResult,
    classifierResult,
    suppressionEligible: eligible,
    suppressionDecision: eligible ? 'eligible_pending_remote_verification' : 'not_eligible'
  };
}

module.exports = { evaluateBounce, normalizeEmail, permanentEvidence };
