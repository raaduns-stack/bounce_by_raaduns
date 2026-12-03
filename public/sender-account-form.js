'use strict';
(() => {
  const form = document.getElementById('sender-account-form');
  if (!form) return;
  const transport = document.getElementById('sender-transport');
  const provider = document.getElementById('sender-provider');
  const smtpSection = document.getElementById('sender-smtp-section');
  const apiSection = document.getElementById('sender-api-section');
  const oauthSection = document.getElementById('sender-oauth-section');
  const host = document.getElementById('sender-host');
  const port = document.getElementById('sender-port');
  const apiProvider = document.getElementById('sender-api-provider');
  const apiSecret = document.getElementById('sender-api-secret');
  const submitButton = form.querySelector('button[type="submit"]');
  const bounceToggle = document.getElementById('sender-add-bounce');
  const bounceSection = form.querySelector('.sender-bounce-link-section');
  const bounceFields = document.getElementById('sender-bounce-fields');
  const presets = {
    custom_smtp: ['', 587, 'starttls', 'Enter your SMTP hostname'],
    gmail_smtp: ['smtp.gmail.com', 587, 'starttls'],
    microsoft_smtp: ['smtp.office365.com', 587, 'starttls'],
    amazon_ses_smtp: ['', 587, 'starttls', 'Enter the regional SES SMTP endpoint'],
    sendgrid_smtp: ['smtp.sendgrid.net', 587, 'starttls'],
    mailgun_smtp: ['', 587, 'starttls', 'smtp.mailgun.org (US) or smtp.eu.mailgun.org (EU)'],
    brevo_smtp: ['smtp-relay.brevo.com', 587, 'starttls']
  };
  function setProvider(value, applyPreset) {
    const isOAuth = value === 'gmail_oauth' || value === 'microsoft_oauth';
    const isApi = value === 'provider_api' || value.endsWith('_api');
    const isHiddenTransport = isApi || isOAuth;
    transport.value = isOAuth ? 'oauth' : isApi ? 'provider_api' : 'smtp';
    smtpSection.hidden = isHiddenTransport;
    apiSection.hidden = !isApi;
    if (oauthSection) oauthSection.hidden = !isOAuth;
    if (bounceSection) bounceSection.hidden = isOAuth;
    if (isOAuth && bounceToggle && bounceToggle.checked) { bounceToggle.checked = false; bounceToggle.dispatchEvent(new Event('change')); }
    provider.disabled = isHiddenTransport;
    provider.required = !isHiddenTransport;
    host.disabled = port.disabled = isHiddenTransport;
    document.getElementById('sender-security').disabled = isHiddenTransport;
    form.querySelector('[name="username"]').disabled = isHiddenTransport;
    form.querySelector('[name="secret"]').disabled = isHiddenTransport;
    apiProvider.disabled = !isApi;
    apiProvider.required = isApi;
    apiSecret.disabled = !isApi;
    apiSecret.required = isApi && !form.querySelector('[name="id"]').value;
    if (!isApi && !isOAuth) {
      provider.value = value;
      if (applyPreset && presets[value]) {
        const p = presets[value];
        host.value = p[0];
        host.placeholder = p[3] || p[0] || 'Enter your SMTP hostname';
        port.value = String(p[1]);
        document.getElementById('sender-security').value = p[2];
      }
    }
    form.action = isOAuth
      ? '/sender/accounts/oauth/' + (value === 'gmail_oauth' ? 'google' : 'microsoft') + '/start'
      : '/sender/accounts/save';
    if (submitButton) submitButton.textContent = isOAuth
      ? (value === 'gmail_oauth' ? 'Continue with Google' : 'Continue with Microsoft')
      : form.querySelector('[name="id"]').value ? 'Save connection' : 'Save sender connection';
    document.querySelectorAll('.sender-provider-card[data-provider]').forEach(card => card.classList.toggle('selected', card.dataset.provider === value));
  }
  if (bounceToggle && bounceFields) {
    const bounceInputs = [...bounceFields.querySelectorAll('input,select')];
    const imapUsername = bounceFields.querySelector('[name="imap_username"]');
    const imapName = bounceFields.querySelector('[name="imap_name"]');
    const senderEmail = form.querySelector('[name="sender_email"]');
    const senderName = form.querySelector('[name="name"]');
    const syncBounceFields = () => {
      bounceFields.hidden = !bounceToggle.checked;
      bounceInputs.forEach(input => {
        input.disabled = !bounceToggle.checked;
        input.required = bounceToggle.checked;
      });
      if (bounceToggle.checked && imapUsername && !imapUsername.value && senderEmail) imapUsername.value = senderEmail.value;
      if (bounceToggle.checked && imapName && !imapName.value && senderName) imapName.value = senderName.value + ' — Bounce inbox';
    };
    bounceToggle.addEventListener('change', syncBounceFields);
    if (senderEmail) senderEmail.addEventListener('input', () => { if (imapUsername && !imapUsername.dataset.userEdited) imapUsername.value = senderEmail.value; });
    if (imapUsername) imapUsername.addEventListener('input', () => { imapUsername.dataset.userEdited = '1'; });
    syncBounceFields();
  }
  document.querySelectorAll('.sender-provider-card[data-provider]').forEach(card => card.addEventListener('click', () => {
    setProvider(card.dataset.provider, true);
    const target = card.dataset.provider === 'provider_api' || card.dataset.provider.endsWith('_api')
      ? apiSection
      : card.dataset.provider.endsWith('_oauth') ? oauthSection : smtpSection;
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  provider.addEventListener('change', () => setProvider(provider.value, true));
  const initial = transport.value === 'provider_api' ? (apiProvider.value || 'provider_api') : provider.value;
  setProvider(initial, false);
})();