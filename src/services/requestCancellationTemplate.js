'use strict';
const { createHmac } = require('node:crypto');
const { createBoundedJsonRequest } = require('./workspaceWhatsAppProviders');
const { optedIn, latestId } = require('./requestCancellationPreference');
const template = require('../../design/whatsapp-booking/request-cancellation-template.json');

function configuration(env) {
  const id = /^\d{5,30}$/;
  const cap = env.SHILOH_REQUEST_CANCEL_WHATSAPP_MAX_ATTEMPTS;
  if (env.SHILOH_REQUEST_CANCEL_WHATSAPP_ENABLED !== 'true' || !/^[1-9]\d{0,5}$/.test(cap || '')) return null;
  const phone = env.SHILOH_WHATSAPP_BOOKING_PHONE_ID;
  const account = env.SHILOH_REQUEST_CANCEL_WHATSAPP_WABA_ID;
  const approvedId = env.SHILOH_REQUEST_CANCEL_WHATSAPP_TEMPLATE_ID;
  const version = env.SHILOH_WHATSAPP_BOOKING_API_VERSION;
  const token = env.SHILOH_WHATSAPP_BOOKING_META_TOKEN;
  const key = env.SHILOH_WHATSAPP_BOOKING_PILOT_KEY;
  if (![phone, account, approvedId].every(value=>id.test(value || '')) ||
    !/^v\d{1,3}\.\d{1,2}$/.test(version || '') || !/^\S{1,4096}$/.test(token || '') ||
    !/^[a-f0-9]{64}$/i.test(key || '')) return null;
  return {phone,account,approvedId,version,token,key,cap:Number(cap)};
}

async function approved(request, get, root, config) {
  const inventory = async path => {
    const {ok,body} = await request(root+'/'+config.account+'/'+path,get);
    if (!ok || body?.error || body?.paging?.next || !Array.isArray(body?.data)) return [];
    return body.data;
  };
  const phones = await inventory('phone_numbers?fields=id&limit=100');
  if (phones.filter(p=>p.id===config.phone).length!==1) return false;
  const matches = await inventory('message_templates?name='+template.name+'&fields=id,name,language,status,category,components&limit=100');
  return matches.filter(t=>t.id===config.approvedId && t.name===template.name &&
    t.language===template.language && t.category==='UTILITY' && t.status==='APPROVED' &&
    t.components?.length===1 && t.components[0].type==='BODY' &&
    t.components[0].text===template.components[0].text).length===1;
}

// An appointment ID cannot supply a phone or arbitrary outgoing message.
// Revalidate a freshly committed cancellation, the original booking contact,
// current opt-in, unique verified identity, and the actual inbox notice.
async function eligible(db, appointmentId, clientId) {
  const { rows } = await db.query(`
    SELECT c.normalized_mobile AS mobile, a.starts_at, h.metadata->>'reason' AS reason
    FROM appointments a JOIN appointment_booking_approvals r ON r.appointment_id=a.id
    JOIN crm_v2_clients c ON c.id=a.crm_v2_client_id
    JOIN crm_audit_events h ON h.entity_type='appointment' AND h.entity_id=a.id
      AND h.action='calendar.appointment_cancelled'
      AND r.decision_note='request_cancelled_by_'||(h.metadata->>'cancelledBy')
      AND h.metadata->>'cancellationPermission'=(${latestId})::text
      AND h.actor_admin_id=r.decided_by_admin_id AND h.created_at=r.decided_at
    JOIN my_shiloh_push_notifications n ON n.crm_v2_client_id=c.id
      AND n.event_key='appointment-cancellation:'||a.id::text||':request'
    WHERE a.id=$1 AND c.id=$2 AND a.client_id IS NULL AND a.status='cancelled'
      AND r.status='declined' AND r.decision_note IN ('request_cancelled_by_client','request_cancelled_by_clinic')
      AND r.decided_at BETWEEN NOW()-INTERVAL '5 minutes' AND NOW()
      AND r.requested_crm_v2_client_id=c.id AND r.requested_client_phone=c.normalized_mobile
      AND c.status='active' AND c.profile_status='registered' AND c.mobile_verified_at IS NOT NULL
      AND c.normalized_mobile ~ '^27[678][0-9]{8}$' AND ${optedIn}
      AND NOT EXISTS (SELECT 1 FROM crm_v2_clients other WHERE other.id<>c.id
          AND other.status='active' AND other.normalized_mobile=c.normalized_mobile)
      AND NOT EXISTS (SELECT 1 FROM client_contacts WHERE normalized_value=c.normalized_mobile
          AND lower(contact_type) IN ('phone','telephone','mobile','whatsapp'))
      AND NOT EXISTS (SELECT 1 FROM appointment_group_members WHERE appointment_id=a.id)
    `, [appointmentId,clientId]);
  if (rows.length!==1 || !rows[0].reason?.trim() || rows[0].reason.length>120 ||
      /[\x00-\x1f\x7f]| {5}/.test(rows[0].reason)) return null;
  return rows[0];
}

