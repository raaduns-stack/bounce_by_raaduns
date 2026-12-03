'use strict';
(() => {
  const form = document.getElementById('campaignDbSourceForm');
  if (!form) return;
  const message = document.getElementById('campaignDbSourceMessage');
  const submit = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    message.textContent = 'Verifying TLS connection, read-only grants and allow-listed tables…';
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      data.schemaAllowlist = String(data.schemaAllowlist || '').split(',').map(x => x.trim()).filter(Boolean);
      data.tableAllowlist = String(data.tableAllowlist || '').split(',').map(x => x.trim()).filter(Boolean);
      const response = await fetch('/campaigns/standard/database', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data._csrf },
        body: JSON.stringify(data),
        credentials: 'same-origin'
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Database source registration failed.');
      message.textContent = 'Source #' + result.sourceId + ' verified. ' + result.visibleTables.length + ' allow-listed tables visible. ' + result.warning;
      form.reset();
      window.location.reload();
    } catch (error) {
      message.textContent = error.message || 'Unable to register source.';
    } finally {
      submit.disabled = false;
    }
  });
})();
