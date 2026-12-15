'use strict';

const { pool } = require('../db/pool');
const { resolveCalendarAuthority } = require('./calendarAuthorization');
const { evaluateClientReadAuthority } = require('./workspaceClients');
const { evaluateClientManageAuthority } = require('./workspaceClientMutations');
const { isDerivedGlobalCoordinator,coordinationScopeForPrincipal } = require('./workspaceBookingRequestRouting');
const { createBookingPaymentService } = require('./bookingPayments');

function eligible(p) {
  return Boolean(p && isDerivedGlobalCoordinator(p) && p.service_scope === 'all_services'
    && p.permissions?.['booking:update'] === true && p.permissions['appointment:view'] === true
    && evaluateClientReadAuthority([p])?.clientScope.kind === 'clinic'
    && evaluateClientManageAuthority([p])?.clientScope.kind === 'clinic');
}
async function permitted(db,principal) {
  return eligible(principal) && (await coordinationScopeForPrincipal(db,principal)).kind==='global';
}
function reject(status = 409) {
  throw Object.assign(new Error('Recovery unavailable'), { recoveryStatus:status });
}
const services = alias => `ARRAY(SELECT service_id FROM appointment_services WHERE appointment_id=${alias}.id ORDER BY service_id)`;
const source = `
 FROM appointments a
 JOIN crm_v2_clients c ON c.id=a.crm_v2_client_id AND c.status='active'
 JOIN LATERAL (SELECT * FROM appointment_status_history
   WHERE appointment_id=a.id AND to_status=a.status AND from_status IS DISTINCT FROM to_status
   ORDER BY changed_at DESC,id DESC LIMIT 1) h ON true
 LEFT JOIN appointment_booking_approvals approval ON approval.appointment_id=a.id
 LEFT JOIN LATERAL (SELECT * FROM workspace_recovery_events WHERE history_id=h.id
   ORDER BY id DESC LIMIT 1) e ON true
 WHERE h.changed_at >= TIMESTAMPTZ '2026-12-01 00:00:00 Africa/Johannesburg'
 AND a.status IN ('cancelled','no_show') AND a.client_id IS NULL
 AND (e.id IS NULL OR e.client_id=c.id)
 AND EXISTS (SELECT 1 FROM crm_v2_client_relationships cr WHERE cr.client_id=c.id
   AND cr.relationship_type='clinic' AND cr.owner_staff_id IS NULL AND cr.status='active')
 AND NOT EXISTS (SELECT 1 FROM appointment_group_members gm WHERE gm.appointment_id=a.id)
 AND (approval.status IS DISTINCT FROM 'declined' OR approval.decision_note IN
 ('request_cancelled_by_client','request_cancelled_by_clinic'))`;
const origin = `CASE WHEN a.status='no_show' THEN 'No-show'
 WHEN approval.decision_note='request_cancelled_by_client' OR h.changed_by ~ '^(client|client_session|crm_v2_client)(:|$)' THEN 'Client'
 WHEN approval.decision_note='request_cancelled_by_clinic' OR h.changed_by ~ '^(admin|staff_admin):' THEN 'Clinic'
 ELSE 'Unspecified' END`;
const queue = `WITH cases AS (
 SELECT a.id, h.id AS history_id, c.id AS client_id, c.name, h.changed_at, a.starts_at,
 CASE WHEN c.normalized_mobile ~ '^27[678][0-9]{8}$' AND c.mobile_verified_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM crm_v2_clients other WHERE other.id<>c.id AND other.status='active'
     AND other.normalized_mobile=c.normalized_mobile) THEN c.normalized_mobile END AS phone,
 h.reason, ${origin} AS origin, coalesce(e.id,0) AS revision,e.assigned_id,
 coalesce(e.state,'open') AS state, e.reminder::text,e.created_at AS last_update,
 coalesce(e.reopening,coalesce(h.reason,'') ~* '(holiday (closure|season)|closed for (the )?holidays)') AS reopening,
 coalesce((SELECT string_agg(service_name_snapshot,' + ' ORDER BY position) FROM appointment_services WHERE appointment_id=a.id),a.title) AS treatment,
 (SELECT string_agg(staff_name_snapshot,', ' ORDER BY position) FROM appointment_staff WHERE appointment_id=a.id) AS practitioner,
 CASE WHEN a.currency='ZAR' THEN a.total_price END AS price, e.replacement_id
 ${source}
 ), timed AS (SELECT *,CASE WHEN state='later' THEN reminder::timestamp AT TIME ZONE 'Africa/Johannesburg'
 WHEN state IN ('contacted','waiting') THEN last_update+interval '7 days'
 WHEN origin='Client' THEN changed_at+interval '48 hours'
 WHEN origin='No-show' THEN (date_trunc('day',changed_at AT TIME ZONE 'Africa/Johannesburg')+interval '1 day') AT TIME ZONE 'Africa/Johannesburg'
 ELSE changed_at END AS due FROM cases)
 SELECT *,due<=now() AS ready FROM timed
 ORDER BY (origin='Clinic') DESC,due,id`;
