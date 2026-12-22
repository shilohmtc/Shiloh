const {escapeHtml} = require('./workspaceShell');

function treatmentBookings(rows, profile) {
  if (!rows?.length) return '';
  const controls = rows.map(row => {
    const name = escapeHtml(row.name + ' · ' + row.duration_minutes + ' min');
    const person = escapeHtml(row.display_name);
    const label = profile ? name : person;
    const action = row.new_bookings ? 'Pause' : 'Resume';
    return `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:14px 0;border-top:1px solid var(--line);overflow-wrap:anywhere">
      <div><strong>${label}</strong><div>${row.new_bookings ? 'Enabled' : 'Paused'}</div></div>
      <button type="button" class="button" data-workspace-action="secondary" style="min-height:44px"
        data-treatment-bookings data-service="${escapeHtml(row.service_id)}" data-person="${escapeHtml(row.staff_id)}"
        data-context="${name} with ${person}" data-revision="${escapeHtml(row.booking_revision)}"
        data-enable="${String(!row.new_bookings)}" aria-label="${action} new bookings for ${label}">${action}</button>
    </div>`;
  }).join('');
  return `<section class="panel" id="new-bookings"><h2>New bookings</h2>
    <p>Pause a treatment to stop new bookings with this practitioner. Existing appointments and Workspace access stay the same. Other booking rules still apply.</p>
    ${controls}<p role="status" aria-live="polite" data-treatment-result></p></section>`;
}

function bindTreatmentBookings(csrf, requestId) {
  const panel = document.querySelector('#new-bookings');
  if (!panel) return;
  const status = panel.querySelector('[data-treatment-result]');
  let busy = false;
  panel.addEventListener('click', async event => {
    const button = event.target.closest('[data-treatment-bookings]');
    if (busy || !button) return;
    const {service,person,revision,context,enable} = button.dataset;
    const enabled = enable === 'true';
    const action = enabled ? 'Resume' : 'Pause';
    busy = true;
    try {
      if (!await window.ShilohConfirm({title:action+' new bookings?',copy:context+'. Existing appointments stay unchanged.',action,cancel:'Go back'})) return;
      status.textContent = 'Saving…';
      const response = await fetch('/calendar/services/'+service+'/practitioners/'+person+'/bookings',{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','Accept':'application/json','x-shiloh-csrf-token':await csrf()},
        body:JSON.stringify({enabled,expectedRevision:revision,requestId:requestId()}),
      });
      if (!response.ok || (await response.json()).enabled !== enabled) throw Error();
      window.location.reload();
    } catch {
      status.textContent = 'Could not confirm the change. Reload to check current availability.';
      status.scrollIntoView({block:'nearest'});
    } finally { busy = false; }
  });
}

module.exports = {treatmentBookings,bindTreatmentBookings};
