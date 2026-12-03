(() => {
  const form = document.getElementById('mailbox-wizard');
  if (!form) return;
  const panels = Array.from(form.querySelectorAll('[data-panel]'));
  const steps = Array.from(document.querySelectorAll('.wizard-steps li'));
  let active = 1;

  function show(step) {
    active = Math.max(1, Math.min(panels.length, step));
    panels.forEach((panel, index) => { panel.hidden = index + 1 !== active; });
    steps.forEach((item, index) => {
      item.classList.toggle('current', index + 1 === active);
      item.classList.toggle('complete', index + 1 < active);
    });
    const first = panels[active - 1].querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled])');
    if (first) first.focus({ preventScroll: true });
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  form.querySelectorAll('[data-next]').forEach(button => {
    button.addEventListener('click', () => {
      const current = panels[active - 1];
      const invalid = Array.from(current.querySelectorAll('input[required], select[required]'))
        .find(field => !field.checkValidity());
      if (invalid) {
        invalid.reportValidity();
        invalid.focus();
        return;
      }
      show(active + 1);
    });
  });

  form.querySelectorAll('[data-back]').forEach(button => {
    button.addEventListener('click', () => show(active - 1));
  });

  const security = form.elements.namedItem('encryption');
  const port = form.elements.namedItem('imap_port');
  if (security && port) security.addEventListener('change', () => {
    const defaults = { tls: 993, starttls: 143, none: 143 };
    if (defaults[security.value]) port.value = defaults[security.value];
  });

  const name = form.elements.namedItem('name');
  const preview = document.querySelector('.activation-summary strong');
  if (name && preview) name.addEventListener('input', () => {
    preview.textContent = name.value.trim() || 'Your mailbox';
  });

  show(1);
})();