const candidates = `SELECT b.id,b.starts_at FROM appointments b JOIN appointments a ON a.id=$1
 WHERE b.crm_v2_client_id=a.crm_v2_client_id AND b.client_id IS NULL AND b.id<>a.id
 AND b.created_at>$2 AND b.status IN ('confirmed','scheduled','completed')
 AND NOT EXISTS (SELECT 1 FROM appointment_booking_approvals r WHERE r.appointment_id=b.id AND r.status IS DISTINCT FROM 'approved')
 AND NOT EXISTS (SELECT 1 FROM appointment_group_members WHERE appointment_id=b.id)
 AND NOT EXISTS (SELECT 1 FROM workspace_recovery_events WHERE replacement_id=b.id)
 AND cardinality(${services('a')})>0 AND ${services('a')}=${services('b')}`;

function createRecovery(db=pool, payments=createBookingPaymentService()) {
  async function list(principal, filter='open', page=1) {
    if (!await permitted(db,principal)) reject(403);
    const rows=(await db.query(queue)).rows;
    const closed=r=>['rebooked','declined','waived'].includes(r.state);
    const open=rows.filter(r=>!closed(r));
    const views={open, due:open.filter(r=>r.ready), reopening:open.filter(r=>r.reopening),
      mine:open.filter(r=>String(r.assigned_id)===String(principal.id)), history:rows.filter(closed)};
    const selected=Object.hasOwn(views,filter)?views[filter]:open;
    const items=selected.slice((page-1)*10,page*10);
    const possible=(await db.query(`SELECT a.id,a.display_name,a.staff_id,a.active AS admin_active,
      s.status AS staff_status,a.business_role,a.permissions,a.calendar_scope,a.service_scope
      FROM staff_admin_accounts a LEFT JOIN staff s ON s.id=a.staff_id WHERE a.active ORDER BY a.display_name`)).rows.filter(eligible);
    const team=[];
    for(const member of possible) if(await permitted(db,member)) team.push(member);
    const waiverTargets=new Set();
    if(items.some(item=>item.replacement_id)&&principal.permissions['payment:collect']===true) {
      const targets=await require('./workspaceDepositAttention').list({principal});
      for(const target of targets||[]) if(target.canWaiveDeposit && target.members.length===1)
        waiverTargets.add(String(target.appointmentId));
    }
    for(const item of items) {
      item.canWaiveReplacement=waiverTargets.has(String(item.replacement_id));
      item.log=(await db.query(`SELECT e.state,e.note,e.created_at,a.display_name FROM workspace_recovery_events e
        JOIN staff_admin_accounts a ON a.id=e.actor_id WHERE history_id=$1 AND client_id=$2 ORDER BY e.id DESC`,
      [item.history_id,item.client_id])).rows;
      if(!closed(item)) item.matches=(await db.query(candidates+' ORDER BY b.starts_at DESC',[item.id,item.changed_at])).rows;
      if(principal.permissions['payment:view']===true) {
        try {
          const summary=await payments.getSummary({adminId:principal.id,appointmentId:item.id},{includeDeposit:true});
          if(summary?.available) item.deposit=summary.deposit;
        } catch { /* Never infer funds from the appointment price. */ }
      } else delete item.price;
    }
    return {items,page,filter,team,adminId:principal.id,origins:['Clinic','Client','No-show','Unspecified'].map(k=>[k,open.filter(r=>r.origin===k).length]),counts:Object.fromEntries(Object.entries(views).map(([k,v])=>[k,v.length])),
      rebooked:rows.filter(r=>r.state==='rebooked').length,
      canBook:principal.permissions['appointment:create']===true,
      values:principal.permissions['payment:view']===true?['open','rebooked'].map(k=>{
        const group=k==='open'?open:rows.filter(r=>r.state===k);
        return group.every(r=>r.price!=null)?group.reduce((s,r)=>s+Math.round(Number(r.price)*100),0)/100:null;
      }):null};
  }
  async function save(adminId, input) {
    const {confirmWaiver,history,revision,assigned,state,reminder,note,reopening,replacement,client}=input||{};
    if(![revision,assigned,reminder,replacement].every(v=>typeof v==='string') || ![history,client].every(v=>typeof v==='string'&&/^[1-9]\d{0,17}$/.test(v)) ||
      !/^\d{1,18}$/.test(revision)|| !['open','waiting','later','contacted','declined','rebooked','waived'].includes(state)
      ||typeof note!=='string'||note.length>400||typeof reopening!=='boolean'
      ||(assigned!==''&&!/^[1-9]\d{0,17}$/.test(assigned))
      ||(state==='later'&&!/^\d{4}-\d{2}-\d{2}$/.test(reminder))
      ||(state==='rebooked'&&!/^[1-9]\d{0,17}$/.test(replacement))) reject(422);
    if(state==='waived' && confirmWaiver!==true) reject(422);
    const tx=await db.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SET LOCAL lock_timeout = '3s'");
      for(const id of [...new Set([String(adminId),assigned].filter(Boolean))].sort()) {
        await tx.query('SELECT id FROM staff_admin_accounts WHERE id=$1 FOR SHARE',[id]);
        if(!await permitted(tx,await resolveCalendarAuthority(tx,id))) reject(403);
      }
      await tx.query(`SELECT a.id FROM appointments a JOIN appointment_status_history h ON h.appointment_id=a.id
        WHERE h.id=$1 FOR UPDATE OF a`,[history]);
      await tx.query("SELECT client_id FROM crm_v2_client_relationships WHERE client_id=$1 AND relationship_type='clinic' AND owner_staff_id IS NULL AND status='active' FOR SHARE",[client]);
      const row=(await tx.query(`SELECT a.id,h.changed_at,coalesce(e.id,0) AS revision,e.state ${source}
       AND h.id=$1 AND c.id=$2
       FOR SHARE OF c`,[history,client])).rows[0];
      if(!row||String(row.revision)!==revision||['declined','rebooked','waived'].includes(row.state)) reject();
      if(state==='rebooked'&&!(await tx.query(candidates+' AND b.id=$3 FOR UPDATE OF b',[row.id,row.changed_at,replacement])).rowCount) reject();
      if(state==='later'&&!(await tx.query("SELECT $1::date >= (now() AT TIME ZONE 'Africa/Johannesburg')::date AS ok",[reminder])).rows[0].ok) reject(422);
      await tx.query(`INSERT INTO workspace_recovery_events(history_id,client_id,actor_id,assigned_id,state,reminder,note,reopening,replacement_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[history,client,adminId,assigned||null,state,state==='later'?reminder:null,
        note.trim(),reopening,state==='rebooked'?replacement:null]);
      await tx.query('COMMIT');
    } catch(error) {
      await tx.query('ROLLBACK');
      if(error.code==='23505') reject();
      throw error;
    } finally { tx.release(); }
  }
  return {list,save};
}
async function dashboard(principal) {
  try {
    if(!await permitted(pool,principal)) return null;
    const {rows}=await pool.query(`SELECT count(*)::int AS due FROM (${queue}) q
      WHERE ready AND state NOT IN ('rebooked','declined','waived')`);
    return {due:rows[0].due};
  } catch { return eligible(principal)?{unavailable:true}:null; }
}
async function accessible(session) {
  if(!session?.viewer) return false;
  const principal=await resolveCalendarAuthority(pool,session.adminId);
  const {dashboardAuthority,viewerMatchesPrincipal}=require('./workspaceDashboard');
  return Boolean(dashboardAuthority(principal) && viewerMatchesPrincipal(session.viewer,principal,session.accountPrincipal)
    && await permitted(pool,principal));
}

// Only a staff-confirmed replacement may use the recovery-specific deposit form.
// Recheck identity and coordination access inside the payment transaction too.
async function linkedReplacement(db, adminId, history, appointmentId) {
  if(typeof history!=='string'||!/^([1-9]\d{0,17})$/.test(history)) return false;
  if(!await permitted(db,await resolveCalendarAuthority(db,adminId))) return false;
  const result=await db.query(`SELECT 1 ${source}
    AND h.id=$1 AND e.state='rebooked' AND e.replacement_id=$2
    AND EXISTS (SELECT 1 FROM appointments b WHERE b.id=e.replacement_id
      AND b.crm_v2_client_id=c.id AND b.client_id IS NULL AND b.id<>a.id AND b.created_at>h.changed_at
      AND cardinality(${services('a')})>0 AND ${services('a')}=${services('b')}
      AND NOT EXISTS (SELECT 1 FROM appointment_group_members WHERE appointment_id=b.id))`,[history,appointmentId]);
  return result.rowCount===1;
}
module.exports={createRecovery,eligible,dashboard,accessible,linkedReplacement};
