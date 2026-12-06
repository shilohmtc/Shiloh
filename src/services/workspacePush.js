'use strict';

const dns = require('node:dns').promises;
const { pool } = require('../db/pool');
const logger = require('../lib/logger');
const { resolveCalendarAuthority } = require('./calendarAuthorization');
const { isDerivedGlobalCoordinator, listUnresolvedBookingRequests } = require('./workspaceBookingRequestRouting');
const { validEndpoint, parseVapid, vapidAuthorization, safePushRequest, boundedPushTimeoutMs } = require('./myShilohPush');

function previewField(value, limit, placeholder) {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!clean || clean.toLowerCase() === placeholder) return '';
  const letters = Array.from(clean);
  return letters.length > limit ? letters.slice(0, limit - 1).join('').trimEnd() + '…' : clean;
}

function bookingRequestPreview(request) {
  // Group queue cards use aggregate labels. Use the authenticated card for the breakdown.
  if (request.groupId || request.members?.length) return '';
  const client = previewField(request.clientName, 80, 'client');
  const treatment = previewField(request.serviceName, 112, 'shiloh appointment');
  return client && treatment ? client + ' requested ' + treatment + '.' : '';
}

function createWorkspacePushService({ db=pool, env=process.env, send=safePushRequest, resolveHost=(...args)=>dns.lookup(...args), listBookingRequests=listUnresolvedBookingRequests }={}) {
  async function coordinator(adminId) {
    const id=Number(adminId);
    if (!Number.isSafeInteger(id)||id<=0) return null;
    const principal=await resolveCalendarAuthority(db,id);
    return isDerivedGlobalCoordinator(principal) ? principal : null;
  }
  async function permitted(adminId) {
    return Boolean(await coordinator(adminId));
  }
  function config() {
    try { const key=parseVapid(env); return { configured:Boolean(key),publicKey:key?.publicKey||null }; }
    catch (_error) { return { configured:false,publicKey:null }; }
  }
  async function subscribe({adminId,endpoint,p256dh,auth}) {
    if (!await permitted(adminId)) return { enabled:false };
    const target=validEndpoint(endpoint);
    if (!target||!config().configured||!/^[-_A-Za-z0-9]{20,256}$/.test(String(p256dh||''))||!/^[-_A-Za-z0-9]{8,128}$/.test(String(auth||''))) throw new Error('Invalid Workspace notification subscription');
    await db.query(`INSERT INTO workspace_push_subscriptions(admin_id,endpoint,p256dh,auth,enabled,last_notification_id,updated_at)
      VALUES($1,$2,$3,$4,TRUE,COALESCE((SELECT MAX(id) FROM workspace_push_notifications WHERE admin_id=$1),0),NOW())
      ON CONFLICT(endpoint) DO UPDATE SET admin_id=$1,p256dh=$3,auth=$4,enabled=TRUE,
      last_notification_id=COALESCE((SELECT MAX(id) FROM workspace_push_notifications WHERE admin_id=$1),0),updated_at=NOW()`,[Number(adminId),target,p256dh,auth]);
    return { enabled:true };
  }
  async function unsubscribe({adminId,endpoint}) {
    const target=validEndpoint(endpoint);
    if (target) await db.query(`UPDATE workspace_push_subscriptions SET enabled=FALSE,updated_at=NOW() WHERE admin_id=$1 AND endpoint=$2`,[Number(adminId),target]);
    return { enabled:false };
  }
  async function status({adminId,endpoint}) {
    if (!await permitted(adminId)) return { enabled:false };
    const target=validEndpoint(endpoint);
    if (!target) return { enabled:false };
    // Read only: never consume pending notifications or reveal another account's registration.
    const result=await db.query(`SELECT id FROM workspace_push_subscriptions WHERE admin_id=$1 AND endpoint=$2 AND enabled=TRUE LIMIT 1`,[Number(adminId),target]);
    return { enabled:result.rowCount>0 };
  }
  async function pending({adminId,endpoint}) {
    const principal = await coordinator(adminId);
    if (!principal) return { count:0 };
    const target=validEndpoint(endpoint);
    if (!target) return { count:0 };
    const rows=await db.query(`SELECT id,last_notification_id FROM workspace_push_subscriptions WHERE admin_id=$1 AND endpoint=$2 AND enabled=TRUE LIMIT 1`,[Number(adminId),target]);
    if (!rows.rowCount) return { count:0 };
    const sub=rows.rows[0];
    const events=await db.query(`SELECT id,event_key,(created_at>=NOW()-INTERVAL '15 minutes' AND created_at<=NOW()) AS recent FROM workspace_push_notifications WHERE admin_id=$1 AND id>$2 AND created_at>NOW()-INTERVAL '7 days' ORDER BY id LIMIT 5`,[Number(adminId),Number(sub.last_notification_id)]);
    if (events.rowCount) await db.query(`UPDATE workspace_push_subscriptions SET last_notification_id=GREATEST(last_notification_id,$2) WHERE id=$1`,[sub.id,events.rows.at(-1).id]);
    // Match My Shiloh's freshness window. A full page may omit newer categories; keep that alert generic.
    const describe = events.rowCount < 5 && events.rows.every(event => event.recent === true);
    const eventCategories = describe ? events.rows.map(event => /^(planning|handoff|booking_request):[1-9]\d*$/.exec(String(event.event_key || ''))?.[1]) : [];
    const categories = eventCategories.every(Boolean) ? [...new Set(eventCategories)] : [];
    const context = { count:events.rowCount, categories };
    if (context.count !== 1 || categories[0] !== 'booking_request') return context;
    const appointmentId = Number(events.rows[0].event_key.split(':')[1]);
    if (!Number.isSafeInteger(appointmentId)) return context;
    try {
      // Use the same scoped queue as Workspace, including its grouped request card.
      // Add only the approved display text for a single identifiable booking.
      const requests = await listBookingRequests({ db, principal });
      const request = requests.find(item => item.appointmentId === appointmentId
        || item.members?.some(member => member.appointmentId === appointmentId));
      if (request?.effectiveStatus === 'pending') {
        context.bookingRequestId = request.appointmentId;
        const preview = bookingRequestPreview(request);
        if (preview) context.bookingRequestPreview = preview;
      }
    } catch (error) {
      logger.warn({ err:error }, 'Workspace booking alert context unavailable');
    }
    return context;
  }
  async function queue(eventKey, { adminIds = null } = {}) {
    const result = { queued: 0, accepted: 0, failed: 0 };
    const allowed = adminIds === null ? null : new Set(adminIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0));
    if (!/^(planning|handoff|booking_request):[1-9]\d*$/.test(String(eventKey||''))) return result;
    const vapid=parseVapid(env);
    if (!vapid) return result;
    const subscriptions=await db.query(`SELECT id,admin_id,endpoint FROM workspace_push_subscriptions WHERE enabled=TRUE ORDER BY id LIMIT 100`);
    const recipients=new Map();
    for (const sub of subscriptions.rows) {
      const adminId=Number(sub.admin_id);
      if (allowed && !allowed.has(adminId)) continue;
      if (!recipients.has(adminId)) {
        if (!await permitted(adminId)) { recipients.set(adminId,false); continue; }
        const inserted=await db.query(`INSERT INTO workspace_push_notifications(admin_id,event_key) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id`,[adminId,eventKey]);
        recipients.set(adminId,inserted.rowCount>0);
        if (inserted.rowCount > 0) result.queued += 1;
      }
      if (!recipients.get(adminId)) continue;
      try {
        const response=await send(sub.endpoint,{headers:{ Authorization:vapidAuthorization(sub.endpoint,vapid), TTL:'300', Urgency:'normal' },resolveHost,timeoutMs:boundedPushTimeoutMs(env)});
        const gone=response.status===404||response.status===410;
        if (response.ok) result.accepted += 1; else result.failed += 1;
        await db.query(`UPDATE workspace_push_subscriptions SET last_push_status=$2,enabled=CASE WHEN $3 THEN FALSE ELSE enabled END,updated_at=NOW() WHERE id=$1`,[sub.id,response.ok?'accepted':`rejected_${response.status}`,gone]);
      } catch (error) { result.failed += 1; logger.warn({ err:error, subscriptionId:sub.id },'Workspace push wake failed'); }
    }
    return result;
  }
  return { permitted,config,subscribe,unsubscribe,status,pending,queue };
}

const defaultService=createWorkspacePushService();
async function queueWorkspaceAlert(key) {
  try { await defaultService.queue(key); } catch (error) { logger.warn({err:error},'Workspace push alert unavailable'); }
}
module.exports={ createWorkspacePushService,queueWorkspaceAlert };
