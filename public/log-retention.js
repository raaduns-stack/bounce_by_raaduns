'use strict';
(function () {
  const page = document.querySelector('.retention-page');
  if (!page) return;

  // Inline scripts are disallowed by the production Content Security Policy.
  // This external same-origin script owns the retention page interactions.
  page.addEventListener('click', function (event) {
    const reveal = event.target.closest('.retention-reveal-action');
    const cancel = event.target.closest('.retention-cancel-action');

    if (reveal) {
      const panel = reveal.parentElement.querySelector('.retention-inline-confirm');
      if (!panel) return;
      panel.hidden = false;
      reveal.setAttribute('aria-expanded', 'true');
      reveal.hidden = true;
    }

    if (cancel) {
      const wrap = cancel.closest('.retention-inline-delete');
      if (!wrap) return;
      const panel = wrap.querySelector('.retention-inline-confirm');
      const trigger = wrap.querySelector('.retention-reveal-action');
      if (panel) panel.hidden = true;
      if (trigger) {
        trigger.hidden = false;
        trigger.setAttribute('aria-expanded', 'false');
      }
    }
  });

  const search = page.querySelector('.retention-mailbox-search');
  const options = [...page.querySelectorAll('.retention-mailbox-option')];
  const radios = [...page.querySelectorAll('input[name="scope_all_mailboxes"]')];

  function syncMailboxScope() {
    const selected = page.querySelector('input[name="scope_all_mailboxes"]:checked');
    page.classList.toggle('show-mailbox-picker', Boolean(selected && selected.value === '0'));
  }

  radios.forEach(radio => radio.addEventListener('change', syncMailboxScope));
  if (search) {
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      options.forEach(option => {
        option.hidden = !option.textContent.toLowerCase().includes(query);
      });
    });
  }
  syncMailboxScope();
})();
