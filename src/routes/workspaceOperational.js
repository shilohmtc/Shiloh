const { createBookingPaymentService } = require('../services/bookingPayments');
const { renderWorkspacePaymentReview } = require('../presentation/workspacePaymentReviewUx');
const { service:bookingIncidents, BookingIncidentError } = require('../services/bookingSubmissionIncidents');
const { bookingProblemsContent, bookingProblemsClientScript } = require('../presentation/bookingProblemsUx');
const {attachBookingNotePresence}=require('../services/workspaceAppointmentNotes');
'use strict';

const express = require('express');
const {couplesEnquiryClientScript}=require('../presentation/couplesEnquiryUx');
const { staffDetailAuthEnabled, staffDetailsRetired } = require('../services/staffDetailIdentity');
const workspaceDashboard = require('../services/workspaceDashboard');
const { workspaceDashboardAttention } = require('../services/workspaceDashboardAttention');
const workspaceNavigation = require('../services/workspaceNavigation');
const {
  renderDashboardPage,
  renderDashboardUnavailablePage,
  dashboardClientScript,
  planningRequestClientScript,
  depositQueueContent,
  depositQueueClientScript,
} = require('../presentation/workspaceDashboardUx');
const { decorateWorkspaceAppointmentLinks } = require('../presentation/calendarAppointmentDetailLinks');
const { workspaceNavigationClientScript } = require('../presentation/workspaceShell');
const { workspaceIconClientScript } = require('../presentation/workspaceIconClient');
const { calendarDesktopApprovedClientScript } = require('../presentation/calendarDesktopApprovedUx');
const { calendarDesktopFitCanvasClientScript } = require('../presentation/calendarDesktopFitCanvasUx');
const {
  requireStaffSession,
  sameOriginGuard,
  csrfGuard,
} = require('../middleware/staffBrowserSession');

function isWorkspaceOperationalEnabled(env = process.env) {
  return String(env.SHILOH_CALENDAR_READONLY_UX_ENABLED || '').trim().toLowerCase() === 'true'
    && String(env.SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED || '').trim().toLowerCase() === 'true';
}

function isStaffPasskeyAuthEnabled(env = process.env) {
  return String(env.SHILOH_STAFF_PASSKEY_AUTH_ENABLED || '').trim().toLowerCase() === 'true';
}

function isSharedReceptionViewer(viewer = {}) {
  return String(viewer?.role || '') === 'receptionist'
    && String(viewer?.businessRole || '') === 'booking_operator'
    && viewer?.linkedStaffId == null
    && String(viewer?.calendarScope || '') === 'all_business'
    && String(viewer?.serviceScope || '') === 'all_services';
}

function accountNavigationMetadata({ viewer, passkeyEnabled = false } = {}) {
  const sharedReception = isSharedReceptionViewer(viewer);
  return {
    mode: sharedReception ? 'shared_reception' : 'personal',
    lockWorkspace: sharedReception && Boolean(passkeyEnabled),
  };
}

function passkeyNavigationClientScript(env = process.env) {
  if (staffDetailsRetired(env)) return `(()=>{'use strict';const account=document.querySelector('[data-workspace-account-footer]');if(!account||account.querySelector('[data-workspace-passkey-security]'))return;const keys=document.createElement('a');keys.className='workspace-account-signout';keys.href='/calendar/staff-auth/passkeys/manage';keys.textContent='My passkeys';keys.dataset.workspacePasskeySecurity='true';account.appendChild(keys);})();`;
  if (staffDetailAuthEnabled(env)) return `(()=>{'use strict';const account=document.querySelector('[data-workspace-account-footer]');if(!account||account.querySelector('[data-workspace-staff-details]'))return;const link=document.createElement('a');link.className='workspace-account-signout';link.href='/calendar/staff-auth/details/manage';link.dataset.workspaceStaffDetails='true';link.textContent='My sign-in details';account.appendChild(link);const keys=document.createElement('a');keys.className='workspace-account-signout';keys.href='/calendar/staff-auth/passkeys/manage';keys.textContent='My passkeys';keys.dataset.workspacePasskeySecurity='true';account.appendChild(keys);})();`;
  if (!isStaffPasskeyAuthEnabled(env)) return '';
  return `(()=>{'use strict';const account=document.querySelector('[data-workspace-account-footer]');if(!account||account.querySelector('[data-workspace-passkey-security]'))return;const link=document.createElement('a');link.className='workspace-account-signout';link.href='/calendar/staff-auth/passkeys/manage';link.dataset.workspacePasskeySecurity='true';link.textContent='Devices & sign-in';const details=document.createElement('a');details.className='workspace-account-signout';details.href='/calendar/staff-auth/details/manage';details.textContent='My sign-in details';account.appendChild(details);const signout=account.querySelector('[data-shiloh-logout]');if(signout)account.insertBefore(link,signout);else account.appendChild(link);})();`;
}

