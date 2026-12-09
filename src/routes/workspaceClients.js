const {createClientInsightsService}=require('../services/clientInsights');
const {renderClientInsightsPage}=require('../presentation/clientInsightsUx');
const {clientInsightsReturnHref}=require('../presentation/clientInsightsContext');
const express = require('express');
const workspaceNavigation = require('../services/workspaceNavigation');
const workspaceClients = require('../services/workspaceClients');
const { createBookingPaymentService } = require('../services/bookingPayments');
const { directoryPaymentScript } = require('../presentation/clientDirectoryPaymentUx');
const workspaceClientNotifications = require('../services/workspaceClientNotifications');
const workspaceClientMutations = require('../services/workspaceClientMutations');
const {
  renderClientListPage,
  renderClientManagementPage,
  renderClientsUnavailablePage,
} = require('../presentation/workspaceClientsUx');
const { renderClientDetailPageWithCommunications } = require('../presentation/workspaceCommunicationEvidenceUx');
const {
  injectClientListManagement,
  injectClientDetailManagement,
  workspaceClientsManageClientScript,
} = require('../presentation/workspaceClientsManageUx');
const { requireStaffSession, sameOriginGuard, csrfGuard } = require('../middleware/staffBrowserSession');
const { injectClientCreditSummary } = require('../presentation/clientCreditSummaryUx');
const { createClientTreatmentCreditService } = require('../services/clientTreatmentCredit');
const { injectClientConsultationHistory, renderPolicyDocument, documentClientScript } = require('../presentation/workspaceClientDocumentsUx');
const { renderSubmissionPage } = require('../presentation/workspaceFormsUx');

function isWorkspaceClientsEnabled(env = process.env) {
  return String(env.SHILOH_CALENDAR_READONLY_UX_ENABLED || '').trim().toLowerCase() === 'true'
    && String(env.SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED || '').trim().toLowerCase() === 'true';
}

function setWorkspaceClientsSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

function safeError(error) {
  const status = Number(error?.httpStatus) || 503;
  if (status === 400) return { status, message: 'The requested Clients view is invalid.' };
  if (status === 403) return { status, message: 'Your authenticated Shiloh access does not permit client lookup.' };
  if (status === 404) return { status, message: 'That canonical client was not found.' };
  return { status: 503, message: 'Canonical client reads are temporarily unavailable.' };
}

function pageOptions(req, staffAccessPath, extras = {}) {
  return {
    staffAccessScriptPath: `${staffAccessPath}/client.js`,
    calendarNavigationAllowed: Boolean(req.staffBrowserSession?.viewer),
    ...extras,
  };
}

function createWorkspaceClientListHandler({
  env = process.env,
  service = workspaceClients,
  renderPage = renderClientListPage,
  navigationService = workspaceNavigation,
  renderUnavailable = renderClientsUnavailablePage,
  injectManagement = injectClientListManagement,
  staffAccessPath = '/calendar/staff',
} = {}) {
  return async function workspaceClientListHandler(req, res) {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(env)) return res.status(404).type('text/plain').send('Not Found');
    try {
      const model = await service.listClients({
        adminId: req.staffBrowserSession?.adminId,
        q: req.query?.q,
        status: req.query?.status,
        offset: req.query?.offset,
      });
      const html = injectManagement(renderPage(model, pageOptions(req, staffAccessPath)), model, {
        checkinEnabled:String(env.SHILOH_CLINIC_IPAD_CHECKIN_ENABLED).toLowerCase() === 'true',
      });
      return res.status(200).type('html').send(html);
    } catch (error) {
      if (error?.code === 'WORKSPACE_CLIENTS_FORBIDDEN') {
        // Keep independently granted tools reachable without reading any client data.
        try {
          const destinations = await navigationService.resolve({ session: req.staffBrowserSession });
          const navigation = Object.fromEntries(['messages', 'vouchers', 'rewards', 'forms']
            .filter(key => destinations[key]?.allowed === true && destinations[key]?.href)
            .map(key => [`${key}Href`, destinations[key].href]));
          if (Object.keys(navigation).length) return res.status(200).type('html').send(renderClientManagementPage(navigation, pageOptions(req, staffAccessPath)));
        } catch (_error) { /* Preserve the original denied response if navigation is unavailable. */ }
      }
      const safe = safeError(error);
      return res.status(safe.status).type('html').send(renderUnavailable({ code: error?.code, message: safe.message }));
    }
  };
}

