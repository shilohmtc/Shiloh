const { validFamilyWindows } = require('./clientFamilyBookingTiming');
const { pool } = require('../db/pool');
const { normalizeMobile } = require('./crmV2ClientService');
const { checkAssistantBookingHours: checkClinicHours } = require('./assistantBookingHours');
const { checkAuthoritativeSchedule } = require('./adminAvailability');
const { pendingBookingProposalConflicts } = require('./bookingRequestHolds');
const { sendCustomerBookingConfirmationForAppointment } = require('./customerBookingConfirmation');
const {
  BookingDepositPolicyError,
  assertApprovalReady: assertBookingDepositApprovalReady,
} = require('./bookingDepositPolicy');
const { ensureBookingApprovalInfrastructure } = require('./clientBookingApprovalSchema');
const logger = require('../lib/logger');
const { queueClientNotification } = require('./myShilohPush');

const CLIENT_ACCEPT_PREFIX = 'booking_proposal_accept_';
const CLIENT_ANOTHER_PREFIX = 'booking_proposal_another_';
const ACTIVE_REQUEST_STATES = new Set(['pending', 'awaiting_client_confirmation']);
const BUSINESS_WIDE_ROLES = new Set(['owner', 'business_admin', 'booking_operator']);
const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

class BookingRequestError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = 'BookingRequestError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function positiveId(value, code = 'BOOKING_REQUEST_INVALID') {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new BookingRequestError(code, 'A valid canonical identifier is required.');
  return id;
}

function exactDate(value, code = 'BOOKING_REQUEST_INVALID_TIME') {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) throw new BookingRequestError(code, 'A valid appointment time is required.');
  return date;
}

function revisionOf(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function canonicalIds(value) {
  return (Array.isArray(value) ? value : []).map(Number).filter(Number.isSafeInteger);
}

function sameIds(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  const a = canonicalIds(left);
  const b = canonicalIds(right);
  return a.length > 0 && a.length === left.length && b.length === right.length
    && a.length === b.length && a.every((id, index) => id === b[index]);
}

function normalizePhone(value) {
  return normalizeMobile(value) || String(value || '').replace(/\D/g, '');
}

function fmtDateTime(value) {
  return new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value));
}

function clientActionId(prefix, appointmentId, version) {
  return `${prefix}${positiveId(appointmentId)}_${positiveId(version)}`;
}

function proposalReplyButtons(row, version) {
  return [
    { id: clientActionId(CLIENT_ACCEPT_PREFIX, row.appointment_id, version), title: 'Yes, book this' },
    { id: clientActionId(CLIENT_ANOTHER_PREFIX, row.appointment_id, version), title: 'Another option' },
  ];
}

function parseClientProposalAction(value = '') {
  const text = String(value || '').trim().toLowerCase();
  let match = text.match(/^booking_proposal_accept_(\d+)_(\d+)$/);
  if (match) return { appointmentId: Number(match[1]), proposalVersion: Number(match[2]), action: 'accept' };
  match = text.match(/^booking_proposal_another_(\d+)_(\d+)$/);
  if (match) return { appointmentId: Number(match[1]), proposalVersion: Number(match[2]), action: 'another' };
  return null;
}

function operatorCanResolve(principal, row) {
  if (!principal || !row) return false;
  const role = String(principal.business_role || principal.calendarAuthority?.businessRole || '').toLowerCase();
  const scope = String(principal.calendar_scope || principal.calendarAuthority?.calendarScope || '').toLowerCase();
  return principal?.permissions?.['booking_requests:manage'] !== false
    && BUSINESS_WIDE_ROLES.has(role) && scope === 'all_business'
    && (role !== 'booking_operator' || principal.permissions?.['appointment:create'] === true);
}

function hasBusinessWideAuthority(principal) {
  const role = String(principal?.business_role || principal?.calendarAuthority?.businessRole || '').toLowerCase();
  const scope = String(principal?.calendar_scope || principal?.calendarAuthority?.calendarScope || '').toLowerCase();
  return principal?.permissions?.['booking_requests:manage'] !== false
    && BUSINESS_WIDE_ROLES.has(role) && scope === 'all_business'
    && (role !== 'booking_operator' || principal.permissions?.['appointment:create'] === true);
}

function requestSnapshotMatches(row) {
  return Boolean(row
    && row.appointment_status !== 'cancelled'
    && sameIds(row.requested_staff_ids, row.current_staff_ids)
    && sameIds(row.requested_service_ids, row.current_service_ids)
    && String(row.requested_client_id || '') === String(row.current_client_id || '')
    && String(row.requested_crm_v2_client_id || '') === String(row.current_crm_v2_client_id || '')
    && Number(row.requested_location_id) === Number(row.current_location_id)
    && Number(row.requested_staff_id) === Number(row.current_staff_id)
    && Number(row.requested_service_id) === Number(row.current_service_id)
    && new Date(row.requested_starts_at).getTime() === new Date(row.current_starts_at).getTime()
    && new Date(row.requested_ends_at).getTime() === new Date(row.current_ends_at).getTime()
    && revisionOf(row.requested_revision) === revisionOf(row.current_revision));
}

function requestQuery({ lock = false } = {}) {
  return `
    SELECT aba.*,
           (SELECT g.id FROM appointment_group_members gm JOIN appointment_groups g ON g.id=gm.group_id
             WHERE gm.appointment_id=a.id AND g.group_type IN ('couples_massage','group_booking') AND g.source='shiloh_my_shiloh_couples') AS couples_group_id,
           a.client_id AS current_client_id,a.crm_v2_client_id AS current_crm_v2_client_id,
           v2.id AS current_active_crm_v2_client_id,a.location_id AS current_location_id,a.starts_at AS current_starts_at,a.ends_at AS current_ends_at,
           a.status AS appointment_status,a.updated_at AS current_revision,
           ast.staff_id AS current_staff_id,aps.service_id AS current_service_id,
           staff_snapshot.ids AS current_staff_ids,service_snapshot.ids AS current_service_ids,
           COALESCE(v2.name,c.display_name,a.source_client_name,'Client') AS client_name,
           COALESCE(st.display_name,ast.staff_name_snapshot,'Shiloh practitioner') AS staff_name,
           COALESCE(s.name,aps.service_name_snapshot,a.title,'Shiloh appointment') AS service_name,
           COALESCE(l.name,'Shiloh') AS location_name,
           CASE WHEN a.crm_v2_client_id IS NOT NULL THEN v2.normalized_mobile ELSE
             (SELECT normalized_value FROM client_contacts cc WHERE cc.client_id=a.client_id
               AND LOWER(cc.contact_type) IN ('whatsapp','mobile','phone','telephone')
               AND cc.normalized_value IS NOT NULL ORDER BY cc.is_primary DESC,cc.id LIMIT 1)
           END AS current_client_phone,
           (SELECT COUNT(*)::int FROM appointment_staff x WHERE x.appointment_id=a.id) AS staff_count,
           (SELECT COUNT(*)::int FROM appointment_services x WHERE x.appointment_id=a.id) AS service_count
      FROM appointment_booking_approvals aba
      JOIN appointments a ON a.id=aba.appointment_id
      JOIN appointment_staff ast ON ast.appointment_id=a.id AND ast.position=1
      JOIN appointment_services aps ON aps.appointment_id=a.id AND aps.position=1
      JOIN LATERAL (SELECT array_agg(x.staff_id ORDER BY x.position,x.id) AS ids FROM appointment_staff x WHERE x.appointment_id=a.id) staff_snapshot ON TRUE
      JOIN LATERAL (SELECT array_agg(x.service_id ORDER BY x.position,x.id) AS ids FROM appointment_services x WHERE x.appointment_id=a.id) service_snapshot ON TRUE
      LEFT JOIN clients c ON c.id=a.client_id
      LEFT JOIN crm_v2_clients v2 ON v2.id=a.crm_v2_client_id AND v2.status='active'
      LEFT JOIN staff st ON st.id=ast.staff_id
      LEFT JOIN services s ON s.id=aps.service_id
      LEFT JOIN locations l ON l.id=a.location_id
     WHERE aba.appointment_id=$1
     ${lock ? 'FOR UPDATE OF aba,a,ast,aps' : ''}`;
}

