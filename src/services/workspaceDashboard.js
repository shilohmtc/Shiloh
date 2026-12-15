const { service:bookingSubmissionIncidents } = require('./bookingSubmissionIncidents');
const { pool } = require('../db/pool');
const { alreadyAttended } = require('./workspaceAlreadyAttended');
const calendarReadOnlyUx = require('./calendarReadOnlyUx');
const workspaceDashboardBacklog = require('./workspaceDashboardBacklog');
const {
  CALENDAR_CAPABILITIES,
  hasCapability,
  resolveCalendarAuthority,
} = require('./calendarAuthorization');
const { finalizeAppointment } = require('./adminAppointmentFinalization');
const { canCertifyAppointment } = require('./attendanceFinalizationAuthority');
const { dateKeyInBusinessTimezone, isOperationalDateKey } = require('./operationalCalendar');
const bookingRequestResolution = require('./workspaceBookingRequestRouting');
const { createClientPlanningRequestService } = require('./clientPlanningRequests');
const workspaceHolidayAttention = require('./workspaceHolidayAttention');
const workspaceDepositAttention = require('./workspaceDepositAttention');

const FINAL_STATUSES = new Set(['completed', 'cancelled', 'no_show']);
const OWNER_ROLES = new Set(['owner', 'business_admin']);
const BUSINESS_OVERVIEW_ROLES = new Set(['owner', 'business_admin', 'booking_operator']);
const NO_BOOKING_REQUESTS = {
  async listUnresolvedBookingRequests() { return []; },
};
const NO_PLANNING_REQUESTS = {
  async forReception() { return []; },
};
const NO_DASHBOARD_BACKLOG = {
  async listUnresolvedPastAppointments() { return { staff: [], appointments: [] }; },
};
const NO_HOLIDAY_ATTENTION = { async listHolidayDecisions() { return []; } };