function createWorkspaceClientDetailHandler({
  env = process.env,
  service = workspaceClients,
  notificationService = workspaceClientNotifications,
  renderPage = renderClientDetailPageWithCommunications,
  renderUnavailable = renderClientsUnavailablePage,
  injectManagement = injectClientDetailManagement,
  mutationService = workspaceClientMutations,
  staffAccessPath = '/calendar/staff',
  creditService = createClientTreatmentCreditService(),
} = {}) {
  return async function workspaceClientDetailHandler(req, res) {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(env)) return res.status(404).type('text/plain').send('Not Found');
    try {
      const model = await service.getClientDetail({
        adminId: req.staffBrowserSession?.adminId,
        clientId: req.params?.id,
        historyOffset: req.query?.historyOffset,
        policyOffset: req.query?.policyOffset,
        formsPage: req.query?.formsPage,
        services: req.query?.services,
      });
      const returnTo = String(req.query?.returnTo || '');
      model.clientListReturnHref = clientInsightsReturnHref(returnTo) || require('../presentation/clientDirectoryContext').clientDirectoryReturnHref(returnTo);
      if (returnTo.startsWith('/calendar/read-only?') && returnTo.length <= 2000) {
        const appointment = new URL(returnTo, 'https://calendar.invalid').searchParams.get('appointment');
        if (/^[1-9][0-9]*$/.test(appointment || '')) model.returnHref = require('../presentation/calendarReturnContext').calendarReturnHref(returnTo, appointment);
      }
      let notificationActionAllowed = false;
      try {
        notificationActionAllowed = Boolean(await notificationService.resolveAccess(req.staffBrowserSession?.adminId));
      } catch (_error) {
        notificationActionAllowed = false;
      }
      let credit = null, creditUnavailable = false;
      try {
        await creditService.canView(req.staffBrowserSession.adminId);
        try {
          credit = await creditService.getClientModel({ adminId: req.staffBrowserSession.adminId, clientId: model.client.id });
          if (!Number.isFinite(Number(credit.balance))) { credit = null; creditUnavailable = true; }
        } catch (error) { if (error.httpStatus !== 403) creditUnavailable = true; }
      } catch (_error) { /* No balance or action without explicit credit authority. */ }
      if (model.manageAllowed && model.authority?.businessRole === 'owner' && model.authority.deleteAllowed) {
        model.staffPilotCard = await mutationService.staffPilotCard({adminId:req.staffBrowserSession.adminId, profile:model.client});
      }
      const html = injectClientConsultationHistory(renderPage(model, pageOptions(req, staffAccessPath, { notificationActionAllowed })), model);
      return res.status(200).type('html').send(injectClientCreditSummary(injectManagement(html, model), { clientId: model.client.id, credit, unavailable: creditUnavailable }));
    } catch (error) {
      const safe = safeError(error);
      return res.status(safe.status).type('html').send(renderUnavailable({ code: error?.code, message: safe.message }));
    }
  };
}