async function loadRequest(db, appointmentId, lock = false) {
  const result = await db.query(requestQuery({ lock }), [positiveId(appointmentId)]);
  return result.rows?.[0] || null;
}

async function createPendingBookingApproval(db, { appointmentId, occasionNote = null, specialOccasion = null }, { schemaReady = false } = {}) {
  if (!schemaReady) await ensureBookingApprovalInfrastructure(db);
  const result = await db.query(`
    INSERT INTO appointment_booking_approvals (
      appointment_id,approver_staff_id,status,approval_mode,
      requested_client_id,requested_crm_v2_client_id,requested_client_phone,
      requested_location_id,requested_staff_id,requested_staff_ids,requested_service_id,requested_service_ids,
      requested_starts_at,requested_ends_at,requested_revision,client_occasion_note,client_special_occasion
    )
    SELECT a.id,ast.staff_id,'pending','standard',a.client_id,a.crm_v2_client_id,
           CASE WHEN a.crm_v2_client_id IS NOT NULL THEN v2.normalized_mobile ELSE
             (SELECT normalized_value FROM client_contacts cc WHERE cc.client_id=a.client_id
               AND LOWER(cc.contact_type) IN ('whatsapp','mobile','phone','telephone')
               AND cc.normalized_value IS NOT NULL ORDER BY cc.is_primary DESC,cc.id LIMIT 1) END,
           a.location_id,ast.staff_id,staff_snapshot.ids,aps.service_id,service_snapshot.ids,a.starts_at,a.ends_at,a.updated_at,$2,$3
      FROM appointments a
      JOIN appointment_staff ast ON ast.appointment_id=a.id AND ast.position=1
      JOIN appointment_services aps ON aps.appointment_id=a.id AND aps.position=1
      JOIN LATERAL (SELECT array_agg(x.staff_id ORDER BY x.position,x.id) AS ids FROM appointment_staff x WHERE x.appointment_id=a.id) staff_snapshot ON TRUE
      JOIN LATERAL (SELECT array_agg(x.service_id ORDER BY x.position,x.id) AS ids FROM appointment_services x WHERE x.appointment_id=a.id) service_snapshot ON TRUE
      LEFT JOIN crm_v2_clients v2 ON v2.id=a.crm_v2_client_id AND v2.status='active'
     WHERE a.id=$1
    ON CONFLICT (appointment_id) DO UPDATE SET
      approver_staff_id=EXCLUDED.approver_staff_id,
      requested_client_id=EXCLUDED.requested_client_id,
      requested_crm_v2_client_id=EXCLUDED.requested_crm_v2_client_id,
      requested_client_phone=EXCLUDED.requested_client_phone,
      requested_location_id=EXCLUDED.requested_location_id,
      requested_staff_id=EXCLUDED.requested_staff_id,
      requested_staff_ids=EXCLUDED.requested_staff_ids,
      requested_service_id=EXCLUDED.requested_service_id,
      requested_service_ids=EXCLUDED.requested_service_ids,
      requested_starts_at=EXCLUDED.requested_starts_at,
      requested_ends_at=EXCLUDED.requested_ends_at,
      requested_revision=EXCLUDED.requested_revision,
      client_occasion_note=EXCLUDED.client_occasion_note,
      client_special_occasion=EXCLUDED.client_special_occasion,
      planning_started_at=NULL,
      planning_by_admin_id=NULL,
      updated_at=NOW()
    WHERE appointment_booking_approvals.status='pending'
    RETURNING *`, [positiveId(appointmentId), occasionNote, specialOccasion]);
  return result.rows?.[0] || null;
}

async function listUnresolvedBookingRequests({ db = pool, principal, now = new Date() }) {
  const result = await db.query(`
    SELECT aba.appointment_id,aba.approver_staff_id,aba.approver_admin_id,aba.observer_staff_id,
           aba.status,aba.requested_at,aba.requested_starts_at,aba.requested_ends_at,
           aba.requested_revision,aba.proposed_starts_at,aba.proposed_ends_at,
           aba.proposed_staff_id,aba.proposal_version,aba.proposal_expires_at,
           COALESCE(v2.name,c.display_name,a.source_client_name,'Client') AS client_name,
           COALESCE(s.name,aps.service_name_snapshot,a.title,'Shiloh appointment') AS service_name,
           COALESCE(st.display_name,ast.staff_name_snapshot,'Shiloh practitioner') AS staff_name,
           COALESCE(pst.display_name,st.display_name,ast.staff_name_snapshot,'Shiloh practitioner') AS proposed_staff_name
      FROM appointment_booking_approvals aba
      JOIN appointments a ON a.id=aba.appointment_id AND a.status NOT IN ('cancelled','no_show')
      JOIN appointment_staff ast ON ast.appointment_id=a.id AND ast.position=1
      JOIN appointment_services aps ON aps.appointment_id=a.id AND aps.position=1
      LEFT JOIN clients c ON c.id=a.client_id
      LEFT JOIN crm_v2_clients v2 ON v2.id=a.crm_v2_client_id AND v2.status='active'
      LEFT JOIN staff st ON st.id=ast.staff_id
      LEFT JOIN staff pst ON pst.id=aba.proposed_staff_id
      LEFT JOIN services s ON s.id=aps.service_id
     WHERE aba.status IN ('pending','awaiting_client_confirmation')
     ORDER BY aba.requested_at,aba.appointment_id`);
  return (result.rows || []).filter(row => operatorCanResolve(principal, row)).map(row => ({
    appointmentId: Number(row.appointment_id), status: row.status,
    effectiveStatus: row.status === 'awaiting_client_confirmation' && new Date(row.proposal_expires_at).getTime() <= now.getTime() ? 'pending' : row.status,
    clientName: row.client_name, serviceName: row.service_name, staffName: row.staff_name,
    requestedStartsAt: row.requested_starts_at, requestedEndsAt: row.requested_ends_at,
    requestedRevision: revisionOf(row.requested_revision),
    proposedStartsAt: row.proposed_starts_at, proposedEndsAt: row.proposed_ends_at,
    proposedStaffId: row.proposed_staff_id ? Number(row.proposed_staff_id) : null,
    proposedStaffName: row.proposed_staff_name, proposalVersion: Number(row.proposal_version || 0),
    proposalExpiresAt: row.proposal_expires_at,
  }));
}