class WorkspaceDashboardError extends Error {
  constructor(code, message, httpStatus) {
    super(message);
    this.name = 'WorkspaceDashboardError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function validViewer(viewer) {
  return Boolean(viewer && typeof viewer === 'object' && String(viewer.calendarScope || '').trim());
}

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function sessionPrincipalMatchesCurrent(sessionPrincipal, principal, linkedStaffId) {
  const sessionAdminId = positiveId(sessionPrincipal?.id);
  const currentAdminId = positiveId(principal?.id);
  const sessionStaffId = positiveId(sessionPrincipal?.linkedStaffId ?? sessionPrincipal?.staff_id);
  const sessionCalendarScope = String(sessionPrincipal?.calendarScope || sessionPrincipal?.calendar_scope || '').trim().toLowerCase();
  const currentCalendarScope = String(principal?.calendarAuthority?.calendarScope || '').trim().toLowerCase();
  return Boolean(sessionAdminId)
    && sessionAdminId === currentAdminId
    && sessionStaffId === linkedStaffId
    && sessionCalendarScope === currentCalendarScope;
}

function viewerMatchesPrincipal(viewer, principal, sessionPrincipal = null) {
  if (!validViewer(viewer) || !principal?.calendarAuthority) return false;
  const sessionScope = String(viewer.calendarScope || '').trim().toLowerCase();
  const authority = principal.calendarAuthority;
  if (authority.calendarScope === 'all_business' || authority.calendarScope === 'own_services') {
    return sessionScope === 'business_all_staff';
  }
  if (!['own', 'own_appointments'].includes(authority.calendarScope)) return false;
  const linkedStaffId = positiveId(authority.linkedStaffId);
  if (!linkedStaffId) return false;

  // #900 deliberately gives active linked staff a broad read-only Calendar
  // envelope. Own-workspace profiles remain safe by binding that envelope to the
  // current server-derived account principal before projecting an own-only
  // Dashboard. Browser-supplied viewer data alone can never satisfy this path.
  if (sessionScope === 'business_all_staff') {
    return sessionPrincipalMatchesCurrent(sessionPrincipal, principal, linkedStaffId);
  }

  return sessionScope === 'own_staff'
    && positiveId(viewer.staffId || viewer.staff_id) === linkedStaffId;
}

function dashboardAuthority(principal) {
  const authority = principal?.calendarAuthority;
  if (!authority || !hasCapability(authority, CALENDAR_CAPABILITIES.VIEW)) return null;
  const role = String(authority.businessRole || '').trim().toLowerCase();
  const isBusinessOverview = BUSINESS_OVERVIEW_ROLES.has(role)
    && authority.calendarScope === 'all_business'
    && principal.permissions?.['appointment:view'] === true;
  if (isBusinessOverview) {
    const canFinalizeAllBusiness = principal.permissions?.['booking:update'] === true;
    return {
      mode: OWNER_ROLES.has(role) ? 'owner_overview' : 'business_overview',
      linkedStaffId: positiveId(authority.linkedStaffId),
      canFinalize: canFinalizeAllBusiness,
      canFinalizeAllBusiness,
      timelineViewer: { calendarScope: 'all_business' },
    };
  }
  const linkedStaffId = positiveId(authority.linkedStaffId);
  if (!linkedStaffId) return null;
  return {
    mode: 'my_day',
    linkedStaffId,
    canFinalize: principal.permissions?.['booking:update'] === true,
    timelineViewer: { calendarScope: 'own_appointments', staffId: linkedStaffId },
  };
}

function appointmentHasStarted(item, now) {
  const start = new Date(item?.startsAt).getTime();
  return Number.isFinite(start) && start <= now.getTime();
}

function appointmentIsPast(item, now) {
  const end = new Date(item?.endsAt).getTime();
  return Number.isFinite(end) && end <= now.getTime();
}

function appointmentNeedsFinalization(item, now) {
  return Boolean(item?.revision)
    && appointmentIsPast(item, now)
    && !FINAL_STATUSES.has(String(item.status || '').toLowerCase());
}

function appointmentWithinFinalizationScope(item, authority) {
  const staffIds = [...new Set((item.staffIds || []).map(Number).filter(Number.isSafeInteger))];
  if (!staffIds.length) return false;
  if (authority.canFinalizeAllBusiness) return true;
  return staffIds.every(id => id === authority.linkedStaffId);
}

function appointmentCanBeFinalized(item, authority, now) {
  if (!authority?.canFinalize || !appointmentNeedsFinalization(item, now)) return false;
  return appointmentWithinFinalizationScope(item, authority);
}

function appointmentCanBeMarkedNoShow(item, authority, now) {
  if (!authority?.canFinalize
    || !item?.revision
    || !appointmentHasStarted(item, now)
    || FINAL_STATUSES.has(String(item.status || '').toLowerCase())) return false;
  return appointmentWithinFinalizationScope(item, authority);
}

function projectAppointment(item, authority, now, operationalDateKey = null) {
  return {
    ...item,
    operationalDateKey: operationalDateKey || null,
    needsFinalization: appointmentNeedsFinalization(item, now),
    canFinalize: appointmentCanBeFinalized(item, authority, now),
    canMarkNoShow: appointmentCanBeMarkedNoShow(item, authority, now),
  };
}

function groupOwnerAppointments(appointments, staff = []) {
  const staffNames = new Map(staff.map(person => [Number(person.id), person.displayName]));
  const groups = new Map();
  for (const appointment of appointments) {
    const staffIds = [...new Set((appointment.staffIds || []).map(Number).filter(Number.isSafeInteger))];
    const key = staffIds.length === 1 ? `staff:${staffIds[0]}` : 'shared';
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label: staffIds.length === 1 ? (staffNames.get(staffIds[0]) || 'Practitioner') : 'Shared appointments',
        appointments: [],
      });
    }
    groups.get(key).appointments.push(appointment);
  }
  return [...groups.values()];
}

function addCalendarDay(dateKey) {
  const date = new Date(`${dateKey}T12:00:00+02:00`);
  date.setUTCDate(date.getUTCDate() + 1);
  return dateKeyInBusinessTimezone(date);
}

function subtractCalendarDay(dateKey) {
  const date = new Date(`${dateKey}T12:00:00+02:00`);
  date.setUTCDate(date.getUTCDate() - 1);
  return dateKeyInBusinessTimezone(date);
}

function previousClinicDateKey(dateKey) {
  let previous = subtractCalendarDay(dateKey);
  const date = new Date(`${previous}T12:00:00+02:00`);
  if (date.getUTCDay() === 0) previous = subtractCalendarDay(previous);
  return previous;
}

function operationalDayWindow(dateKey) {
  return {
    windowStart: new Date(`${dateKey}T00:00:00+02:00`).toISOString(),
    windowEnd: new Date(`${addCalendarDay(dateKey)}T00:00:00+02:00`).toISOString(),
  };
}

