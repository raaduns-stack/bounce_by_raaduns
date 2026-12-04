(() => {
  'use strict';
  const history = document.getElementById('seed-run-history');
  if (!history) return;
  let busy = false;
  const update = async () => {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const response = await fetch('/sender/seeds/progress', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok) return;
      const payload = await response.json();
      for (const run of payload.runs || []) {
        const card = history.querySelector('[data-seed-run-id="' + run.id + '"]');
        if (!card) continue;
        const done = card.querySelector('[data-seed-done]');
        const progress = card.querySelector('[data-seed-progress]');
        if (done) done.textContent = run.completed;
        if (progress) progress.style.width = (run.total ? Math.min(100, Math.round(run.completed / run.total * 100)) : 0) + '%';
        const values = { inbox: run.inbox, spam: run.spam, 'not-found': run.notFound, failed: run.failed, awaiting: run.awaitingImap, unsupported: run.unsupported };
        for (const [key, value] of Object.entries(values)) { const node = card.querySelector('[data-seed-' + key + ']'); if (node) node.textContent = value; }
        const status = card.querySelector('.seed-run-title .seed-state');
        if (status && status.textContent.trim().toLowerCase() !== run.status.replace(/_/g, ' ')) {
          status.textContent = run.status.replace(/_/g, ' ');
          status.className = 'seed-state seed-state-' + run.status.toLowerCase().replace(/[^a-z_]/g, '-');
        }
        const count = card.querySelector('.seed-evidence-count');
        if (count) count.textContent = run.records + ' records';
      }
    } catch (_) { /* Keep the last successfully rendered state during transient network errors. */ }
    finally { busy = false; }
  };
  update();
  const timer = window.setInterval(update, 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); });
  window.addEventListener('pagehide', () => window.clearInterval(timer), { once: true });
})();