function receptionLockNavigationClientScript(env = process.env) {
  if (!isStaffPasskeyAuthEnabled(env)) return '';
  return `(()=>{'use strict';const button=document.querySelector('[data-shiloh-logout]');if(!button)return;fetch('/calendar/workspace/navigation',{credentials:'same-origin',headers:{Accept:'application/json'}}).then(async(response)=>{if(!response.ok)return null;return response.json();}).then((data)=>{if(!data||!data.account||data.account.lockWorkspace!==true)return;button.textContent='Lock workspace';button.setAttribute('aria-label','Lock Shiloh Workspace');button.dataset.shilohLockWorkspace='true';button.addEventListener('click',()=>{setTimeout(()=>{const status=document.querySelector('[data-shiloh-calendar-access-status]');if(status)status.textContent='Locking workspace…';},0);});}).catch(()=>{});})();`;
}

function setWorkspaceOperationalSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

function stabilizeDashboardShell(html) {
  const style = '<style data-dashboard-shell-stability>@media(min-width:901px){.workspace-nav{position:sticky;top:0;height:100vh;align-self:start;overflow-y:auto}}@media(max-width:700px){.booking-request .action-button{min-height:46px!important}}</style>';
  const source = String(html || '');
  return source.includes('</head>') ? source.replace('</head>', `${style}</head>`) : source;
}

function dashboardCalendarHref(model = {}) {
  const dateKey = String(model.operationalDateKey || '').trim();
  return `/calendar/read-only?view=week${dateKey ? `&date=${encodeURIComponent(dateKey)}` : ''}&staff=all&phoneStaff=default`;
}

function dashboardSafeError(error) {
  if (Number(error?.httpStatus) === 403) return { status: 403, message: 'Your authenticated Shiloh access does not permit the operational Dashboard.' };
  return { status: 503, message: 'Canonical operational Dashboard data is temporarily unavailable.' };
}

function dashboardMutationError(error) {
  const status = [400, 403, 409, 422].includes(Number(error?.httpStatus)) ? Number(error.httpStatus) : 503;
  return {
    status,
    code: String(error?.code || 'WORKSPACE_DASHBOARD_UNAVAILABLE'),
    message: status === 503 ? 'Canonical Workspace operation is temporarily unavailable.' : error.message,
  };
}