function createWorkspaceClientsRouter({ sessionService, ...options } = {}) {
  if (!sessionService) throw new Error('Workspace Clients requires the existing staff browser session service');
  const service = options.service || workspaceClients;
  const mutationService = options.mutationService || workspaceClientMutations;
  const router = express.Router();
  router.use(requireStaffSession({ service: sessionService, env: options.env }));
  router.get('/documents.js', (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    return res.type('application/javascript').send(documentClientScript());
  });
  for (const [path, method, referenceKey, render] of [
    ['/:id/policy-acceptances/:reference', 'getPolicyDocument', 'acceptanceId', renderPolicyDocument],
    ['/:id/consultation-forms/:reference', 'getConsultationDocument', 'submissionId', model => renderSubmissionPage(model, { clientProfileId: model.clientProfileId })],
  ]) {
    router.get(path, async (req, res) => {
      setWorkspaceClientsSecurityHeaders(res);
      if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
      try {
        const model = await service[method]({ adminId: req.staffBrowserSession?.adminId, clientId: req.params.id, [referenceKey]: req.params.reference });
        return res.type('html').send(render(model));
      } catch (error) {
        const safe = safeError(error);
        return res.status(safe.status).type('html').send(renderClientsUnavailablePage({ message: safe.message }));
      }
    });
  }
  router.get('/payments.js', (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    return res.type('application/javascript').send(directoryPaymentScript());
  });
  router.get('/payment-review', async (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    try {
      await service.requireAccess(req.staffBrowserSession?.adminId);
      const payments = options.paymentService || createBookingPaymentService();
      const ids = String(req.query?.ids || '').split(',');
      const reviews = await payments.getDirectoryReviews({ adminId: req.staffBrowserSession.adminId, ids, isCancelled: () => res.destroyed });
      if (res.destroyed) return;
      return res.json({ reviews });
    } catch (error) { return res.status([400,403].includes(error.httpStatus) ? error.httpStatus : 503).json({ error: 'Payment review unavailable.' }); }
  });
  router.get('/search.js', (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    return res.type('application/javascript').send(require('../presentation/workspaceClientSearchUx').clientSearchScript());
  });
  router.get('/home.js', (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    return res.type('application/javascript').send(require('../presentation/workspaceClientHomeUx').clientHomeScript());
  });
  router.get('/manage.js', async (req, res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    try {
      if (!(await mutationService.resolveManageAccess(req.staffBrowserSession?.adminId))) return res.sendStatus(403);
      return res.status(200).type('application/javascript').send(workspaceClientsManageClientScript());
    } catch (_error) {
      return res.sendStatus(403);
    }
  });
  for (const kind of ['rewards', 'vouchers']) router.post('/:id/actions/' + kind, sameOriginGuard({env:options.env}), csrfGuard({service:sessionService}), async (req,res,next) => {
    setWorkspaceClientsSecurityHeaders(res);
    if (!isWorkspaceClientsEnabled(options.env || process.env)) return res.sendStatus(404);
    try {
      const input = {...req.body, adminId:req.staffBrowserSession.adminId, contextClientId:req.params.id, sendDigitalCopy:false};
      const actionService = kind === 'rewards' ? (options.rewardsService || require('../services/shilohRewards').createShilohRewardsService({db:require('../db/pool').pool})) : (options.voucherService || require('../services/giftVouchers').createGiftVoucherService({db:require('../db/pool').pool}));
      const result = kind === 'rewards' ? await actionService.adjust(input) : await actionService.createWalkInVoucher(input);
      return res.status(200).json(result);
    } catch(error) {
      if (error.httpStatus) return res.status(error.httpStatus).json({error:error.message,code:error.code});
      return next(error);
    }
  });
  router.get('/', createWorkspaceClientListHandler({ ...options, service }));
  router.get('/insights', async (req,res) => {
    setWorkspaceClientsSecurityHeaders(res);
    if(!isWorkspaceClientsEnabled(options.env || process.env))return res.sendStatus(404);
    try {
      const insights=options.insightsService || createClientInsightsService({accessService:service});
      const model=await insights.getModel({adminId:req.staffBrowserSession?.adminId,months:req.query.months ?? 2,offset:req.query.offset});
      model.directoryHref=require('../presentation/clientDirectoryContext').clientDirectoryReturnHref(req.query.returnTo)||'/calendar/clients';
      return res.type('html').send(renderClientInsightsPage(model,pageOptions(req,options.staffAccessPath || '/calendar/staff')));
    }catch(error){
      const safe=safeError(error);
      return res.status(safe.status).type('html').send(renderClientsUnavailablePage({message:error.httpStatus===400?'Choose the 2- or 5-month view.':safe.message}));
    }
  });
  router.get('/:id', createWorkspaceClientDetailHandler({ ...options, service }));
  return router;
}

module.exports = {
  isWorkspaceClientsEnabled,
  setWorkspaceClientsSecurityHeaders,
  safeError,
  pageOptions,
  createWorkspaceClientListHandler,
  createWorkspaceClientDetailHandler,
  createWorkspaceClientsRouter,
};