function createWorkspaceDashboardService({
  calendarService = calendarReadOnlyUx,
  resolvePrincipal = adminId => resolveCalendarAuthority(pool, adminId, { additionalCapabilities: ['payment:view', 'payment:collect'] }),
  finalizeAppointmentFn = finalizeAppointment,
  canCertifyAppointmentFn = canCertifyAppointment,
  bookingRequestService = NO_BOOKING_REQUESTS,
  planningRequestService = NO_PLANNING_REQUESTS,
  backlogService = NO_DASHBOARD_BACKLOG,
  holidayAttentionService = NO_HOLIDAY_ATTENTION,
  depositAttentionService = { async list() { return null; } },
  recoveryService = null,
  bookingProblemService = { async listForDashboard() { return null; } },
} = {}) {
  if (!calendarService || typeof calendarService.buildModel !== 'function') {
    throw new Error('Workspace Dashboard requires canonical CalendarReadOnlyUx authority');
  }
  if (typeof resolvePrincipal !== 'function') throw new Error('Workspace Dashboard requires current Calendar principal resolution');
  if (typeof finalizeAppointmentFn !== 'function') throw new Error('Workspace Dashboard requires the canonical appointment finalizer');
  if (typeof canCertifyAppointmentFn !== 'function') throw new Error('Workspace Dashboard requires canonical attendance-certification authority');
  if (!bookingRequestService || typeof bookingRequestService.listUnresolvedBookingRequests !== 'function') throw new Error('Workspace Dashboard requires canonical booking-request resolution');
  if (!backlogService || typeof backlogService.listUnresolvedPastAppointments !== 'function') throw new Error('Workspace Dashboard requires canonical unresolved-past appointment authority');

  async function resolveAuthority(adminId, viewer, sessionPrincipal = null) {
    const principal = await resolvePrincipal(adminId);
    const authority = dashboardAuthority(principal);
    if (!authority || !viewerMatchesPrincipal(viewer, principal, sessionPrincipal)) {
      throw new WorkspaceDashboardError(
        'WORKSPACE_DASHBOARD_FORBIDDEN',
        'Current staff authority does not permit the operational Dashboard.',
        403
      );
    }
    return { principal, authority };
  }

  async function buildModel({ adminId, viewer, sessionPrincipal = null, now = new Date() } = {}) {
    const { principal, authority } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    const requestedDateKey = dateKeyInBusinessTimezone(now);
    const carryOverDateKey = previousClinicDateKey(requestedDateKey);
    const backlogCutoff = new Date(`${requestedDateKey}T00:00:00+02:00`).toISOString();
    const legacyPreviousDayProjection = backlogService === NO_DASHBOARD_BACKLOG;
    const [calendar, backlog] = await Promise.all([
      calendarService.buildModel({
        view: 'day',
        date: requestedDateKey,
        staff: 'all',
        viewer: authority.timelineViewer,
        now,
      }),
      legacyPreviousDayProjection
        ? calendarService.buildModel({
          view: 'day',
          date: carryOverDateKey,
          staff: 'all',
          viewer: authority.timelineViewer,
          now,
        })
        : backlogService.listUnresolvedPastAppointments({
          before: backlogCutoff,
          viewer: authority.timelineViewer,
        }),
    ]);
    const appointments = [...(calendar.timeline?.appointments || [])]
      .filter(item => item?.canonical !== false)
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
      .map(item => projectAppointment(item, authority, now, calendar.dateKey));
    const backlogAppointments = legacyPreviousDayProjection
      ? (String(backlog?.dateKey || '') === carryOverDateKey ? (backlog.timeline?.appointments || []) : [])
      : (backlog?.appointments || []);
    const carryOver = [...backlogAppointments]
      .filter(item => item?.canonical !== false)
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
      .map(item => projectAppointment(
        item,
        authority,
        now,
        legacyPreviousDayProjection ? carryOverDateKey : dateKeyInBusinessTimezone(new Date(item.startsAt)),
      ))
      .filter(item => item.needsFinalization);
    await Promise.all([...appointments, ...carryOver].map(async (item) => {
      if (!item.canFinalize && !item.canMarkNoShow) return;
      const canCertify = await canCertifyAppointmentFn(principal, item.id, pool, {
        workspace: true,
        allowBusinessBackup: authority.canFinalizeAllBusiness === true,
      });
      if (!canCertify) {
        item.canFinalize = false;
        item.canMarkNoShow = false;
      }
    }));
    const awaitingFinalization = appointments.filter(item => item.needsFinalization);
    const recentActivity = appointments
      .filter(item => ['completed', 'no_show'].includes(String(item.status || '').toLowerCase()))
      .sort((a, b) => new Date(b.endsAt).getTime() - new Date(a.endsAt).getTime())
      .slice(0, 6);
    const [bookingRequests, rescheduleRequests, holidayDecisions, planningRequests] = await Promise.all([
      bookingRequestService.listUnresolvedBookingRequests({ principal, now }),
      bookingRequestService.listPendingRescheduleRequests?.({ principal, now }) || [],
      authority.mode === 'owner_overview' && holidayAttentionService?.listHolidayDecisions
        ? holidayAttentionService.listHolidayDecisions({ now }) : [],
      planningRequestService.forReception(principal),
    ]);

    const depositQueue = await projectDeposits(principal, now);
    const bookingProblems = await bookingProblemService.listForDashboard({ adminId });
    return {
      ...(recoveryService?{recovery:await recoveryService.dashboard(principal)}:{}),
      depositQueue,
      ...(bookingProblems ? { bookingProblems } : {}),
      generatedAt: now.toISOString(),
      requestedDateKey,
      operationalDateKey: calendar.dateKey,
      carryOverDateKey,
      displayName: String(principal.display_name || 'Shiloh practitioner').trim(),
      mode: authority.mode,
      canFinalizeAllBusiness: authority.canFinalizeAllBusiness === true,
      linkedStaffId: authority.linkedStaffId,
      calendar,
      appointments,
      carryOver,
      carryOverStaff: legacyPreviousDayProjection ? (backlog.timeline?.staff || []) : (backlog?.staff || []),
      teamGroups: ['owner_overview', 'business_overview'].includes(authority.mode)
        ? groupOwnerAppointments(appointments, calendar.timeline?.staff || [])
        : [],
      awaitingFinalization,
      bookingRequests,
      planningRequests,
      rescheduleRequests,
      holidayDecisions,
      recentActivity,
      closures: calendar.timeline?.closures || [],
    };
  }

  async function projectDeposits(principal, now) {
    try {
      const items = await depositAttentionService.list({ principal, now });
      return items == null ? null : { items, unavailable: false };
    } catch (_error) {
      return principal.permissions?.['payment:view'] === true ? { items: [], unavailable: true } : null;
    }
  }

  async function depositQueue({ adminId, viewer, sessionPrincipal = null, now = new Date() } = {}) {
    const { principal } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    return projectDeposits(principal, now);
  }

  async function finalizeVisit({ adminId, viewer, sessionPrincipal = null, appointmentId, expectedRevision, outcome, paymentDecision, operationalDateKey, now = new Date() } = {}) {
    const { principal, authority } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    const id = positiveId(appointmentId);
    const targetStatus = String(outcome || '').trim().toLowerCase();
    const revisionTime = new Date(expectedRevision).getTime();
    const currentDateKey = dateKeyInBusinessTimezone(now);
    const requestedWindowDateKey = String(operationalDateKey || currentDateKey).trim();
    const validOperationalDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedWindowDateKey)
      && isOperationalDateKey(requestedWindowDateKey)
      && requestedWindowDateKey <= currentDateKey;
    if (!id
      || !['completed', 'no_show'].includes(targetStatus)
      || !Number.isFinite(revisionTime)
      || !authority.canFinalize
      || !validOperationalDate) {
      throw new WorkspaceDashboardError('WORKSPACE_DASHBOARD_FINALIZE_INVALID', 'This finalization request is invalid.', 400);
    }
    const result = await finalizeAppointmentFn(principal, id, targetStatus, {
      ...operationalDayWindow(requestedWindowDateKey),
      expectedRevision: String(expectedRevision),
      workspace: true,
      ...(targetStatus === 'completed' ? { paymentDecision: require('./workspaceCompletionPayment').validateCompletionPayment(paymentDecision) } : {}),
      allowBusinessBackup: authority.canFinalizeAllBusiness === true,
      ...(targetStatus === 'no_show' ? { allowStartedNoShow: true } : {}),
    });
    if (result?.status === 'updated') return { ok: true, appointmentId: id, outcome: targetStatus, paymentOutcome: result.paymentOutcome };
    if (result?.status === 'certification_forbidden') {
      throw new WorkspaceDashboardError('WORKSPACE_DASHBOARD_FINALIZE_FORBIDDEN', 'Current authority cannot finalize this appointment.', 403);
    }
    if (['stale_or_forbidden', 'stale_revision'].includes(result?.status)) {
      throw new WorkspaceDashboardError('WORKSPACE_DASHBOARD_FINALIZE_STALE', 'This appointment changed. Refresh the Dashboard before trying again.', 409);
    }
    throw new WorkspaceDashboardError('WORKSPACE_DASHBOARD_FINALIZE_INVALID', 'This appointment outcome cannot be recorded.', 400);
  }

  async function resolveBookingRequest({ adminId, viewer, sessionPrincipal = null, appointmentId, expectedRevision, expectedAppointmentRevision, expectedApprovalRevision, paymentDecision, action, startsAt, staffId, staffIds, serviceId } = {}) {
    const { principal } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    const input = { principal, appointmentId, expectedRevision };
    if (action === 'already-attended') return alreadyAttended({ ...input, expectedAppointmentRevision, expectedApprovalRevision, paymentDecision });
    if (action === 'accept' && typeof bookingRequestService.acceptRequestedAppointment === 'function') return bookingRequestService.acceptRequestedAppointment(input);
    if (action === 'propose' && typeof bookingRequestService.proposeAlternative === 'function') return bookingRequestService.proposeAlternative({ ...input, startsAt, staffId, staffIds, serviceId });
    throw new WorkspaceDashboardError('WORKSPACE_BOOKING_REQUEST_INVALID', 'Choose a valid booking-request resolution.', 400);
  }

  async function resolveRescheduleRequest({ adminId, viewer, sessionPrincipal = null, requestId, decision } = {}) {
    const { principal } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    if (typeof bookingRequestService.decideReceptionReschedule !== 'function') {
      throw new WorkspaceDashboardError('WORKSPACE_RESCHEDULE_UNAVAILABLE', 'Reception time-change decisions are unavailable.', 503);
    }
    return bookingRequestService.decideReceptionReschedule({ principal, requestId, decision });
  }

  async function resolvePlanningRequest({ adminId, viewer, sessionPrincipal = null, requestId, action, appointmentId, expectedRevision, operationId, confirmed } = {}) {
    const { principal } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    if (['attended','cancelled'].includes(action)) return planningRequestService.resolveCompletion({principal,requestId,action,appointmentId,expectedRevision,operationId,confirmed});
    return planningRequestService.decide({ principal, id:requestId, action, appointmentId });
  }

  async function completeCouplesEnquiry({adminId,viewer,sessionPrincipal=null,requestId,action,payload}={}) {
    const {principal}=await resolveAuthority(adminId,viewer,sessionPrincipal);
    return planningRequestService.completeCouplesEnquiry({principal,id:requestId,action,payload});
  }

  async function planningAppointments({ adminId, viewer, sessionPrincipal = null, requestId, attended=false } = {}) {
    const { principal } = await resolveAuthority(adminId, viewer, sessionPrincipal);
    if(attended) return planningRequestService.attendedAppointments({principal,requestId});
    return planningRequestService.appointmentsForRequest({ principal, id:requestId });
  }

  async function recovery(session, query, input) {
    const {principal}=await resolveAuthority(session.adminId,session.viewer,session.accountPrincipal);
    if(!recoveryService?.eligible(principal)) throw new WorkspaceDashboardError('FORBIDDEN','Unavailable',403);
    const service=recoveryService.createRecovery();
    if(!query) return service.save(principal.id,input);
    const filter=['open','due','mine','reopening','history'].includes(query.list)?query.list:'open';
    return service.list(principal,filter,/^[1-9]\d{0,5}$/.test(query.page)?Number(query.page):1);
  }

  return { recovery, buildModel, depositQueue, finalizeVisit, resolveBookingRequest, resolveRescheduleRequest, resolvePlanningRequest, planningAppointments, completeCouplesEnquiry };
}

const service = createWorkspaceDashboardService({
  bookingRequestService: bookingRequestResolution,
  planningRequestService: createClientPlanningRequestService(),
  backlogService: workspaceDashboardBacklog,
  holidayAttentionService: workspaceHolidayAttention,
  depositAttentionService: workspaceDepositAttention,
  recoveryService:require('./workspaceRecovery'),
  bookingProblemService:bookingSubmissionIncidents,
});

module.exports = {
  WorkspaceDashboardError,
  validViewer,
  viewerMatchesPrincipal,
  dashboardAuthority,
  appointmentCanBeFinalized,
  appointmentCanBeMarkedNoShow,
  appointmentNeedsFinalization,
  groupOwnerAppointments,
  previousClinicDateKey,
  operationalDayWindow,
  createWorkspaceDashboardService,
  ...service,
};