function createWorkspaceOperationalRouter({
  env = process.env,
  sessionService,
  dashboardService = workspaceDashboard,
  paymentReviewService = createBookingPaymentService(),
  incidentService = bookingIncidents,
  navigationService = workspaceNavigation,
  renderDashboard = renderDashboardPage,
  renderUnavailable = renderDashboardUnavailablePage,
  staffAccessPath = '/calendar/staff',
} = {}) {
  if (!sessionService) throw new Error('Workspace operational routes require the existing staff browser session service');
  const router = express.Router();
  const requireSession = requireStaffSession({ service: sessionService, env, humanNavigationSigninPath: staffAccessPath });
  const sameOrigin = sameOriginGuard({ env });
  const requireCsrf = csrfGuard({ service: sessionService });

  router.get('/nav.js', (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).type('application/javascript').send(`${workspaceNavigationClientScript()}\n${passkeyNavigationClientScript(env)}\n${receptionLockNavigationClientScript(env)}\n${workspaceIconClientScript()}\n${calendarDesktopApprovedClientScript()}\n${calendarDesktopFitCanvasClientScript()}`);
  });

  router.use((req, res, next) => {
    setWorkspaceOperationalSecurityHeaders(res);
    if (!isWorkspaceOperationalEnabled(env)) return res.sendStatus(404);
    return next();
  });
  router.use(requireSession);

  const recoveryUx=require('../presentation/workspaceRecoveryUx');
  router.get('/recovery.js',(_req,res)=>res.type('application/javascript').send(recoveryUx.script()));
  router.get('/recovery',async(req,res)=>{
    try { return res.type('html').send(recoveryUx.renderRecovery(await dashboardService.recovery(req.staffBrowserSession,req.query))); }
    catch(error){return res.status(error.recoveryStatus||error.httpStatus||503).send('Follow-ups unavailable. Return to Dashboard and refresh.');}
  });
  router.post('/recovery',sameOrigin,requireCsrf,async(req,res)=>{
    try {
      await dashboardService.recovery(req.staffBrowserSession,null,req.body);
      return res.json({saved:true});
    }catch(error){return res.status(error.recoveryStatus||error.httpStatus||503).json({saved:false});}
  });

  router.get('/client.js', (_req, res) => {
    return res.status(200).type('application/javascript').send(dashboardClientScript() + '\n' + planningRequestClientScript() + '\n' + couplesEnquiryClientScript() + '\n' + depositQueueClientScript() + '\n' + bookingProblemsClientScript());
  });

  function incidentError(error,res) {
    const known = error instanceof BookingIncidentError;
    return res.status(known ? error.httpStatus : 503).json({ error:known ? error.message : 'Booking support links are temporarily unavailable.' });
  }
  router.get('/booking-problems',async (req,res) => {
    try { return res.type('html').send(bookingProblemsContent(await incidentService.list({
      adminId:req.staffBrowserSession.adminId,status:req.query.status,offset:req.query.offset,
    }))); } catch(error) { return incidentError(error,res); }
  });
  router.get('/booking-problems/:reference/client',async (req,res) => {
    try { const result=await incidentService.openClient({adminId:req.staffBrowserSession.adminId,reference:req.params.reference});
      res.setHeader('Referrer-Policy','no-referrer');return res.redirect(303,result.href);
    } catch(error) { return incidentError(error,res); }
  });
  router.post('/booking-problems/:reference/resolve',sameOrigin,requireCsrf,async (req,res) => {
    if (!req.body || typeof req.body!=='object' || Array.isArray(req.body) || Object.keys(req.body).some(k=>k!=='revision')) {
      return res.status(422).json({error:'Reload this booking problem before resolving it.'});
    }
    try { return res.json(await incidentService.resolve({adminId:req.staffBrowserSession.adminId,
      reference:req.params.reference,revision:req.body.revision})); }
    catch(error) { return incidentError(error,res); }
  });

  router.get('/navigation', async (req, res) => {
    try {
      const navigation = await navigationService.resolve({ session: req.staffBrowserSession });
      return res.status(200).json({
        ...navigation,
        account: accountNavigationMetadata({
          viewer: req.staffBrowserSession?.accountPrincipal,
          passkeyEnabled: isStaffPasskeyAuthEnabled(env),
        }),
      });
    } catch (_error) {
      return res.status(403).json({ error: 'Workspace navigation is unavailable.' });
    }
  });

  // Read-only projection; never consume /push/pending to calculate an app badge.
  router.get('/attention-count', async (req, res) => {
    try {
      const model = await dashboardService.buildModel({
        adminId: req.staffBrowserSession.adminId,
        viewer: req.staffBrowserSession.viewer,
        sessionPrincipal: req.staffBrowserSession.accountPrincipal || null,
      });
      // An unavailable queue cannot truthfully become zero (or a partial total).
      if (model.recovery?.unavailable || model.bookingProblems?.unavailable) return res.sendStatus(503);
      return res.json({ count: workspaceDashboardAttention(model).count });
    } catch (error) {
      return res.sendStatus(dashboardSafeError(error).status);
    }
  });

  router.get('/payments', async (req, res) => {
    try {
      const [review, deposits] = await Promise.all([
        paymentReviewService.getWorkspaceReview({ adminId: req.staffBrowserSession?.adminId, after: req.query.after, isCancelled: () => res.destroyed }),
        dashboardService.depositQueue({ adminId: req.staffBrowserSession?.adminId, viewer: req.staffBrowserSession?.viewer, sessionPrincipal: req.staffBrowserSession?.accountPrincipal || null }).catch(() => ({ unavailable: true, items: [] })),
      ]);
      return res.status(review.state === 'unavailable' ? 503 : 200).type('html').send(renderWorkspacePaymentReview({ review, deposits }));
    } catch (error) {
      if (error.httpStatus === 400) return res.status(400).type('text/plain').send('Choose a valid payment review page.');
      return res.status(503).type('html').send(renderWorkspacePaymentReview());
    }
  });

  router.get('/deposits', async (req, res) => {
    try {
      const queue = await dashboardService.depositQueue({
        adminId: req.staffBrowserSession?.adminId,
        viewer: req.staffBrowserSession?.viewer,
        sessionPrincipal: req.staffBrowserSession?.accountPrincipal || null,
      });
      return res.status(queue?.unavailable ? 503 : 200).type('html').send(depositQueueContent(queue));
    } catch (_error) {
      return res.status(403).type('html').send('');
    }
  });

  router.get('/', async (req, res) => {
    try {
      const model = await dashboardService.buildModel({
        adminId: req.staffBrowserSession?.adminId,
        viewer: req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal
          ? { sessionPrincipal: req.staffBrowserSession.accountPrincipal }
          : {}),
      });
      await attachBookingNotePresence(model,req.staffBrowserSession?.adminId);
      const dashboardHtml = renderDashboard(model, {
        bookingRequestReference: req.query.bookingRequest,
        staffAccessScriptPath: `${staffAccessPath}/client.js`,
        navigation: { calendarHref: dashboardCalendarHref(model) },
      });
      return res.status(200).type('html').send(
        stabilizeDashboardShell(decorateWorkspaceAppointmentLinks(dashboardHtml)),
      );
    } catch (error) {
      const safe = dashboardSafeError(error);
      return res.status(safe.status).type('html').send(renderUnavailable({ message: safe.message }));
    }
  });

  router.post('/appointments/:appointmentId/finalize', sameOrigin, requireCsrf, async (req, res) => {
    try {
      const result = await dashboardService.finalizeVisit({
        adminId: req.staffBrowserSession?.adminId,
        viewer: req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal
          ? { sessionPrincipal: req.staffBrowserSession.accountPrincipal }
          : {}),
        appointmentId: req.params.appointmentId,
        expectedRevision: req.body?.expectedRevision,
        outcome: req.body?.outcome,
        paymentDecision: req.body?.paymentDecision,
        operationalDateKey: req.body?.operationalDateKey,
      });
      return res.status(200).json(result);
    } catch (error) {
      const safe = dashboardMutationError(error);
      return res.status(safe.status).json({ error: safe.message, code: safe.code, requestId: req.id });
    }
  });

  async function bookingRequestAction(req, res, action) {
    try {
      const result = await dashboardService.resolveBookingRequest({
        adminId: req.staffBrowserSession?.adminId,
        viewer: req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal
          ? { sessionPrincipal: req.staffBrowserSession.accountPrincipal }
          : {}),
        appointmentId: req.params.appointmentId,
        action,
        expectedRevision: req.body?.expectedRevision,
        ...(action === 'already-attended' ? { expectedAppointmentRevision: req.body?.expectedAppointmentRevision,
          expectedApprovalRevision: req.body?.expectedApprovalRevision, paymentDecision: req.body?.paymentDecision } : {}),
        startsAt: req.body?.startsAt,
        staffId: req.body?.staffId,
        ...(req.body?.staffIds!==undefined ? {staffIds:req.body.staffIds} : {}),
        serviceId: req.body?.serviceId,
      });
      return res.status(200).json(result);
    } catch (error) {
      const safe = dashboardMutationError(error);
      return res.status(safe.status).json({ error: safe.message, code: safe.code, requestId: req.id });
    }
  }

  router.post('/booking-requests/:appointmentId/already-attended', sameOrigin, requireCsrf,
    (req, res) => bookingRequestAction(req, res, 'already-attended'));
  router.post('/booking-requests/:appointmentId/accept', sameOrigin, requireCsrf,
    (req, res) => bookingRequestAction(req, res, 'accept'));
  router.post('/booking-requests/:appointmentId/propose', sameOrigin, requireCsrf,
    (req, res) => bookingRequestAction(req, res, 'propose'));

  async function couplesEnquiryAction(req,res,action) {
    try {
      const result=await dashboardService.completeCouplesEnquiry({adminId:req.staffBrowserSession?.adminId,
        viewer:req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal ? {sessionPrincipal:req.staffBrowserSession.accountPrincipal} : {}),
        requestId:req.params.requestId,action,payload:req.body||{}});
      return res.status(200).json(result);
    } catch(error) { const safe=dashboardMutationError(error); return res.status(safe.status).json({error:safe.message,code:safe.code,requestId:req.id}); }
  }
  router.get('/planning-requests/:requestId/couples', (req,res)=>couplesEnquiryAction(req,res,'options'));
  router.post('/planning-requests/:requestId/couples/:action',sameOrigin,requireCsrf,(req,res)=>couplesEnquiryAction(req,res,req.params.action));

  router.get('/planning-requests/:requestId/appointments', async (req, res) => {
    try {
      const result = await dashboardService.planningAppointments({
        adminId:req.staffBrowserSession?.adminId,
        viewer:req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal ? { sessionPrincipal:req.staffBrowserSession.accountPrincipal } : {}),
        requestId:req.params.requestId,
        attended:req.query?.kind==='attended',
      });
      return res.status(200).json(result);
    } catch (error) {
      const safe = dashboardMutationError(error);
      return res.status(safe.status).json({ error:safe.message, code:safe.code, requestId:req.id });
    }
  });

  router.post('/planning-requests/:requestId/:action', sameOrigin, requireCsrf, async (req, res) => {
    try {
      const result = await dashboardService.resolvePlanningRequest({
        adminId:req.staffBrowserSession?.adminId,
        viewer:req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal ? { sessionPrincipal:req.staffBrowserSession.accountPrincipal } : {}),
        requestId:req.params.requestId,
        action:req.params.action,
        appointmentId:req.body?.appointmentId,
        expectedRevision:req.body?.expectedRevision,
        operationId:req.body?.operationId,
        confirmed:req.body?.confirmed,
      });
      return res.status(200).json(result);
    } catch (error) {
      const safe = dashboardMutationError(error);
      return res.status(safe.status).json({ error:safe.message, code:safe.code, requestId:req.id });
    }
  });

  router.post('/human-handoffs/:handoffId/close', sameOrigin, requireCsrf, (_req, res) => {
    return res.status(410).json({ error:'Reception contact no longer needs a handoff.', code:'HUMAN_HANDOFF_RETIRED' });
  });

  router.post('/reschedule-requests/:requestId/:decision', sameOrigin, requireCsrf, async (req, res) => {
    try {
      const result = await dashboardService.resolveRescheduleRequest({
        adminId: req.staffBrowserSession?.adminId,
        viewer: req.staffBrowserSession?.viewer,
        ...(req.staffBrowserSession?.accountPrincipal
          ? { sessionPrincipal: req.staffBrowserSession.accountPrincipal }
          : {}),
        requestId: req.params.requestId,
        decision: req.params.decision,
      });
      return res.status(200).json(result);
    } catch (error) {
      const safe = dashboardMutationError(error);
      return res.status(safe.status).json({ error: safe.message, code: safe.code, requestId: req.id });
    }
  });

  return router;
}

module.exports = {
  isWorkspaceOperationalEnabled,
  isStaffPasskeyAuthEnabled,
  isSharedReceptionViewer,
  accountNavigationMetadata,
  passkeyNavigationClientScript,
  receptionLockNavigationClientScript,
  setWorkspaceOperationalSecurityHeaders,
  stabilizeDashboardShell,
  dashboardCalendarHref,
  dashboardSafeError,
  dashboardMutationError,
  createWorkspaceOperationalRouter,
};
