const { isOrganiserContactGuest } = require('../services/crmV2GuestProfile');
const { localPhoneInput } = require('./southAfricanPhone');
const { workspaceErrorRecoveryClientScript } = require('./workspaceErrorRecovery');
const { confirmationClientScript } = require('./workspaceConfirmation');
const { escapeHtml } = require('./workspaceShell');
const { SHILOH_UX_TOKENS } = require('./shilohUxTokens');

const MANAGE_STYLE = `[data-client-management] .button[data-workspace-action]:disabled{background:${SHILOH_UX_TOKENS.color.surfaceSubtle};color:${SHILOH_UX_TOKENS.color.inkMuted};border-color:${SHILOH_UX_TOKENS.color.border};opacity:1;cursor:not-allowed}[data-client-editor][hidden],[data-client-display][hidden],[data-client-edit-start][hidden],[data-client-edit-form][hidden]{display:none!important}.client-edit-trigger{margin-top:8px}.client-profile-controls{margin-top:16px}.client-more-options{margin-top:20px;font-size:.8rem}.client-more-options summary{cursor:pointer;min-height:44px;padding:12px 0}.client-more-options .button{margin-top:12px}[data-client-editor]{font-size:.8rem;min-width:0}[data-client-editor] input,[data-client-editor] select{min-width:0}.profile-heading>div{min-width:0}.profile-heading [data-client-editor]{min-width:min(260px,100%)}[data-editing="true"] .profile-field:has([data-client-editor])>span,[data-editing="true"] .contact-card:has([data-client-editor]) .eyebrow{display:none}.client-home:not([data-client-home-section="overview"]) .client-profile-controls,.client-home:not([data-client-home-section="overview"]) .client-edit-trigger{display:none}.client-manage-panel{background:#fffdf9;border:1px solid #dce3dd;border-radius:17px;padding:17px;margin-bottom:12px;box-shadow:0 8px 28px rgba(32,50,43,.07)}.client-edit-summary{min-height:44px;cursor:pointer;font-size:1rem;font-weight:750;display:list-item;padding:10px 0}.client-edit-summary:focus-visible{outline:3px solid #315f4d;outline-offset:3px}.client-manage-panel h2{margin:3px 0 12px;font-size:1.15rem}.client-manage-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.client-manage-grid .wide{grid-column:span 2}.client-manage-actions{display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin-top:12px}.client-manage-status{min-height:20px;margin:0 0 12px;padding:8px 10px;border-radius:9px;background:#e7eee9;font-size:.78rem}.client-manage-status:empty{display:none}.client-manage-status[data-tone="error"]{background:#f5ebe6;color:#8a4138}.client-manage-status[data-tone="working"]{background:#f5eee5;color:#8a623d}.button.danger{border-color:#d9b4b0;color:#8a4138;background:#f5ebe6}.manage-note{font-size:.75rem;color:#56685f;line-height:1.5;margin:8px 0 0}@media(max-width:700px){[data-clients-list-view]{display:flex;flex-direction:column}[data-clients-list-view]>.client-manage-panel{order:-1;margin-top:0}[data-clients-list-view]>.search-panel{order:-2}.client-manage-grid{grid-template-columns:1fr}.client-manage-grid .wide{grid-column:span 1}.client-manage-actions{display:grid;grid-template-columns:1fr}.client-manage-actions .button{width:100%}}`;

function isTenantClientBase(model) {
  return model?.authority?.clientScope?.kind === 'tenant_staff';
}

function decorate(html) {
  return String(html || '')
    .replace('</style>', `${MANAGE_STYLE}</style>`)
    .replace('</head>', '<script src="/calendar/clients/manage.js" defer></script></head>')
    .replace('<span class="truth-note">View only</span>', '<span class="truth-note">Client management</span>');
}

