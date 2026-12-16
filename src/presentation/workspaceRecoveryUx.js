'use strict';

const {formatRand}=require('./currency');
const root='/calendar/workspace/recovery';
const states={open:'Contact required',contacted:'Contacted',waiting:'Awaiting reply',later:'Follow up later',declined:'Client declined',rebooked:'Rebooked',waived:'Follow-up waived'};
const filters={open:'Outstanding',due:'Due now',mine:'Assigned to me',reopening:'Reopening',history:'Resolved'};
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=value=>new Date(value).toLocaleString('en-ZA',{timeZone:'Africa/Johannesburg',dateStyle:'medium',timeStyle:'short'});
const option=(id,label,current)=>`<option value="${escape(id)}"${String(id)===String(current)?' selected':''}>${escape(label)}</option>`;

function deposit(d) {
  if(d?.state==='received'&&/^\d+\.\d{2}$/.test(d.amount)) return 'Deposit received · '+formatRand(d.amount)+(d.pending?' · Further proof pending':'');
  if(d?.state==='pending') return 'Deposit awaiting verification';
  return d?.state==='review'?'Deposit needs review':'Deposit status unavailable';
}
function card(item,model) {
  const {id,phone,assigned_id:owner}=item;
  const assignee=model.team.find(s=>String(s.id)===String(owner));
  const closed=['declined','rebooked','waived'].includes(item.state);
  const contact=String(owner)!==String(model.adminId)?'<small>Assign this follow-up to yourself before contacting the client.</small>':phone?`<a href="tel:+${phone}">Call</a><a href="https://wa.me/${phone}" rel="noopener noreferrer" target="_blank">WhatsApp</a>`:'<small>Verify contact details first.</small>';
  return `<article><div class="row"><strong class="tag">${escape(item.origin)}${item.origin==='No-show'?'':' cancellation'}</strong>
    <span>${closed?states[item.state]:(item.ready?'Due now':'Due '+date(item.due))}</span></div>
    ${item.group_id?`<h2>Group booking · ${item.members.length} cancelled</h2>
    <ul>${item.members.map(m=>`<li><strong>${escape(m.name)} · #${escape(m.id)}</strong><br>${date(m.starts)} · ${escape(m.treatment)} · ${escape(m.origin)}</li>`).join('')}</ul>
    <p>One follow-up for these cancellations. Check the booking contact and any replacement in Calendar before contacting anyone.</p>`:`<h2>${escape(item.name)} · #${id}</h2><strong>${escape(item.treatment)}</strong>
    <p>${date(item.starts_at)} · ${escape(item.practitioner||'Unassigned')}</p>
    <p>${escape(item.reason||'No reason recorded')}</p>
    ${model.values?'<p>'+deposit(item.deposit)+'</p>':''}`}
    <p>${states[item.state]} · ${escape(assignee?.display_name||(owner?'Reassign staff':'Unassigned'))}
    ${item.replacement_id?' · Booking #'+item.replacement_id:''}</p>
    ${item.canWaiveReplacement?`<div data-recovery-deposit="${escape(item.replacement_id)}" data-history="${escape(item.history_id)}">
      <button type="button">Waive deposit for #${escape(item.replacement_id)}</button>
      <p role="status"></p>
      <div hidden>
        <p>This may confirm the replacement booking. Treatment charges, payments and cancellation history stay unchanged.</p>
        <label><input type="checkbox"> I confirm the deposit waiver for this replacement booking.</label>
        <button type="button" disabled>Confirm deposit waiver</button>
        <button type="button">Keep deposit</button>
      </div></div>`:''}
    ${item.log.length?`<details><summary>Follow-up history (${item.log.length})</summary>${item.log.map(e=>`<p>${date(e.created_at)} · ${escape(e.display_name)} · ${states[e.state]}<br>${escape(e.note)}</p>`).join('')}</details>`:''}
    ${closed?'':`${item.group_id?'':`<div class="row">${contact}${model.canBook?`<a href="/calendar/book?client=${item.client_id}">Reschedule</a>`:''}</div>`}
    ${item.matches.length?'<p><strong>Possible rebooking</strong> · Check the appointment before contacting this client.</p>':''}
    <details><summary>Update follow-up</summary>
    <form method="post" action="/calendar/workspace/recovery" data-history="${item.history_id}" data-client="${item.client_id}" data-revision="${item.revision}"${item.group_id?` data-group-key="${escape(item.groupKey)}"`: ''}>
    <label>Assigned to<select name="assigned"><option value="">Unassigned</option>${model.team.map(s=>option(s.id,s.display_name,owner)).join('')}</select></label>
    <label>Outcome<select name="state">${Object.entries(states).filter(([k])=>k!=='rebooked'||item.matches.length).map(([k,v])=>option(k,k==='waived'?'Waive follow-up':v,item.state)).join('')}</select></label>
    <label data-when="later">Reminder date<input type="date" name="reminder" value="${escape(item.reminder)}"></label>
    <label data-when="rebooked">Confirm replacement appointment<select name="replacement"><option value="">Choose booking</option>${item.matches.map(m=>option(m.id,'#'+m.id+' · '+date(m.starts_at))).join('')}</select></label>
    <label><input type="checkbox" name="reopening"${item.reopening?' checked':''}> Include in reopening list</label>
    <label data-when="waived"><input type="checkbox" name="confirmWaiver"> Close this follow-up without changing the booking or payments.</label>
    <label>Staff note (optional)<textarea name="note" maxlength="400" rows="2"></textarea></label>
    <small>${item.group_id?'This updates one shared follow-up only. No messages or payments are sent.':'Rescheduling creates a separate booking. Saving does not message the client or change a deposit. Rebooked, declined and waived move to Resolved.'}</small>
    <button>Save follow-up</button><p role="status"></p></form></details>`}
    </article>`;
}
function renderRecovery(model) {
  const {counts,items,page,filter,values}=model;
  const metric=(title,value)=>`<div><strong>${value}</strong>${title}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Client recovery &amp; follow-ups · Shiloh Workspace</title>
  <style>
  *{box-sizing:border-box}body{margin:0;background:#f4f5ef;color:#19352c;font:16px/1.5 system-ui}
  main{max-width:1080px;margin:auto;padding:18px}h1,h2,p{margin:10px 0}h1{text-wrap:balance;font-size:clamp(24px,4vw,36px);line-height:1.2}h2{font-size:20px}
  article,.metrics{padding:18px;background:#fffdfa;border:1px solid #ccd6ce;border-radius:16px;overflow-wrap:anywhere;min-width:0}
  .metrics,section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,350px),1fr));gap:14px;align-items:start}
  .metrics{grid-template-columns:repeat(auto-fit,minmax(130px,1fr));background:#e3eee6}.metrics strong{display:block;font-size:21px}
  .row,nav{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:12px 0}
  a,button,summary{display:inline-flex;align-items:center;min-height:44px;border:1px solid #345b4b;padding:8px 13px;border-radius:10px;text-decoration:none;color:#204534;font:inherit;font-weight:600;cursor:pointer}
  summary{display:list-item;border:0;padding-left:0;text-decoration:underline}button,[aria-current]{background:#214d3d;color:white}
  label,button,small{display:block;margin:12px 0}select,textarea,input[type=date]{display:block;width:100%;min-height:44px;font:inherit;color:inherit;background:white;border:1px solid #607469;border-radius:7px;padding:7px}
  .tag{background:#f9ead1;color:#683c14;padding:4px 10px;border-radius:12px}small{font-size:14px}
  :focus-visible{outline:3px solid #a24416;outline-offset:3px}[hidden]{display:none}
  </style></head><body><main><a href="/calendar/workspace">← Dashboard</a>
  <h1>Client recovery &amp; follow‑ups</h1>
  <p>Cancellations and no-shows from 1 December 2026 (SAST). Cases stay open until the clinic resolves them.</p>
  <div class="metrics">${metric('Due now',counts.due)}${metric('Rebooked',model.rebooked)}${metric('Rebooked share',counts.open+counts.history?Math.round(100*model.rebooked/(counts.open+counts.history))+'%':'—')}
  ${values?metric('Open booking value',values[0]==null?'Unknown':formatRand(values[0]))+metric('Rebooked original value',values[1]==null?'Unknown':formatRand(values[1])):''}</div>
  <p>Outstanding · ${model.origins.map(([name,n])=>name+' '+n).join(' · ')}</p>
  <small>Rebooked share includes all tracked cases. Values use original prices and do not indicate payment. Check for a new booking before contacting a client.</small>
  <nav aria-label="Follow-up lists">${Object.entries(filters).map(([k,label])=>`<a href="?list=${k}"${filter===k?' aria-current="page"':''}>${label} (${counts[k]})</a>`).join('')}</nav>
  <section aria-label="Follow-ups">${items.map(i=>card(i,model)).join('')||'<p>No follow-ups in this list.</p>'}</section>
  <nav aria-label="Pages">${page>1?`<a href="?list=${filter}&amp;page=${page-1}">Previous</a>`:''}
  ${counts[filter]>page*10?`<a href="?list=${filter}&amp;page=${page+1}">Next</a>`:''}</nav></main>
  <script src="${root}.js"></script></body></html>`;
}
function recoveryClient() {
  for(const panel of document.querySelectorAll('[data-recovery-deposit]')){
    const [review,confirm,cancel]=panel.querySelectorAll('button');
    const box=panel.querySelector('input'),details=panel.querySelector('div'),status=panel.querySelector('[role=status]');
    const id=panel.dataset.recoveryDeposit,url='/calendar/payments/appointments/'+id;
    let decision;
    box.onchange=()=>{confirm.disabled=!box.checked;};
    cancel.onclick=()=>{
      decision=null;
      details.hidden=true;
      box.checked=false;
      confirm.disabled=true;
      status.textContent='';
      review.disabled=false;
      review.focus();
    };
    review.onclick=async()=>{
      review.disabled=true;
      status.textContent='Checking deposit…';
      try{
        const response=await fetch(url+'/state',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw Error();
        const model=await response.json(),subject=model.subject,req=model.deposit?.requirement,members=model.deposit?.scope?.members;
        const due=Number(req?.required_amount)-Number(req?.net_paid||0);
        if(!model.authority?.canWaiveDeposit||subject.final||subject.groupId||model.priceReview||model.paymentReview||
           model.deposit?.applicable!==true||req?.state!=='awaiting'||!(due>0)||!req.id||!subject.pricingRevision||
           members?.length!==1||String(members[0].appointmentId)!==id||String(subject.appointmentId)!==id)throw Error();
        decision={operationId:crypto.randomUUID(),recoveryHistory:panel.dataset.history,requirementId:String(req.id),
          expectedRevision:subject.pricingRevision,confirmed:true};
        status.textContent='Booking #'+id+' · '+members[0].clientName+' · '+members[0].serviceName+' · Deposit due R'+due.toFixed(2);
        details.hidden=false;
        box.focus();
      }catch{
        status.textContent='Could not verify an eligible replacement deposit. Check the booking in Payments.';
        review.disabled=false;
      }
    };
    confirm.onclick=async()=>{
      if(!decision||!box.checked||confirm.disabled)return;
      confirm.disabled=cancel.disabled=box.disabled=true;
      status.textContent='Recording deposit waiver…';
      try{
        const post=(path,data,headers={})=>fetch(path,{method:'POST',cache:'no-store',credentials:'same-origin',
          headers:{'Content-Type':'application/json',Accept:'application/json',...headers},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
        const csrf=await post('/calendar/staff-auth/csrf',{});
        const token=(await csrf.json()).csrfToken;
        if(!csrf.ok||!token)throw Error();
        const result=await post(url+'/deposit/waive',decision,{'X-Shiloh-CSRF-Token':token});
        if(result.status!==201||!result.headers.get('content-type')?.includes('application/json'))throw Error();
        status.textContent='Deposit waived for booking #'+id+'.';
        review.hidden=true;
      }catch{
        status.textContent='Could not confirm this waiver. Check Payments before trying again.';
      }
      details.hidden=true;
    };
  }
  for(const form of document.forms) {
    function update(){
      for(const label of form.querySelectorAll('[data-when]')){
        label.hidden=label.dataset.when!==form.elements.state.value;
        if(label.hidden&&label.dataset.when==='waived') form.elements.confirmWaiver.checked=false;
        label.querySelector('input,select').required=!label.hidden;
      }
    }
    form.onchange=update;
    update();
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector('button'), status=form.querySelector('[role=status]');
      if(button.disabled)return;
      button.disabled=true;
      status.textContent='Saving…';
      const body={...form.dataset,...Object.fromEntries(new FormData(form)),confirmWaiver:form.elements.confirmWaiver.checked,reopening:form.elements.reopening.checked};
      const request=(url,data,headers={})=>fetch(url,{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json',Accept:'application/json',...headers},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
      try {
        const csrf=await request('/calendar/staff-auth/csrf',{});
        const token=(await csrf.json()).csrfToken;
        if(!csrf.ok||!token)throw Error();
        const saved=await request('/calendar/workspace/recovery',body,{'x-shiloh-csrf-token':token});
        if(!saved.ok||(await saved.json()).saved!==true)throw Error();
        location.reload();
      }catch{
        status.textContent='Could not confirm the update. Refresh and check the history before trying again.';
        button.disabled=false;
      }
    };
  }
}
module.exports={renderRecovery,script:()=>`(${recoveryClient.toString()})();`};
