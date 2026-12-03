'use strict';
(() => {
  const table = document.getElementById('bounce-records-table');
  if (!table) return;
  const params = new URLSearchParams(window.location.search);
  const rows = document.getElementById('records-row-count');
  const density = document.getElementById('records-density');
  const modal = document.getElementById('record-modal');
  const modalCard = modal.querySelector('.record-modal');
  const modalBody = document.getElementById('record-modal-body');
  const modalTitle = document.getElementById('record-modal-title');
  const modalSubtitle = document.getElementById('record-modal-subtitle');
  let lastTrigger = null;
  let activeRequest = 0;
  rows.addEventListener('change', event => { params.set('rows', event.target.value); params.delete('page'); window.location.search = params.toString(); });
  density.addEventListener('change', event => { params.set('density', event.target.value); window.location.search = params.toString(); });
  document.querySelectorAll('[data-column]').forEach(input => input.addEventListener('change', () => {
    const index = ({recipient:1,mailbox:2,classification:3,smtp:4,detected:5,suppression:6,scan:7})[input.dataset.column];
    table.querySelectorAll('tr').forEach(row => { if (row.cells[index]) row.cells[index].classList.toggle('column-hidden', !input.checked); });
  }));
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined && text !== null) node.textContent = String(text); return node; };
  const section = (title, description) => { const wrap=el('section','record-modal-section'); wrap.append(el('h3','',title)); if(description) wrap.append(el('p','record-modal-help',description)); return wrap; };
  const field = (grid, label, value) => { const item=el('div','record-modal-field'); item.append(el('span','',label),el('strong','',value == null || value === '' ? '—' : value)); grid.append(item); };
  const json = (container, label, value) => {
    const details=el('details','record-json record-modal-json'); const summary=el('summary','',label);
    const pre=el('pre','',value == null ? 'No stored evidence' : (typeof value === 'string' ? value : JSON.stringify(value,null,2)));
    details.append(summary,pre); container.append(details);
  };
  const openModal = async (id, trigger) => {
    lastTrigger=trigger; activeRequest += 1; const requestId=activeRequest;
    modal.hidden=false; document.body.classList.add('record-modal-open'); modalCard.focus();
    modalTitle.textContent='Bounce record #'+id; modalSubtitle.textContent='Loading persisted diagnostic and suppression evidence…';
    modalBody.replaceChildren(el('p','detail-loading','Loading diagnostic evidence…'));
    try {
      const response=await fetch('/bounce-records/api/'+encodeURIComponent(id),{headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store'});
      const record=await response.json(); if(!response.ok) throw new Error(record.error||'Unable to load record details.');
      if(requestId!==activeRequest || modal.hidden) return;
      modalSubtitle.textContent=(record.recipient_email||'Recipient not extracted')+' · '+(record.mailbox_name||'Mailbox removed');
      modalBody.replaceChildren();
      const classificationKey=String(record.classification||'unknown');
      const classification=classificationKey.replace(/_/g,' ');
      const suppressionEligible=record.suppression_eligible===true || record.suppression_eligible===1 || String(record.suppression_eligible)==='1';
      const suppression=String(record.suppression_status||(suppressionEligible?'eligible':'not_eligible')).replace(/_/g,' ');
      const summary=section('Assessment','The classification and suppression result below are the values persisted by Bounce.');
      const badges=el('div','record-modal-badges');
      const tone=['user_unknown','invalid_address','mailbox_disabled'].includes(classificationKey)?'address':['ip_blacklisted','spam_blocked','policy_blocked','auth_failure','relay_denied'].includes(classificationKey)?'sender':['mailbox_full','greylisting','rate_limited','server_error'].includes(classificationKey)?'temporary':'neutral';
      badges.append(el('span','classification-pill '+tone,classification),el('span','suppression-pill '+(record.suppression_status==='dry_run_eligible'?'review':'muted'),suppression));
      summary.append(badges);
      const assessment=el('div','record-modal-assessment');
      field(assessment,'Suppression eligible',suppressionEligible ? 'Yes' : 'No');
      field(assessment,'Dry-run outcome',record.suppression_status||'Not recorded');
      field(assessment,'Matched subscriber ID',record.subscriber_id);
      field(assessment,'Previous subscriber status',record.subscriber_previous_status);
      field(assessment,'Suppression checked',record.suppression_checked_at);
      field(assessment,'Suppression error',record.suppression_error);
      summary.append(assessment); modalBody.append(summary);
      const diag=section('Bounce diagnostic','SMTP response and diagnostic text captured during processing.');
      const diagGrid=el('div','record-modal-grid');
      field(diagGrid,'Recipient',record.recipient_email); field(diagGrid,'SMTP code',record.smtp_code);
      field(diagGrid,'Enhanced status code',record.enhanced_code); field(diagGrid,'Detected at',record.created_at);
      field(diagGrid,'Mailbox',record.mailbox_name); field(diagGrid,'Mailbox address',record.mailbox_address);
      diag.append(diagGrid); const diagnostic=el('div','record-diagnostic-text',record.diagnostic||'No diagnostic text was stored.');
      diag.append(el('h4','','Original diagnostic'),diagnostic); modalBody.append(diag);
      const source=section('Source message trace','Identifiers retained by Bounce for mailbox-level traceability.');
      const sourceGrid=el('div','record-modal-grid');
      field(sourceGrid,'Message-ID',record.message_id); field(sourceGrid,'IMAP UID',record.message_uid);
      field(sourceGrid,'UIDVALIDITY',record.uid_validity); field(sourceGrid,'Bounce record ID',record.id);
      source.append(sourceGrid);
      if(Array.isArray(record.scan_ids)&&record.scan_ids.length){const links=el('div','record-detail-links');record.scan_ids.forEach(scanId=>{const a=el('a','','Open scan run #'+scanId);a.href='/scan-history/'+encodeURIComponent(scanId);links.append(a);});source.append(links);}
      else source.append(el('p','record-modal-help','Legacy record — no scan-run association is stored.'));
      modalBody.append(source);
      const parser=section('Parser evidence','Structured parser output saved when this bounce was processed.');
      json(parser,'View parser output',record.parser_result); modalBody.append(parser);
      const classifier=section('Classifier evidence','Classification details and decision signals returned by the configured classifier.');
      json(classifier,'View classifier output',record.classifier_result); modalBody.append(classifier);
      modalBody.append(el('p','record-modal-note','The original raw email body is not part of the currently persisted record detail. This inspection shows the diagnostic, parser/classifier results and message identifiers that Bounce has stored.'));
    } catch(error) {
      if(requestId!==activeRequest || modal.hidden) return;
      modalSubtitle.textContent='Record details unavailable'; modalBody.replaceChildren(el('p','record-modal-error',error.message||'Unable to load record details.'));
    }
  };
  const closeModal = () => { if(modal.hidden)return; activeRequest+=1; modal.hidden=true; document.body.classList.remove('record-modal-open'); if(lastTrigger && document.contains(lastTrigger))lastTrigger.focus(); };
  table.addEventListener('click',event=>{const trigger=event.target.closest('[data-record-id]');if(trigger)openModal(trigger.dataset.recordId,trigger);});
  modal.querySelectorAll('[data-modal-close]').forEach(button=>button.addEventListener('click',closeModal));
  modal.addEventListener('click',event=>{if(event.target===modal)closeModal();});
  document.addEventListener('keydown',event=>{
    if(modal.hidden)return;
    if(event.key==='Escape'){event.preventDefault();closeModal();return;}
    if(event.key==='Tab'){
      const focusable=[...modal.querySelectorAll('button,a[href],summary,[tabindex="0"]')].filter(node=>!node.disabled && node.offsetParent!==null);
      if(!focusable.length){event.preventDefault();modalCard.focus();return;}
      const first=focusable[0],last=focusable[focusable.length-1];
      if(document.activeElement===modalCard){event.preventDefault();(event.shiftKey?last:first).focus();return;}
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    }
  });
})();