function injectClientListManagement(html, model) {
  if (model?.manageAllowed !== true) return html;
  const tenant = isTenantClientBase(model);
  const note = tenant
    ? 'Adds this person to your client list. If Shiloh already knows this mobile number, the same client profile is used without exposing another client list.'
    : 'Adds this person to the clinic client list. If Shiloh already knows this mobile number, the existing client profile is used.';
  const panel = `<section class="client-manage-panel" data-client-create-panel data-tenant-client-base="${tenant ? 'true' : 'false'}"><details data-client-create-details><summary class="client-edit-summary">Add client</summary><p class="client-manage-status" role="status" aria-live="polite" data-client-operation-status></p><form data-client-create-form><div class="client-manage-grid"><div class="field"><label for="new-client-name">Full name</label><input id="new-client-name" name="name" required maxlength="120" autocomplete="name"></div><div class="field"><label for="new-client-mobile">Mobile number</label><input id="new-client-mobile" name="mobile" required inputmode="tel" autocomplete="tel" placeholder="082 123 4567"></div></div><div class="client-manage-actions"><button data-workspace-action="create" class="button primary" type="submit">Add client</button></div></form><p class="manage-note">${escapeHtml(note)}</p></details></section>`;
  return decorate(html)
    .replace('<main data-clients-list-view>', `<main data-clients-list-view data-tenant-client-base="${tenant ? 'true' : 'false'}">${panel}`)
    .replace('This page is view only. Client editing and messaging are not available here.', tenant
      ? 'This list contains only your clients. Client profile changes are available here; messaging remains separately controlled.'
      : 'Client profile changes are available to authorized staff. Messaging remains separately controlled.');
}

function genderOptions(current) {
  const value = String(current || '');
  const choices = [['female', 'Female'], ['male', 'Male']];
  // Keep the recorded value in FormData when another profile field is edited.
  // A hidden selected option preserves it without offering it as a new choice.
  const retained = choices.some(([choice]) => choice === value) ? ''
    : `<option value="${escapeHtml(value)}" selected hidden>${escapeHtml(value ? value.replace(/_/g, ' ') + ' (recorded)' : 'Not recorded')}</option>`;
  return retained + choices.map(([choice, label]) => `<option value="${choice}"${value === choice ? ' selected' : ''}>${label}</option>`).join('');
}