async function canonicalWindowAvailable(db, {
  appointmentId, staffId, serviceId, locationId, startsAt, endsAt, excludeProposalAppointmentId = null, excludeAppointmentIds = [],
}) {
  const resource = await db.query(`
    SELECT st.id AS staff_id,st.display_name,st.status AS staff_status,st.resource_type,
           s.id AS service_id,s.status AS service_status,l.id AS location_id,l.status AS location_status,
           EXISTS(SELECT 1 FROM staff_services ss WHERE ss.new_bookings AND ss.staff_id=st.id AND ss.service_id=s.id FOR SHARE OF ss) AS eligible
      FROM staff st CROSS JOIN services s CROSS JOIN locations l
     WHERE st.id=$1 AND s.id=$2 AND l.id=$3`, [staffId, serviceId, locationId]);
  const canonical = resource.rows?.[0];
  if (!canonical || canonical.staff_status !== 'active' || canonical.resource_type !== 'practitioner'
      || canonical.service_status !== 'active' || canonical.location_status !== 'active' || canonical.eligible !== true) {
    return { ok: false, reason: 'canonical_resource_changed' };
  }
  const clinic = await checkClinicHours({ db, locationId, startsAt, endsAt });
  if (!clinic.covered) return { ok: false, reason: 'clinic_hours' };
  const schedule = await checkAuthoritativeSchedule({ db, staffId, locationId, startsAt, endsAt });
  if (!schedule.covered || schedule.partialUnavailable || (schedule.allDayUnavailable && !schedule.insideAvailableException)) {
    return { ok: false, reason: 'staff_schedule' };
  }
  const conflicts = await db.query(`
    SELECT conflict_type,id FROM (
      SELECT 'appointment'::text conflict_type,a.id FROM appointments a
      JOIN appointment_staff ast ON ast.appointment_id=a.id
      WHERE ast.staff_id=$1 AND a.id<>$2 AND NOT(a.id=ANY($5::bigint[])) AND a.status NOT IN ('cancelled','no_show') AND a.starts_at<$4 AND a.ends_at>$3
      UNION ALL
      SELECT 'calendar_block',cb.id FROM calendar_blocks cb
      WHERE cb.staff_id=$1 AND cb.starts_at<$4 AND cb.ends_at>$3
      UNION ALL
      SELECT 'reschedule_hold',rr.id FROM appointment_reschedule_requests rr
      WHERE rr.approver_staff_id=$1 AND rr.status='pending' AND rr.proposed_starts_at<$4 AND rr.proposed_ends_at>$3
    ) x LIMIT 1`, [staffId, appointmentId, startsAt, endsAt, excludeAppointmentIds]);
  if (conflicts.rowCount) return { ok: false, reason: conflicts.rows[0].conflict_type };
  const proposalConflicts = await pendingBookingProposalConflicts({
    db, staffId, startsAt, endsAt, excludeAppointmentId: excludeProposalAppointmentId, excludeAppointmentIds,
  });
  if (proposalConflicts.length) return { ok: false, reason: 'booking_proposal_hold' };
  return { ok: true, canonical };
}

async function audit(db, principal, action, appointmentId, metadata = {}) {
  await db.query(`INSERT INTO crm_audit_events(actor_admin_id,action,entity_type,entity_id,metadata)
                  VALUES($1,$2,'appointment',$3,$4::jsonb)`,
  [principal?.id || null, action, appointmentId, JSON.stringify({ surface: 'workspace_booking_requests', ...metadata })]);
}

