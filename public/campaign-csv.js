'use strict';
(function () {
  const root = document.getElementById('campaignCsvFile');
  if (!root) return;
  const token = document.getElementById('campaignCsvCsrf')?.value || '';
  const file = root, campaign = document.getElementById('campaignCsvCampaign');
  const mapping = document.getElementById('campaignCsvMapping'), message = document.getElementById('campaignCsvMessage');
  const summary = document.getElementById('campaignCsvSummary'), sample = document.getElementById('campaignCsvSample'), commit = document.getElementById('campaignCsvImport');
  const maps = [...mapping.querySelectorAll('[data-csv-map]')];
  let csv = '', preview = null;
  function showMessage(text, error) {
    message.hidden = !text; message.textContent = text;
    message.className = 'campaign-alert ' + (error ? 'error' : 'success');
  }
  function validate() { commit.disabled = !(preview && campaign.value && maps[0].value); }
  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]); }
  async function previewFile() {
    preview = null; commit.disabled = true; mapping.hidden = true; showMessage('', false);
    const selected = file.files[0]; if (!selected) return;
    if (!selected.name.toLowerCase().endsWith('.csv') || selected.size > 5242880) { showMessage('Choose a CSV file no larger than 5 MB.', true); return; }
    csv = await selected.text();
    try {
      const response = await fetch('/campaigns/standard/preview', { method:'POST', headers:{ 'Content-Type':'text/csv', 'X-CSRF-Token':token, 'X-Campaign-Id':campaign.value || '0' }, body:csv });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Preview failed.');
      preview = data;
      for (const element of maps) {
        const suggested = data.suggestedMapping[element.dataset.csvMap] || '';
        element.innerHTML = '<option value="">Not mapped</option>' + data.headers.map(header => '<option value="' + escapeHtml(header) + '"' + (header === suggested ? ' selected' : '') + '>' + escapeHtml(header) + '</option>').join('');
      }
      mapping.hidden = false;
      summary.textContent = data.rows.toLocaleString() + ' rows · ' + (data.bytes / 1024).toFixed(1) + ' KB · columns: ' + data.headers.join(', ');
      sample.innerHTML = data.sample.length ? `<div class="table-scroll"><table class="sender-accounts-table"><thead><tr>${data.headers.map(header => `<th>${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${data.sample.map(row => `<tr>${data.headers.map(header => `<td>${escapeHtml(row[header] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div><small>Sample preview · first ${data.sample.length} rows</small>` : '';
      validate();
    } catch (error) { showMessage(error.message, true); }
  }
  file.addEventListener('change', previewFile);
  maps.forEach(element => element.addEventListener('change', validate));
  campaign.addEventListener('change', () => { if (file.files[0]) previewFile(); });
  commit.addEventListener('click', async () => {
    commit.disabled = true; showMessage('Importing and checking the authoritative suppression list…', false);
    try {
      const headers = { 'Content-Type':'text/csv', 'X-CSRF-Token':token, 'X-Campaign-Id':campaign.value, 'X-File-Name':file.files[0].name, 'X-Email-Column':maps[0].value, 'X-Name-Column':maps[1].value, 'X-Phone-Column':maps[2].value };
      const response = await fetch('/campaigns/standard/import', { method:'POST', headers, body:csv });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Import failed.');
      showMessage('Import committed · Run #' + data.runId + ' · ' + data.eligible + ' eligible · ' + data.suppressed + ' suppressed · ' + data.duplicates + ' duplicates · ' + data.invalid + ' invalid. Source file was not retained.', false);
      file.value = ''; mapping.hidden = true; preview = null; csv = '';
    } catch (error) { showMessage(error.message, true); commit.disabled = false; }
  });
})();