function injectClientDetailManagement(html, model) {
  if (model?.manageAllowed !== true || !model?.client) return html;
  const client = model.client;
  const organiserGuest = isOrganiserContactGuest(client);
  const active = String(client.status || '') === 'active';
  const tenant = isTenantClientBase(model);
  const deleteAllowed = !tenant && model.authority?.deleteAllowed === true;
  const removeLabel = tenant ? 'Remove from my clients' : 'Delete client';
  const note = tenant
    ? 'Profile changes update this person’s Shiloh profile. Removing them from your clients does not delete the person, their appointment history, or any other clinic relationship.'
    : 'Deleting permanently removes an unlinked client profile and cannot be undone. Profiles linked to appointments, payments, app accounts or other clinic records cannot be deleted.';
  const fields = {
    name: `<label class="field" data-client-editor hidden for="edit-client-name">Name<input form="client-profile-edit" id="edit-client-name" name="name" required maxlength="120" value="${escapeHtml(client.name || '')}"></label>`,
    mobile: `<label class="field" data-client-editor hidden for="edit-client-mobile">Mobile<input form="client-profile-edit" id="edit-client-mobile" name="mobile"${organiserGuest ? '' : ' required'} inputmode="tel" value="${escapeHtml(localPhoneInput(client.normalized_mobile))}"></label>`,
    dob: `<label class="field" data-client-editor hidden for="edit-client-dob">Date of birth<input form="client-profile-edit" id="edit-client-dob" name="dateOfBirth" type="date" value="${escapeHtml(client.date_of_birth || '')}"></label>`,
    gender: `<label class="field" data-client-editor hidden for="edit-client-gender">Gender<select form="client-profile-edit" id="edit-client-gender" name="gender">${genderOptions(client.gender)}</select></label>`,
  };
  let result = decorate(html).replace('<section class="profile-panel"', `<section data-client-management data-client-id="${escapeHtml(client.id)}" data-client-revision="${escapeHtml(client.revision || '')}" data-tenant-client-base="${tenant ? 'true' : 'false'}" class="profile-panel"`);
  for (const [key, field] of Object.entries(fields)) {
    result = result.replace(new RegExp('(<(?:h2|strong) data-client-display="' + key + '">[\\s\\S]*?</(?:h2|strong)>)'), '$1' + field);
  }
  const controls = `<button type="button" class="button client-edit-trigger" data-workspace-action="edit" data-client-edit-start aria-expanded="false" aria-controls="client-profile-edit">Edit profile</button>`;
  const pilot = !tenant && deleteAllowed && model.authority.businessRole === 'owner' && model.staffPilotCard;
  const pilotAction = pilot ? `<section aria-label="Staff test profile"><button type="button" class="button danger" data-workspace-action="danger" data-pilot-delete ${pilot.eligible ? '' : 'disabled aria-describedby="pilot-delete-reason"'}>Delete test profile</button>${pilot.eligible ? '' : `<p id="pilot-delete-reason">${escapeHtml(pilot.reason)}</p>`}</section>` : '';
  const actions = `<div class="client-profile-controls"><p class="client-manage-status" role="status" aria-live="polite" data-client-operation-status></p><form id="client-profile-edit" data-client-edit-form hidden><div class="client-manage-actions"><button data-workspace-action="primary" class="button primary" type="submit">Save changes</button><button class="button" data-workspace-action="secondary" type="button" data-client-edit-cancel>Cancel</button></div></form>${pilotAction}${!pilot && (tenant ? active : deleteAllowed) ? `<details class="client-more-options"><summary>More options</summary><p class="manage-note">${escapeHtml(note)}</p><button data-workspace-action="danger" class="button danger" type="button" data-client-archive data-client-permanent-delete="${deleteAllowed ? 'true' : 'false'}">${escapeHtml(removeLabel)}</button></details>` : ''}</div>`;
  return result.replace('</h2>', '</h2>' + controls).replace(/(<div class="contact-card" data-client-app-status>[\s\S]*?<\/small><\/div><\/div>)/, '$1' + actions);

}