async function inTransaction(dbPool, operation) {
  const db = await dbPool.connect();
  try {
    await db.query('BEGIN');
    const result = await operation(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    throw error;
  } finally { db.release(); }
}

async function lockStaffIds(db, staffIds) {
  const ids = [...new Set(canonicalIds(staffIds))].sort((a, b) => a - b);
  for (const staffId of ids) await db.query('SELECT pg_advisory_xact_lock($1::bigint)', [staffId]);
  return ids;
}

async function validateAllWindows(db, { appointmentId, staffIds, serviceIds, locationId, startsAt, endsAt, excludeProposalAppointmentId }, validateWindow) {
  if (!canonicalIds(staffIds).length || !canonicalIds(serviceIds).length) return { ok: false, reason: 'canonical_assignment_missing' };
  let canonical = null;
  for (const staffId of canonicalIds(staffIds)) {
    for (const serviceId of canonicalIds(serviceIds)) {
      const available = await validateWindow(db, {
        appointmentId, staffId, serviceId, locationId, startsAt, endsAt, excludeProposalAppointmentId,
      });
      if (!available.ok) return available;
      canonical ||= available.canonical;
    }
  }
  return { ok: true, canonical };
}

function requireResolvable(principal, row, expectedRevision, allowedStates = ACTIVE_REQUEST_STATES) {
  if (!row) throw new BookingRequestError('BOOKING_REQUEST_NOT_FOUND', 'That booking request no longer exists.', 404);
  if (!operatorCanResolve(principal, row)) throw new BookingRequestError('BOOKING_REQUEST_FORBIDDEN', 'Current Workspace authority cannot resolve this booking request.', 403);
  if (!allowedStates.has(row.status)) throw new BookingRequestError('BOOKING_REQUEST_ALREADY_RESOLVED', 'That booking request has already been resolved.', 409);
  if (expectedRevision && revisionOf(expectedRevision) !== revisionOf(row.requested_revision)) {
    throw new BookingRequestError('BOOKING_REQUEST_STALE', 'This request changed. Refresh Workspace before trying again.', 409);
  }
  if (!requestSnapshotMatches(row)) throw new BookingRequestError('BOOKING_REQUEST_CANONICAL_DRIFT', 'The canonical appointment changed after the client request. No resolution was recorded.', 409);
}

async function startReceptionPlanning({ dbPool = pool, principal, appointmentId, expectedRevision } = {}) {
  const id = positiveId(appointmentId);
  return inTransaction(dbPool, async db => {
    const row = await loadRequest(db, id, true);
    requireResolvable(principal, row, expectedRevision, new Set(['pending']));
    if (!expectedRevision) throw new BookingRequestError('BOOKING_REQUEST_STALE', 'Refresh this request before starting planning.', 409);
    if (row.planning_started_at) return { ok: true, appointmentId: id, status: 'planning', alreadyStarted: true };
    const updated = await db.query(`UPDATE appointment_booking_approvals
      SET planning_started_at=NOW(),planning_by_admin_id=$2,updated_at=NOW()
      WHERE appointment_id=$1 AND status='pending' AND planning_started_at IS NULL
        AND requested_revision=$3::timestamptz RETURNING planning_started_at`,
    [id, principal.id, expectedRevision]);
    if (updated.rowCount !== 1) throw new BookingRequestError('BOOKING_REQUEST_STALE', 'This request changed. Refresh Workspace before trying again.', 409);
    await audit(db, principal, 'client.booking_request.planning_started', id);
    return { ok: true, appointmentId: id, status: 'planning' };
  });
}

async function singleAcceptRequestedAppointment({
  dbPool = pool,
  principal,
  appointmentId,
  expectedRevision,
  now = new Date(),
  validateWindow = canonicalWindowAvailable,
  sendConfirmation = sendCustomerBookingConfirmationForAppointment,
  depositPreflight = dbPool === pool ? assertBookingDepositApprovalReady : null,
}) {
  const id = positiveId(appointmentId);
  await inTransaction(dbPool, async db => {
    const row = await loadRequest(db, id, true);
    requireResolvable(principal, row, expectedRevision);
    if (row.status === 'awaiting_client_confirmation' && new Date(row.proposal_expires_at).getTime() > now.getTime()) {
      throw new BookingRequestError('BOOKING_REQUEST_AWAITING_CLIENT', 'This request is awaiting the client’s response to an active alternative.', 409);
    }
    await lockStaffIds(db, row.current_staff_ids);
    const available = await validateAllWindows(db, {
      appointmentId: id, staffIds: row.current_staff_ids, serviceIds: row.current_service_ids,
      locationId: Number(row.current_location_id), startsAt: row.current_starts_at, endsAt: row.current_ends_at,
      excludeProposalAppointmentId: id,
    }, validateWindow);
    if (!available.ok) throw new BookingRequestError('BOOKING_REQUEST_UNAVAILABLE', 'The requested appointment is no longer canonically available.', 409);
    if (typeof depositPreflight === 'function') {
      await depositPreflight({ appointmentId: id, queryable: db, now });
    }
    const updated = await db.query(`UPDATE appointment_booking_approvals SET status='approved',decided_at=NOW(),
      decided_by_admin_id=$2,decision_note='workspace_accept_requested',updated_at=NOW()
      WHERE appointment_id=$1 AND (status='pending' OR
        (status='awaiting_client_confirmation' AND proposal_expires_at <= $3))
      RETURNING appointment_id`, [id, principal.id, now]);
    if (updated.rowCount !== 1) throw new BookingRequestError('BOOKING_REQUEST_STALE', 'This request changed before it could be accepted.', 409);
    await audit(db, principal, 'client.booking_request.accepted_requested', id);
  });
  const confirmation = await sendConfirmation(id);
  return { ok: true, appointmentId: id, status: 'approved', confirmation };
}

async function defaultSendProposal(row, version, { notifyClient = queueClientNotification } = {}) {
  const notification = await notifyClient({
    crmV2ClientId: Number(row.current_crm_v2_client_id), category: 'appointment',
    eventKey: `booking-proposal:${row.appointment_id}:${version}`,
    title: 'Reception has proposed another time',
    body: 'Open Bookings to review the proposed time and choose your response. Your appointment is not confirmed yet.',
    targetPath: '/my-shiloh/#bookings',
  });
  // The canonical request is the lasting app offer even without phone push.
  return { channel: 'my_shiloh', availableInApp: true, pushAccepted: Number(notification?.accepted || 0) > 0 };
}

async function singleProposeAlternative({
  dbPool = pool, principal, appointmentId, expectedRevision, startsAt, staffId = null, serviceId = null,
  now = new Date(), sendProposal = defaultSendProposal,
  validateWindow = canonicalWindowAvailable,
}) {
  const id = positiveId(appointmentId);
  const start = exactDate(startsAt);
  if (start.getTime() <= now.getTime()) throw new BookingRequestError('BOOKING_REQUEST_PAST_TIME', 'The proposed time must be in the future.');
  let deliveryRow;
  const version = await inTransaction(dbPool, async db => {
    const row = await loadRequest(db, id, true);
    requireResolvable(principal, row, expectedRevision);
    if (sendProposal === defaultSendProposal && (!row.current_active_crm_v2_client_id
      || Number(row.current_active_crm_v2_client_id) !== Number(row.requested_crm_v2_client_id)
      || row.current_client_id != null || row.requested_client_id != null)) {
      throw new BookingRequestError('BOOKING_REQUEST_APP_IDENTITY_REQUIRED',
        'This client needs a verified My Shiloh account to respond. Please arrange the alternative directly through Reception.', 409);
    }
    const targetStaffId = staffId == null ? Number(row.current_staff_id) : positiveId(staffId);
    const targetServiceId = serviceId == null ? Number(row.current_service_id) : positiveId(serviceId);
    const currentStaffIds = canonicalIds(row.current_staff_ids);
    const currentServiceIds = canonicalIds(row.current_service_ids);
    if (staffId != null && currentStaffIds.length !== 1) {
      throw new BookingRequestError('BOOKING_REQUEST_COMPLEX_PRACTITIONER_CHANGE', 'This multi-practitioner request can only receive an alternative time.', 400);
    }
    if (targetStaffId !== Number(row.current_staff_id) && !hasBusinessWideAuthority(principal)) {
      throw new BookingRequestError('BOOKING_REQUEST_TARGET_FORBIDDEN', 'Current Workspace authority cannot propose another practitioner.', 403);
    }
    if (targetServiceId !== Number(row.current_service_id)) {
      throw new BookingRequestError('BOOKING_REQUEST_SERVICE_CHANGE_UNSUPPORTED', 'Choose an alternative time or practitioner for the requested service.', 400);
    }
    const duration = new Date(row.requested_ends_at).getTime() - new Date(row.requested_starts_at).getTime();
    if (!(duration > 0)) throw new BookingRequestError('BOOKING_REQUEST_INVALID_DURATION', 'The requested appointment duration is invalid.');
    const end = new Date(start.getTime() + duration);
    const targetStaffIds = currentStaffIds.length === 1 ? [targetStaffId] : currentStaffIds;
    await lockStaffIds(db, targetStaffIds);
    const available = await validateAllWindows(db, {
      appointmentId: id, staffIds: targetStaffIds, serviceIds: currentServiceIds,
      locationId: Number(row.current_location_id), startsAt: start, endsAt: end,
      excludeProposalAppointmentId: id,
    }, validateWindow);
    if (!available.ok) throw new BookingRequestError('BOOKING_REQUEST_ALTERNATIVE_UNAVAILABLE', 'That alternative is not canonically available.', 409);
    const expiry = new Date(now.getTime() + PROPOSAL_TTL_MS);
    const updated = await db.query(`UPDATE appointment_booking_approvals SET
      status='awaiting_client_confirmation',proposed_location_id=$2,proposed_staff_id=$3,proposed_staff_ids=$4,proposed_service_id=$5,
      proposed_starts_at=$6,proposed_ends_at=$7,proposal_version=proposal_version+1,proposal_expires_at=$8,
      proposed_by_admin_id=$9,decision_note=NULL,updated_at=NOW()
      WHERE appointment_id=$1 AND status IN ('pending','awaiting_client_confirmation')
      RETURNING proposal_version`, [id, row.current_location_id, targetStaffId, targetStaffIds, targetServiceId, start, end, expiry, principal.id]);
    if (updated.rowCount !== 1) throw new BookingRequestError('BOOKING_REQUEST_STALE', 'This request changed before the alternative could be proposed.', 409);
    await audit(db, principal, 'client.booking_request.alternative_proposed', id, {
      proposalVersion: Number(updated.rows[0].proposal_version), proposedStaffId: targetStaffId,
      proposedServiceId: targetServiceId, proposedStartsAt: start.toISOString(), proposalExpiresAt: expiry.toISOString(),
    });
    deliveryRow = { ...row, appointment_id: id, proposed_starts_at: start, proposed_ends_at: end,
      proposed_staff_name: targetStaffIds.length === 1 ? available.canonical.display_name : 'Shiloh team', current_client_phone: row.current_client_phone };
    return Number(updated.rows[0].proposal_version);
  });
  try {
    const delivery = await sendProposal(deliveryRow, version);
    await dbPool.query(`INSERT INTO crm_audit_events(actor_admin_id,action,entity_type,entity_id,metadata)
      VALUES($1,'client.booking_request.alternative_sent','appointment',$2,$3::jsonb)`,
    [principal.id, id, JSON.stringify({ surface: 'workspace_booking_requests', proposalVersion: version, channel: delivery?.channel || 'historical_fixture', availableInApp: delivery?.availableInApp === true, pushAccepted: delivery?.pushAccepted === true })]);
  } catch (error) {
    await dbPool.query(`UPDATE appointment_booking_approvals SET status='pending',proposed_location_id=NULL,
      proposed_staff_id=NULL,proposed_staff_ids=NULL,proposed_service_id=NULL,proposed_starts_at=NULL,proposed_ends_at=NULL,
      proposal_expires_at=NULL,decision_note='proposal_delivery_failed',updated_at=NOW()
      WHERE appointment_id=$1 AND status='awaiting_client_confirmation' AND proposal_version=$2`, [id, version]);
    logger.error({ err: error, appointmentId: id, proposalVersion: version }, 'Booking alternative client delivery failed');
    throw new BookingRequestError('BOOKING_REQUEST_DELIVERY_FAILED', 'The alternative could not be delivered, so its hold was released and the request still needs attention.', 503);
  }
  return { ok: true, appointmentId: id, status: 'awaiting_client_confirmation', proposalVersion: version };
}

// Keep a rejecting compatibility entry point for callers using an older screen.
async function cannotAccommodate() {
  throw new BookingRequestError('BOOKING_REQUEST_DECLINE_RETIRED',
    'Accept the requested appointment or propose an alternative. The request remains open.', 409);
}

async function clientIdentityMatches(row, sender, crmV2ClientId = null) {
  if (crmV2ClientId != null) {
    const clientId = positiveId(crmV2ClientId, 'BOOKING_PROPOSAL_IDENTITY');
    return row.requested_client_id == null && row.current_client_id == null
      && Number(row.requested_crm_v2_client_id) === clientId
      && Number(row.current_crm_v2_client_id) === clientId
      && Number(row.current_active_crm_v2_client_id) === clientId;
  }
  const phone = normalizePhone(sender);
  return Boolean(phone && phone === normalizePhone(row.requested_client_phone) && phone === normalizePhone(row.current_client_phone)
    && String(row.requested_client_id || '') === String(row.current_client_id || '')
    && String(row.requested_crm_v2_client_id || '') === String(row.current_crm_v2_client_id || ''));
}

function clearProposalSql(nextStatus = 'pending') {
  return `status='${nextStatus}',proposed_location_id=NULL,proposed_staff_id=NULL,proposed_service_id=NULL,
    proposed_staff_ids=NULL,
    proposed_starts_at=NULL,proposed_ends_at=NULL,proposal_expires_at=NULL,client_responded_at=NOW(),updated_at=NOW()`;
}

async function singleRequestAnotherOption({ dbPool = pool, sender, crmV2ClientId = null, appointmentId, proposalVersion }) {
  const id = positiveId(appointmentId);
  await inTransaction(dbPool, async db => {
    const row = await loadRequest(db, id, true);
    if (!row || row.status !== 'awaiting_client_confirmation' || Number(row.proposal_version) !== positiveId(proposalVersion)) {
      throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
    }
    if (!(await clientIdentityMatches(row, sender, crmV2ClientId))) throw new BookingRequestError('BOOKING_PROPOSAL_IDENTITY', 'That response does not match the booking request.', 403);
    if (!requestSnapshotMatches(row)) throw new BookingRequestError('BOOKING_PROPOSAL_CANONICAL_DRIFT', 'The original request changed, so this option needs Reception review.', 409);
    const updated = await db.query(`UPDATE appointment_booking_approvals SET ${clearProposalSql()} WHERE appointment_id=$1 AND status='awaiting_client_confirmation' AND proposal_version=$2 RETURNING appointment_id`, [id, proposalVersion]);
    if (updated.rowCount !== 1) throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
    await audit(db, null, 'client.booking_request.another_option_requested', id, { proposalVersion: Number(proposalVersion) });
  });
  return { handled: true, status: 'pending', reply: 'Thanks — I’ve asked the Shiloh team to review another option. Your request is not confirmed yet.' };
}

async function singleAcceptProposedAlternative({
  dbPool = pool,
  sender,
  crmV2ClientId = null,
  appointmentId,
  proposalVersion,
  now = new Date(),
  validateWindow = canonicalWindowAvailable,
  sendConfirmation = sendCustomerBookingConfirmationForAppointment,
  depositPreflight = dbPool === pool ? assertBookingDepositApprovalReady : null,
}) {
  const id = positiveId(appointmentId);
  const outcome = await inTransaction(dbPool, async db => {
    const row = await loadRequest(db, id, true);
    if (!row || row.status !== 'awaiting_client_confirmation' || Number(row.proposal_version) !== positiveId(proposalVersion)) {
      throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
    }
    if (!(await clientIdentityMatches(row, sender, crmV2ClientId))) throw new BookingRequestError('BOOKING_PROPOSAL_IDENTITY', 'That response does not match the booking request.', 403);
    if (!requestSnapshotMatches(row)) throw new BookingRequestError('BOOKING_PROPOSAL_CANONICAL_DRIFT', 'The original request changed, so this option cannot be confirmed.', 409);
    const expiry = new Date(row.proposal_expires_at).getTime();
    const proposedStart = new Date(row.proposed_starts_at).getTime();
    if (!Number.isFinite(expiry) || !Number.isFinite(proposedStart) || expiry <= now.getTime() || proposedStart <= now.getTime()) {
      const expired = await db.query(`UPDATE appointment_booking_approvals SET ${clearProposalSql()} WHERE appointment_id=$1 AND status='awaiting_client_confirmation' AND proposal_version=$2 RETURNING appointment_id`, [id, proposalVersion]);
      if (expired.rowCount !== 1) throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
      await audit(db, null, 'client.booking_request.proposal_expired', id, { proposalVersion: Number(proposalVersion) });
      return { status: 'expired' };
    }
    const proposedStaffIds = canonicalIds(row.proposed_staff_ids);
    await lockStaffIds(db, proposedStaffIds);
    const available = await validateAllWindows(db, {
      appointmentId: id, staffIds: proposedStaffIds, serviceIds: row.current_service_ids, locationId: Number(row.proposed_location_id),
      startsAt: row.proposed_starts_at, endsAt: row.proposed_ends_at, excludeProposalAppointmentId: id,
    }, validateWindow);
    if (!available.ok) {
      const released = await db.query(`UPDATE appointment_booking_approvals SET ${clearProposalSql()} WHERE appointment_id=$1 AND status='awaiting_client_confirmation' AND proposal_version=$2 RETURNING appointment_id`, [id, proposalVersion]);
      if (released.rowCount !== 1) throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
      await audit(db, null, 'client.booking_request.proposal_unavailable', id, { proposalVersion: Number(proposalVersion), reason: available.reason });
      return { status: 'unavailable' };
    }
    if (typeof depositPreflight === 'function') {
      await depositPreflight({ appointmentId: id, queryable: db, now });
    }
    const accepted = await db.query(`UPDATE appointment_booking_approvals SET status='approved',decided_at=NOW(),client_responded_at=NOW(),
      decision_note='client_accepted_workspace_alternative',proposal_expires_at=NULL,updated_at=NOW()
      WHERE appointment_id=$1 AND status='awaiting_client_confirmation' AND proposal_version=$2
      RETURNING appointment_id`, [id, proposalVersion]);
    if (accepted.rowCount !== 1) throw new BookingRequestError('BOOKING_PROPOSAL_STALE', 'That proposed option is no longer active.', 409);
    await db.query(`UPDATE appointments SET location_id=$2,starts_at=$3,ends_at=$4,updated_at=NOW() WHERE id=$1`,
      [id, row.proposed_location_id, row.proposed_starts_at, row.proposed_ends_at]);
    if (proposedStaffIds.length === 1 && Number(row.current_staff_id) !== proposedStaffIds[0]) {
      await db.query(`UPDATE appointment_staff SET staff_id=$2,staff_name_snapshot=$3 WHERE appointment_id=$1 AND position=1`,
        [id, proposedStaffIds[0], available.canonical.display_name]);
    }
    await db.query(`UPDATE appointment_lifecycle SET appointment_at=$2,appointment_ends_at=$3,
      therapist_text=(SELECT string_agg(staff_name_snapshot,' + ' ORDER BY position) FROM appointment_staff WHERE appointment_id=$1),
      reminder_sent_at=NULL,updated_at=NOW() WHERE appointment_id=$1`, [id, row.proposed_starts_at, row.proposed_ends_at]);
    await db.query(`INSERT INTO appointment_status_history(appointment_id,from_status,to_status,changed_by,reason)
      VALUES($1,$2,$2,$3,'Client accepted Workspace-proposed booking alternative after canonical revalidation')`,
    [id, row.appointment_status, crmV2ClientId != null ? `crm_v2_client:${crmV2ClientId}` : `client:${normalizePhone(sender)}`]);
    await audit(db, null, 'client.booking_request.alternative_accepted', id, { proposalVersion: Number(proposalVersion), staffIds: proposedStaffIds });
    return { status: 'approved' };
  });
  if (outcome.status === 'expired') return { handled: true, status: 'pending', reply: 'That option has expired, so it was not booked. The Shiloh team will review another option.' };
  if (outcome.status === 'unavailable') return { handled: true, status: 'pending', reply: 'That option is no longer available, so it was not booked. The Shiloh team will review another option.' };
  let confirmation;
  try { confirmation = await sendConfirmation(id); }
  catch (error) {
    logger.error({ err: error, appointmentId: id }, 'Accepted alternative confirmation delivery pending');
    confirmation = { sent: false, reason: 'confirmation_pending' };
  }
  const awaitingDeposit = confirmation?.reason === 'deposit_required';
  return { handled: true, status: 'approved', confirmation, reply: confirmation.sent
    ? 'Your appointment is confirmed. I’ve sent the final booking details. 🌿'
    : awaitingDeposit
      ? `Your requested time is ready. A 50% booking deposit of R${Number(confirmation.deposit?.amount || 0).toFixed(2)} is required to secure it. I’ve sent the secure payment option. Your booking will be confirmed as soon as Shiloh verifies the deposit. 🌿`
      : 'Your booking passed the final availability check. The Shiloh team can help if the confirmation message is delayed.' };
}

async function routeCouples(input, action, single) {
  const dbPool = input.dbPool || pool;
  const row = await loadRequest(dbPool, input.appointmentId);
  if (!row?.couples_group_id) return single(input);
  return resolveCouplesRequest({ ...input, dbPool, groupId:Number(row.couples_group_id), action });
}
async function acceptRequestedAppointment(input) { return routeCouples(input, 'accept', singleAcceptRequestedAppointment); }
async function proposeAlternative(input) { return routeCouples(input, 'propose', singleProposeAlternative); }
async function requestAnotherOption(input) { return routeCouples(input, 'another', singleRequestAnotherOption); }
async function acceptProposedAlternative(input) { return routeCouples(input, 'client_accept', singleAcceptProposedAlternative); }

// Every linked guest retains their own clinical identity; decisions are atomic.
async function resolveCouplesRequest({ dbPool=pool, groupId, action, principal, appointmentId, expectedRevision,
  startsAt, staffIds=null, staffId=null, serviceId=null, sender, crmV2ClientId=null, proposalVersion,
  now=new Date(), validateWindow=canonicalWindowAvailable, sendProposal=defaultSendProposal,
  sendConfirmation=sendCustomerBookingConfirmationForAppointment,
  depositPreflight=dbPool===pool ? assertBookingDepositApprovalReady : null }) {
  let deliveryRow, version;
  const result = await inTransaction(dbPool, async db => {
    const group = (await db.query(`SELECT * FROM appointment_groups WHERE id=$1 FOR UPDATE`, [groupId])).rows[0];
    const members = (await db.query(`SELECT appointment_id,guest_position FROM appointment_group_members
      WHERE group_id=$1 ORDER BY guest_position,appointment_id`, [groupId])).rows;
    if (!group || group.source!=='shiloh_my_shiloh_couples' || !['couples_massage','group_booking'].includes(group.group_type)
      || !['scheduled','confirmed'].includes(group.status) || members.length<2 || members.length>10
      || members.some((member,index)=>Number(member.guest_position)!==index+1)
      || (group.group_type==='couples_massage' && members.length!==2)) {
      throw new BookingRequestError('BOOKING_COUPLES_CHANGED', 'This linked booking changed. Reception must review every appointment.', 409);
    }
    const rows=[];
    for (const member of members) rows.push(await loadRequest(db, member.appointment_id, true));
    const lead=rows[0], ids=members.map(member => Number(member.appointment_id));
    if (rows.some(row => !row || Number(row.couples_group_id)!==groupId || !requestSnapshotMatches(row)
      || Number(row.current_active_crm_v2_client_id)!==Number(row.current_crm_v2_client_id) || row.current_client_id!=null
      || !['scheduled','confirmed'].includes(row.appointment_status) || canonicalIds(row.current_staff_ids).length!==1
      || canonicalIds(row.current_service_ids).length!==1 || Number(row.current_location_id)!==Number(group.location_id))
      || !validFamilyWindows(rows.map(row=>({staffId:row.current_staff_id,startsAt:row.current_starts_at,endsAt:row.current_ends_at})))
      || (group.group_type==='couples_massage' && new Set(rows.map(row=>new Date(row.current_starts_at).getTime())).size!==1)
      || new Set(rows.map(row=>Number(row.current_crm_v2_client_id))).size!==members.length
      || new Date(group.starts_at).getTime()!==new Date(lead.current_starts_at).getTime()
      || new Date(group.ends_at).getTime()!==Math.max(...rows.map(row=>new Date(row.current_ends_at).getTime()))) {
      throw new BookingRequestError('BOOKING_COUPLES_CHANGED', 'Every appointment must still match the requested times and practitioners.', 409);
    }
    const operator=action==='accept'||action==='propose';
    if (operator) {
      for (const row of rows) requireResolvable(principal, row, Number(row.appointment_id)===Number(appointmentId) ? expectedRevision : null);
      if (!expectedRevision) throw new BookingRequestError('BOOKING_REQUEST_STALE', 'Refresh this request before confirming every appointment.',409);
    } else {
      // Only the organiser can accept for the booking they arranged. A guest cannot act for the organiser.
      if (Number(appointmentId)!==Number(lead.appointment_id) || !(await clientIdentityMatches(lead,sender,crmV2ClientId)))
        throw new BookingRequestError('BOOKING_PROPOSAL_IDENTITY','Only the person who requested this booking can respond for everyone.',403);
      if (rows.some(row => row.status!=='awaiting_client_confirmation' || Number(row.proposal_version)!==Number(proposalVersion)))
        throw new BookingRequestError('BOOKING_PROPOSAL_STALE','That proposed option is no longer active for everyone.',409);
    }
    async function clear(reason) {
      for (const row of rows) {
        await db.query(`UPDATE appointment_booking_approvals SET ${clearProposalSql()} WHERE appointment_id=$1`,[row.appointment_id]);
        await audit(db,operator ? principal : null,reason,row.appointment_id,{groupId,atomic:true});
      }
    }
    if (action==='another') { await clear('client.couples_booking.another_option_requested'); return {status:'pending',reply:'Reception will review another option for everyone. Your booking is not confirmed yet.'}; }
    if (action==='accept' && rows.some(row => row.status==='awaiting_client_confirmation' && new Date(row.proposal_expires_at)>now))
      throw new BookingRequestError('BOOKING_REQUEST_AWAITING_CLIENT','The organiser must respond to the alternative for every appointment.',409);
    if (action==='client_accept' && rows.some(row => !row.proposed_starts_at || !row.proposed_ends_at
      || new Date(row.proposal_expires_at)<=now || new Date(row.proposed_starts_at)<=now)) {
      await clear('client.couples_booking.proposal_expired'); return {status:'pending',reply:'That option expired. Reception will review another shared time.'};
    }
    const start=action==='propose' ? exactDate(startsAt) : new Date(action==='client_accept' ? lead.proposed_starts_at : lead.current_starts_at);
    if (start<=now) throw new BookingRequestError('BOOKING_REQUEST_PAST_TIME','Choose a future start time for this booking.',422);
    if (action==='client_accept' && (!validFamilyWindows(rows.map(row=>({staffId:row.proposed_staff_id,startsAt:row.proposed_starts_at,endsAt:row.proposed_ends_at})))
      || rows.some(row=>new Date(row.proposed_starts_at)-new Date(lead.proposed_starts_at)!==new Date(row.current_starts_at)-new Date(lead.current_starts_at)
        || new Date(row.proposed_ends_at)-new Date(row.proposed_starts_at)!==new Date(row.current_ends_at)-new Date(row.current_starts_at))
      || rows.some(row=>Number(row.proposed_location_id)!==Number(group.location_id) || Number(row.proposed_service_id)!==Number(row.current_service_id)
        || !sameIds(row.proposed_staff_ids,[Number(row.proposed_staff_id)]))))
      throw new BookingRequestError('BOOKING_COUPLES_CHANGED','The proposed times no longer match. Reception must review them.',409);
    if (action==='propose' && serviceId!=null && rows.some(row => Number(row.current_service_id)!==Number(serviceId)))
      throw new BookingRequestError('BOOKING_REQUEST_SERVICE_CHANGE_UNSUPPORTED','Keep the requested treatments when proposing an alternative.',422);
    if (action==='propose' && staffId!=null) throw new BookingRequestError('BOOKING_COUPLES_SELECTION','Choose the practitioner for each person together.',422);
    if (staffIds!=null && (!Array.isArray(staffIds)||staffIds.length!==rows.length||staffIds.some(id => !Number.isSafeInteger(Number(id)) || Number(id)<=0)))
      throw new BookingRequestError('BOOKING_COUPLES_SELECTION','Choose an eligible practitioner for every person.',422);
    const targets=rows.map((row,index) => action==='client_accept' ? Number(row.proposed_staff_id)
      : action==='propose' && staffIds ? Number(staffIds[index]) : Number(row.current_staff_id));
    if ((rows.every(row=>new Date(row.current_starts_at).getTime()===new Date(lead.current_starts_at).getTime()) && new Set(targets).size!==rows.length) || targets.some(id=>!Number.isSafeInteger(id)||id<=0)) throw new BookingRequestError('BOOKING_COUPLES_SELECTION','Choose a different practitioner for everyone starting together.',422);
    await lockStaffIds(db,[...targets,...rows.flatMap(row=>row.current_staff_ids)]);
    const windows=[];
    for (const [index,row] of rows.entries()) {
      const memberStart=new Date(start.getTime()+new Date(row.current_starts_at).getTime()-new Date(lead.current_starts_at).getTime());
      const end=new Date(memberStart.getTime()+new Date(row.current_ends_at).getTime()-new Date(row.current_starts_at).getTime());
      const available=await validateWindow(db,{appointmentId:Number(row.appointment_id),staffId:targets[index],serviceId:Number(row.current_service_id),
        locationId:Number(group.location_id),startsAt:memberStart,endsAt:end,excludeProposalAppointmentId:Number(row.appointment_id),excludeAppointmentIds:ids});
      const own=await db.query(`SELECT id FROM appointments WHERE crm_v2_client_id=$1 AND NOT(id=ANY($2::bigint[]))
        AND status NOT IN ('cancelled','no_show') AND starts_at<$4 AND ends_at>$3 LIMIT 1`,[row.current_crm_v2_client_id,ids,memberStart,end]);
      if (!available.ok||own.rowCount) {
        if(action==='client_accept'){await clear('client.couples_booking.proposal_unavailable');return {status:'pending',reply:'That time is no longer available for everyone. Reception will review another option.'};}
        throw new BookingRequestError('BOOKING_REQUEST_ALTERNATIVE_UNAVAILABLE','This time is not available for every client and practitioner. Choose another shared time.',409);
      }
      windows.push({start:memberStart,end,staffId:targets[index],name:available.canonical?.display_name});
    }
    if(action==='propose') {
      if(!lead.current_active_crm_v2_client_id) throw new BookingRequestError('BOOKING_REQUEST_APP_IDENTITY_REQUIRED','The organiser needs an active My Shiloh profile to respond.',409);
      version=Math.max(...rows.map(row=>Number(row.proposal_version||0)))+1;
      const expiry=new Date(now.getTime()+PROPOSAL_TTL_MS);
      for(const [index,row] of rows.entries()) {
        const window=windows[index];
        await db.query(`UPDATE appointment_booking_approvals SET status='awaiting_client_confirmation',proposed_location_id=$2,
          proposed_staff_id=$3,proposed_staff_ids=ARRAY[$3::bigint],proposed_service_id=$4,proposed_starts_at=$5,proposed_ends_at=$6,
          proposal_version=$7,proposal_expires_at=$8,proposed_by_admin_id=$9,decision_note=NULL,updated_at=NOW() WHERE appointment_id=$1`,
        [row.appointment_id,group.location_id,window.staffId,row.current_service_id,window.start,window.end,version,expiry,principal.id]);
        await audit(db,principal,'client.booking_request.alternative_proposed',row.appointment_id,{groupId,proposalVersion:version,atomic:true});
      }
      deliveryRow={...lead,proposed_starts_at:start,proposed_ends_at:windows[0].end,groupId};
      return {status:'awaiting_client_confirmation',proposalVersion:version};
    }
    for(const row of rows) if(typeof depositPreflight==='function') await depositPreflight({appointmentId:Number(row.appointment_id),queryable:db,now});
    for(const [index,row] of rows.entries()) {
      const window=windows[index];
      await db.query(`UPDATE appointment_booking_approvals SET status='approved',decided_at=NOW(),decided_by_admin_id=$2,
        client_responded_at=CASE WHEN $3::boolean THEN NOW() ELSE client_responded_at END,
        proposal_expires_at=NULL,decision_note=$4,updated_at=NOW() WHERE appointment_id=$1`,
      [row.appointment_id,principal?.id||null,action==='client_accept',action==='client_accept'?'client_accepted_workspace_alternative':'workspace_accept_requested']);
      if(action==='client_accept') {
        await db.query(`UPDATE appointments SET starts_at=$2,ends_at=$3,updated_at=NOW() WHERE id=$1`,[row.appointment_id,window.start,window.end]);
        await db.query(`UPDATE appointment_staff SET staff_id=$2,staff_name_snapshot=$3 WHERE appointment_id=$1 AND position=1`,[row.appointment_id,window.staffId,window.name]);
        await db.query(`UPDATE appointment_lifecycle SET appointment_at=$2,appointment_ends_at=$3,
          therapist_text=$4,reminder_sent_at=NULL,updated_at=NOW() WHERE appointment_id=$1`,[row.appointment_id,window.start,window.end,window.name]);
        await db.query(`INSERT INTO appointment_status_history(appointment_id,from_status,to_status,changed_by,reason)
          VALUES($1,$2,$2,$3,'Organiser accepted shared couples alternative after canonical revalidation')`,
        [row.appointment_id,row.appointment_status,`crm_v2_client:${lead.current_crm_v2_client_id}`]);
      }
      await audit(db,principal,action==='client_accept'?'client.booking_request.alternative_accepted':'client.booking_request.accepted_requested',row.appointment_id,{groupId,atomic:true});
    }
    if(action==='client_accept') await db.query(`UPDATE appointment_groups SET starts_at=$2,ends_at=$3,updated_at=NOW() WHERE id=$1`,
      [groupId,start,new Date(Math.max(...windows.map(window=>window.end.getTime())))]);
    return {status:'approved',appointmentIds:ids};
  });
  if(action==='propose') {
    // The committed proposal is visible in My Shiloh even if phone push fails.
    try { await sendProposal(deliveryRow,version); } catch(error) { logger.error({err:error,groupId},'Couples proposal push failed; canonical in-app offer remains'); }
  }
  if(result.status==='approved') {
    for(const id of result.appointmentIds) {
      try { await sendConfirmation(id); } catch(error) { logger.error({err:error,appointmentId:id},'Couples approval confirmation pending'); }
    }
  }
  return {ok:true,handled:!['accept','propose'].includes(action),appointmentId:Number(appointmentId),groupId,...result};
}

async function processClientBookingProposalMessage(sender, text, options = {}) {
  const action = parseClientProposalAction(text);
  if (!action) return { handled: false };
  try {
    return action.action === 'accept'
      ? await acceptProposedAlternative({ sender, ...action, ...options })
      : await requestAnotherOption({ sender, ...action, ...options });
  } catch (error) {
    if (error instanceof BookingRequestError) return { handled: true, status: 'rejected', reply: error.message };
    if (error instanceof BookingDepositPolicyError && error.code === 'DEPOSIT_PRICE_UNRESOLVED') {
      return {
        handled: true,
        status: 'awaiting_price',
        reply: 'That option is still being held, but Shiloh needs to confirm the booking price before the deposit can be prepared. Your appointment is not confirmed yet. The team will review it.',
      };
    }
    logger.error({ err: error, appointmentId: action.appointmentId }, 'Client booking proposal response failed');
    return { handled: true, status: 'failed', reply: 'I couldn’t safely process that booking response. No new appointment confirmation was made; please ask the Shiloh team to review it.' };
  }
}

module.exports = {
  CLIENT_ACCEPT_PREFIX,
  CLIENT_ANOTHER_PREFIX,
  PROPOSAL_TTL_MS,
  BookingRequestError,
  clientActionId,
  proposalReplyButtons,
  parseClientProposalAction,
  operatorCanResolve,
  loadRequest,
  requestSnapshotMatches,
  createPendingBookingApproval,
  listUnresolvedBookingRequests,
  canonicalWindowAvailable,
  startReceptionPlanning,
  acceptRequestedAppointment,
  proposeAlternative,
  defaultSendProposal,
  cannotAccommodate,
  requestAnotherOption,
  acceptProposedAlternative,
  processClientBookingProposalMessage,
};