async function notifyByTemplate({db,env,fetchImpl,appointmentId,clientId}) {
  const config = configuration(env);
  const request = createBoundedJsonRequest({fetchImpl});
  if (!config || !request) return 'unavailable';
  if (!await eligible(db,appointmentId,clientId)) return 'ineligible';
  const root='https://graph.facebook.com/'+config.version;
  const headers={Authorization:'Bearer '+config.token,'Content-Type':'application/json'};
  if (!await approved(request,{method:'GET',headers},root,config)) return 'template_unavailable';
  const key='booking-cancellation:'+appointmentId;
  const tx=await db.connect();
  let body;
  try {
    await tx.query('BEGIN');
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('shiloh-cancellation-template-budget',0))");
    await tx.query('SELECT id FROM crm_v2_clients WHERE id=$1 FOR UPDATE',[clientId]);
    const row=await eligible(tx,appointmentId,clientId);
    if (!row) { await tx.query('ROLLBACK'); return 'ineligible'; }
    const format = options=>new Intl.DateTimeFormat('en-ZA',{timeZone:'Africa/Johannesburg',...options}).format(new Date(row.starts_at));
    const values=[format({dateStyle:'long'}),format({timeStyle:'short',hour12:false}),row.reason.trim()];
    body=JSON.stringify({messaging_product:'whatsapp',to:row.mobile,type:'template',template:{
      name:template.name,language:{code:template.language},components:[
        {type:'body',parameters:values.map(text=>({type:'text',text}))},
      ],
    }});
    const fingerprint=createHmac('sha256',Buffer.from(config.key,'hex')).update('request-template:'+body).digest('hex');
    const claim=await tx.query(`INSERT INTO whatsapp_booking_deliveries(delivery_key,fingerprint)
      SELECT $1,$2 WHERE (SELECT count(*) FROM whatsapp_booking_deliveries
        WHERE delivery_key LIKE 'booking-cancellation:%')<$3
      ON CONFLICT(delivery_key) DO NOTHING RETURNING delivery_key`,[key,fingerprint,config.cap]);
    if (claim.rows.length!==1) { await tx.query('ROLLBACK'); return 'blocked'; }
    await tx.query('COMMIT');
  } catch(e) { await tx.query('ROLLBACK'); throw e; }
  finally { tx.release(); }
  // One attempt only, even after an interrupted response or provider timeout.
  try {
    const result=await request(root+'/'+config.phone+'/messages',{method:'POST',headers,body});
    const wamid=result.body?.messages?.[0]?.id;
    if (!result.ok || result.body?.error || !/^wamid\.[A-Za-z0-9+/_=-]{1,240}$/.test(wamid||'')) throw Error();
    await db.query("UPDATE whatsapp_booking_deliveries SET state='accepted',provider_message_id=$2 WHERE delivery_key=$1",[key,wamid]);
    return 'accepted';
  } catch {
    await db.query("UPDATE whatsapp_booking_deliveries SET state='uncertain' WHERE delivery_key=$1 AND state='sending'",[key]);
    return 'unconfirmed';
  }
}
// Only resume committed, recently authorised work with no attempt on record.
// A sending/uncertain claim is final for automatic delivery, including on restart.
async function reconcile({db,env,fetchImpl}) {
  if (!configuration(env)) return;
  const {rows}=await db.query(`SELECT h.entity_id AS appointment_id,a.crm_v2_client_id
    FROM crm_audit_events h JOIN appointments a ON a.id=h.entity_id
    WHERE h.entity_type='appointment' AND h.action='calendar.appointment_cancelled'
      AND h.metadata->>'cancellationPermission' IS NOT NULL
      AND h.created_at BETWEEN NOW()-INTERVAL '5 minutes' AND NOW()-INTERVAL '30 seconds'
      AND NOT EXISTS (SELECT 1 FROM whatsapp_booking_deliveries d
        WHERE d.delivery_key='booking-cancellation:'||a.id::text)
    ORDER BY h.id LIMIT 25`);
  for (const row of rows) {
    const status=await notifyByTemplate({db,env,fetchImpl,appointmentId:row.appointment_id,clientId:row.crm_v2_client_id});
    if (status==='template_unavailable') break;
  }
}
function startCancellationRecovery(options,log) {
  if (!configuration(options.env)) return null;
  let busy=false;
  const timer=setInterval(async()=>{
    if (busy) return;
    busy=true;
    try { await reconcile(options); }
    catch (_) { log.warn('Request cancellation WhatsApp recovery unavailable'); }
    finally { busy=false; }
  },60000);
  timer.unref();
  return timer;
}
module.exports={configuration,notifyByTemplate,reconcile,startCancellationRecovery};