function workspaceClientsManageClientScript() {
  return workspaceErrorRecoveryClientScript() + confirmationClientScript() + `(function(){'use strict';
if(window.ShilohClientManagementReady)return;window.ShilohClientManagementReady=true;
var API='/calendar/clients',AUTH='/calendar/staff-auth';
function one(s,r){return(r||document).querySelector(s);}function rid(){if(window.crypto&&typeof window.crypto.randomUUID==='function')return window.crypto.randomUUID();return'C'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2);}
function status(message,tone){var el=one('[data-client-operation-status]');if(!el)return;window.ShilohErrorRecovery.render(el,message,tone);}
async function csrf(){var r=await fetch(AUTH+'/csrf',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','Accept':'application/json'},body:'{}'});if(!r.ok)throw window.ShilohErrorRecovery.failure({},r,'Your secure staff session needs to be refreshed.');var j=await r.json();if(!j.csrfToken)throw new Error('A secure action token could not be issued.');return j.csrfToken;}
async function post(path,payload){var token=await csrf();var r=await fetch(API+path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','Accept':'application/json','X-Shiloh-Csrf-Token':token},body:JSON.stringify(payload)});var j={};try{j=await r.json();}catch(_e){}if(!r.ok){var e=new Error(j.error||'The client change could not be completed.');e.code=j.code;e.status=r.status;throw e;}return j;}
var create=one('[data-client-create-form]');if(create)create.addEventListener('submit',async function(ev){ev.preventDefault();status('Adding client…','working');var f=new FormData(create);try{var result=await post('/create',{requestId:rid(),name:f.get('name'),mobile:f.get('mobile')});window.location.assign(API+'/'+encodeURIComponent(result.clientId));}catch(e){status(e,'error');}});
var manage=one('[data-client-management]'),edit=one('[data-client-edit-form]');if(manage&&edit){var id=manage.dataset.clientId,revision=manage.dataset.clientRevision,tenant=manage.dataset.tenantClientBase==='true';var start=one('[data-client-edit-start]'),cancel=one('[data-client-edit-cancel]'),saving=false;
function editing(on){edit.hidden=!on;manage.querySelectorAll('[data-client-editor]').forEach(function(el){el.hidden=!on;});manage.querySelectorAll('[data-client-display]').forEach(function(el){el.hidden=on;});manage.dataset.editing=String(on);start.hidden=on;start.setAttribute('aria-expanded',String(on));if(on)one('#edit-client-name').focus();else start.focus();}
var pilotButton=one('[data-pilot-delete]',manage);
if(pilotButton&&!pilotButton.disabled)pilotButton.addEventListener('click',async function(){
  if(saving)return;
  saving=true;
  try {
    if(!await window.ShilohConfirm({title:'Delete test profile #'+id+'?',copy:'Permanently delete this exact staff test profile? Workspace checks its linked history again before deleting.',cancel:'Keep profile',action:'Delete test profile #'+id}))return;
    pilotButton.disabled=true;
    var key=pilotButton.dataset.requestId || rid();
    pilotButton.dataset.requestId=key;
    await post('/'+encodeURIComponent(id)+'/reset-staff-pilot-profile',{requestId:key,expectedRevision:revision,confirmation:'DELETE PILOT PROFILE #'+id});
    window.location.assign(API);
  } catch(error){status(error,'error');}
  finally{saving=false;pilotButton.disabled=false;}
});
if(start)start.addEventListener('click',function(){editing(true);});
if(cancel)cancel.addEventListener('click',function(){if(saving)return;edit.reset();status('','');editing(false);});
edit.addEventListener('submit',async function(ev){ev.preventDefault();if(saving)return;saving=true;status('Saving client…','working');var f=new FormData(edit);var controls=Array.from(edit.elements);controls.forEach(function(el){el.disabled=true;});try{await post('/'+encodeURIComponent(id)+'/update',{requestId:rid(),expectedRevision:revision,name:f.get('name'),mobile:f.get('mobile'),dateOfBirth:f.get('dateOfBirth')||null,gender:f.get('gender')||null});window.location.reload();}catch(e){status(e,'error');}finally{saving=false;controls.forEach(function(el){el.disabled=false;});}});var archive=one('[data-client-archive]'),deleting=false,deleteRequestId=null;if(archive)archive.addEventListener('click',async function(){if(deleting||saving)return;deleting=true;var permanent=archive.dataset.clientPermanentDelete==='true';try{var question=permanent?'Permanently delete this client profile? This cannot be undone. Deletion is blocked if appointments, payments, app accounts or other retained records are linked.':'Remove this person from your client list? Their Shiloh profile and other clinic relationships will not be deleted.';if(!(await window.ShilohConfirm({title:permanent?'Permanently delete client?':'Remove client from your list?',copy:question,cancel:'Keep client',action:permanent?'Delete permanently':'Remove client'})))return;archive.disabled=true;status(permanent?'Deleting client…':'Removing client…','working');if(!deleteRequestId)deleteRequestId=rid();await post('/'+encodeURIComponent(id)+(permanent?'/delete':'/archive'),{requestId:deleteRequestId,expectedRevision:revision,...(permanent?{confirmation:'DELETE'}:{})});window.location.assign(permanent?API:API+'?status=archived');}catch(e){status(e,'error');}finally{deleting=false;archive.disabled=false;}});}

})();`;
}

module.exports = { injectClientListManagement, injectClientDetailManagement, workspaceClientsManageClientScript };
