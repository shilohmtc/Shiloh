const { MorningOfferError } = require('../services/morningWelcomeOffer');
const { myShilohFormReturnProof } = require('../services/consultationFormReturn');
const { confirmationClientScript, confirmationStyles } = require('../presentation/workspaceConfirmation');
'use strict';

const path = require('path');
const {clientDetailsRetired}=require('../services/clientCodeReleasePolicy');
const fs = require('node:fs');
const { appRelease } = require('../presentation/appRelease');
const express = require('express');
const { pool } = require('../db/pool');
const { service: bookingIncidents, attemptContext } = require('../services/bookingSubmissionIncidents');
const { reportConfirmationFailure } = require('../services/bookingIncidentReporting');

const { getPublicServiceCatalogue } = require('../services/publicServiceCatalogue');
const { normalizePublicServiceId } = require('../services/publicPresentation');
const { resolveWhatsAppNumber } = require('../services/publicWhatsApp');
const { createClientBrowserSessionService, SESSION_TTL_MS, CHALLENGE_TTL_MS } = require('../services/clientBrowserSession');
const { createClientPasskeyEnrollmentService } = require('../services/clientPasskeyEnrollment');
const { createClientPasskeyAuthenticationService } = require('../services/clientPasskeyAuthentication');
const { createClientCrmDetailAuthService } = require('../services/clientCrmDetailAuth');
const { randomOpaqueToken, isValidOpaqueToken } = require('../services/clientBrowserSession');
const { parseCookieValue } = require('../middleware/staffBrowserSession');
const { createMyShilohExperienceOrchestrator } = require('../services/myShilohExperienceOrchestrator');
const { createMyShilohAssistantService, MyShilohAssistantError } = require('../services/myShilohAssistant');
const { createMyShilohClientActionService } = require('../services/myShilohClientActions');
const { createMyShilohConsultationFormActionService } = require('../services/myShilohConsultationFormActions');
const clientHistory = require('../services/myShilohClientContext');
const { previousTreatmentChoice } = require('../services/myShilohPreviousTreatment');
const clientConsultationForms = require('../services/clientConsultationForms');
const { submissionProof } = require('./clientConsultationForms');
const {
  renderClientConsultationFormPage,
  renderCompletedPage,
  renderUnavailablePage,
} = require('../presentation/clientConsultationFormUx');
const { renderMyShilohPage } = require('../presentation/myShilohPwa');
const { renderMyShilohBookingPage } = require('../presentation/myShilohBooking');
const { renderMyShilohCouplesBookingPage } = require('../presentation/myShilohCouplesBooking');
const { createWorkspacePackages } = require('../services/workspacePackages');
const { renderClientPackages } = require('../presentation/workspacePackagesUx');
const { renderPlanningRequestPage } = require('../presentation/myShilohPlanningRequest');
const { createGiftVoucherService, GiftVoucherError } = require('../services/giftVouchers');
const { renderClientVoucherPage, renderPublicVoucherPage } = require('../presentation/giftVoucherUx');
const { renderMyShilohVoucherRecovery } = require('../presentation/myShilohVoucherRecovery');
const { createShilohRewardsService, ShilohRewardsError } = require('../services/shilohRewards');
const { renderClientRewardsPage, clientRewardsScript } = require('../presentation/shilohRewardsUx');
const { createMyShilohProfileService, MyShilohProfileError } = require('../services/myShilohProfile');
const {
  createMyShilohBookingHistoryVisibilityService,
  MyShilohBookingHistoryVisibilityError,
  normalizeVisibilityPayload,
} = require('../services/myShilohBookingHistoryVisibility');
const { createMyShilohWelcomeVoucherService, MyShilohWelcomeVoucherError } = require('../services/myShilohWelcomeVoucher');
const { createProblemReportService, ProblemReportError, REPORT_ACKNOWLEDGEMENT } = require('../services/problemReports');
const { defaultPushService } = require('../services/myShilohPush');
const { queueWorkspaceAlert } = require('../services/workspacePush');
const { createMyShilohBookingService, MyShilohBookingError } = require('../services/myShilohBooking');
const { createMyShilohMultipleBookingService } = require('../services/myShilohMultipleBooking');
const { createClientPlanningRequestService, ClientPlanningRequestError } = require('../services/clientPlanningRequests');
const bookingProposals = require('../services/clientBookingApproval');
const { BookingDepositPolicyError } = require('../services/bookingDepositPolicy');
const { POLICY_TEXT } = require('../services/bookingPolicy');
const { createBookingPaymentService, BookingPaymentError } = require('../services/bookingPayments');
const { renderClientPaymentChoice } = require('../presentation/myShilohPaymentChoice');
const {
  sameOriginGuard,
  requestFingerprintHash,
  serializeClientSessionCookie,
  serializeExpiredClientSessionCookie,
  serializeExpiredClientAuthCookie,
  serializeExpiredClientSmsAuthCookie,
  serializeClientPasskeyAuthCookie,
  serializeExpiredClientPasskeyAuthCookie,
  clientPasskeyAuthTokenFromRequest,
  requireClientSession,
  optionalClientSession,
  clientCsrfGuard,
} = require('../middleware/clientBrowserSession');

const ROOT = path.join(__dirname, '..', '..', 'public', 'my-shiloh');

function setMyShilohPageHeaders(res, { allowInlineStyles = false } = {}) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; style-src 'self'${allowInlineStyles ? " 'unsafe-inline'" : ''}; script-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  );
}

function setNoStoreJson(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
}

function browserUsesPasskeyOrigin(req, expectedOrigin) {
  try { return new URL(req.get?.('origin') || req.headers?.origin).origin === expectedOrigin; }
  catch (_) { return false; }
}

function createMyShilohRouter({
  env = process.env,
  sessionService = createClientBrowserSessionService({ db: pool }),
  passkeyEnrollmentService = createClientPasskeyEnrollmentService({ db: pool, env }),
  passkeyAuthenticationService = createClientPasskeyAuthenticationService({ db: pool, env, sessionService }),
  crmAuthService = createClientCrmDetailAuthService({ db: pool, env, sessionService }),
  whatsappResolver = resolveWhatsAppNumber,
  catalogueProvider = getPublicServiceCatalogue,
  experienceService = createMyShilohExperienceOrchestrator(),
  historyService = clientHistory,
  assistantService = createMyShilohAssistantService(),
  actionService = createMyShilohClientActionService(),
  formActionService = createMyShilohConsultationFormActionService(),
  formService = clientConsultationForms,
  voucherService = createGiftVoucherService({ db: pool }),
  rewardsService = createShilohRewardsService({ db: pool }),
  profileService = createMyShilohProfileService({ db: pool }),
  cancellationPreference = (session, options) => require('../services/requestCancellationPreference').preference(pool,session,options),
  bookingHistoryVisibilityService = createMyShilohBookingHistoryVisibilityService({ db: pool }),
  welcomeVoucherService = createMyShilohWelcomeVoucherService({ db: pool }),
  problemReportService = createProblemReportService({ db: pool }),
  pushService = defaultPushService,
  packageService = createWorkspacePackages({ db: pool }),
  bookingService = createMyShilohBookingService({ db: pool, catalogueProvider }),
  multipleBookingService = createMyShilohMultipleBookingService({ db:pool, booking:bookingService }),
  couplesBookingService = createMyShilohMultipleBookingService({ db:pool, couples:true }),
  namedCouplesService = async id => (await pool.query("SELECT id FROM services WHERE id=$1 AND status='active' AND external_source='shiloh_special' AND external_id='couples-massage-v1'",[id])).rowCount===1,
  incidentService = bookingIncidents,
  proposalService = bookingProposals,
  planningService = createClientPlanningRequestService({ db: pool }),
  paymentService = createBookingPaymentService({ db:pool }),
  clientCodeAvailable = () => false,
} = {}) {
  const router = express.Router();
  const detailsRetired=()=>clientDetailsRetired(env);
  const codeAvailable=()=>{try{return clientCodeAvailable()===true;}catch(_){return false;}};
  const signinAlternative=()=>detailsRetired()?'Use a saved passkey or WhatsApp sign-in. If you still need help, contact Reception.':'Sign in with your Shiloh details.';
  async function confirmationError(error, context, req, res, next) {
    const known = error instanceof MyShilohBookingError || error instanceof BookingDepositPolicyError || error instanceof MorningOfferError;
    const incident = context && (!known || error.httpStatus >= 500)
      ? await reportConfirmationFailure({ service:incidentService,context,error,req }) : {};
    if (known) return res.status(error.httpStatus).json({ error:error.message,code:error.code,
      resolution:error.resolution,requestId:req.id,...incident });
    if (context) return res.status(500).json({ error:'Internal server error',requestId:req.id,...incident });
    return next(error);
  }
  function confirmationContext(req, kind, payload) {
    return attemptContext({ clientId:req.myShilohClientSession.crmV2ClientId,kind,
      attemptKey:req.get('x-shiloh-booking-attempt') || payload.requestId,payload });
  }
  const sameOrigin = sameOriginGuard({ env });
  const requireSession = requireClientSession({ service: sessionService, env });
  const optionalSession = optionalClientSession({ service: sessionService, env });
  const requireCsrf = clientCsrfGuard({ service: sessionService });

  router.get('/my-shiloh/payment', requireSession, async(req,res,next)=>{
    try {
      const identity=req.myShilohClientSession;
      const appointmentId=req.query.appointment;
      const model=await paymentService.getClientPaymentChoices({appointmentId,sessionId:identity.sessionId,crmV2ClientId:identity.crmV2ClientId});
      const rotated=await sessionService.rotateCsrfToken(identity.sessionId);
      if(!rotated.ok)return res.status(401).type('text/plain').send('Sign in again.');
      setMyShilohPageHeaders(res);return res.type('html').send(renderClientPaymentChoice({model,csrfToken:rotated.csrfToken,appointmentId:Number(req.query.appointment)}));
    }catch(error){if(error instanceof BookingPaymentError)return res.status(error.httpStatus).type('text/plain').send(error.message);return next(error);}
  });
  router.post('/my-shiloh/api/payments/collect',sameOrigin,requireSession,requireCsrf,async(req,res,next)=>{
    setNoStoreJson(res);
    try {
      const {appointmentId,choice,review,operationId,confirmed}=req.body||{};
      const identity=req.myShilohClientSession;
      return res.json(await paymentService.collectClientPayment({appointmentId,choice,review,operationId,confirmed,sessionId:identity.sessionId,crmV2ClientId:identity.crmV2ClientId}));
    }catch(error){if(error instanceof BookingPaymentError)return res.status(error.httpStatus).json({error:error.message,code:error.code});return next(error);}
  });

  function sendAuthenticatedClient(res, result, extraCookies = []) {
    const sessionSeconds = Math.max(
      1,
      Math.floor((new Date(result.expiresAt).getTime() - Date.now()) / 1000),
    );
    res.setHeader('Set-Cookie', [
      serializeClientSessionCookie(result.sessionToken, {
        env,
        maxAgeSeconds: Math.min(sessionSeconds, Math.floor(SESSION_TTL_MS / 1000)),
      }),
      serializeExpiredClientAuthCookie({ env }),
      serializeExpiredClientSmsAuthCookie({ env }),
      serializeExpiredClientPasskeyAuthCookie({ env }),
      ...extraCookies,
    ]);
    return res.status(200).json({
      authenticated: true,
      client: { firstName: result.client.firstName },
    });
  }

  router.get('/my-shiloh/assets/confirmation.js', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    return res.type('application/javascript').send(confirmationClientScript({ externalStyles: true }));
  });
  router.get('/my-shiloh/assets/confirmation.css', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    return res.type('text/css').send(confirmationStyles());
  });

  router.use('/my-shiloh/assets', express.static(path.join(ROOT, 'assets'), {
    maxAge: '1h',
    immutable: false,
    fallthrough: false,
    setHeaders(res, filePath) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (['app.css', 'app.js', 'booking.js', 'couples-booking.js', 'planning-request.js'].includes(path.basename(filePath))) {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      }
    },
  }));

  router.use('/gift-vouchers/assets', express.static(path.join(__dirname, '..', '..', 'public', 'gift-vouchers'), {
    maxAge: '30d', immutable: true, fallthrough: false,
    setHeaders(res) { res.setHeader('X-Content-Type-Options', 'nosniff'); },
  }));

  router.get('/gift-vouchers/:requestKey', async (req, res, next) => {
    try {
      const voucher = await voucherService.getPublicVoucher({ requestKey: req.params.requestKey });
      if (!voucher) return res.status(404).type('text/plain').send('Voucher not found.');
      setMyShilohPageHeaders(res, { allowInlineStyles: true });
      return res.status(200).type('html').send(renderPublicVoucherPage({ voucher }));
    } catch (error) { return next(error); }
  });

  router.get('/my-shiloh/gift-vouchers/client.js', requireSession, (_req, res) => res.status(200).type('application/javascript').sendFile(path.join(ROOT, 'assets', 'gift-vouchers.js')));
  router.get('/my-shiloh/gift-vouchers', requireSession, async (req, res, next) => {
    try {
      const [model, rotated] = await Promise.all([
        voucherService.getClientModel({ crmV2ClientId: req.myShilohClientSession.crmV2ClientId }),
        sessionService.rotateCsrfToken(req.myShilohClientSession.sessionId),
      ]);
      if (!rotated.ok) return res.status(401).type('text/plain').send('Unauthorized');
      setMyShilohPageHeaders(res, { allowInlineStyles: true });
      return res.status(200).type('html').send(renderClientVoucherPage({ model, csrfToken: rotated.csrfToken }));
    } catch (error) {
      const expected = error instanceof GiftVoucherError && (
        (error.code === 'VOUCHER_CLIENT_REQUIRED' && [401, 404].includes(error.httpStatus)) ||
        (error.code === 'VOUCHER_INVALID_MOBILE' && error.httpStatus === 409));
      if (!expected) return next(error);
      setMyShilohPageHeaders(res, { allowInlineStyles: true });
      return res.status(error.httpStatus).type('html').send(renderMyShilohVoucherRecovery({
        invalidMobile: error.code === 'VOUCHER_INVALID_MOBILE', verificationAvailable: codeAvailable(),
      }));
    }
  });

  router.post('/my-shiloh/api/gift-vouchers', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const allowed = new Set(['recipientName','recipientMobile','fromName','personalMessage','language','deliveryRecipient','amount']);
      if (Object.keys(req.body || {}).some((key) => !allowed.has(key))) return res.status(422).json({ error:'Please reload My Shiloh and try again', requestId:req.id });
      const result = await voucherService.createOrder({ crmV2ClientId:req.myShilohClientSession.crmV2ClientId, ...req.body });
      return res.status(201).json(result);
    } catch (error) {
      if (error instanceof GiftVoucherError) return res.status(error.httpStatus).json({ error:error.message, code:error.code, requestId:req.id });
      return next(error);
    }
  });

  router.get('/my-shiloh/rewards/client.js', requireSession, (_req, res) => res.status(200).type('application/javascript').send(clientRewardsScript()));
  router.get('/my-shiloh/rewards', requireSession, async (req, res, next) => {
    try {
      const [model, rotated] = await Promise.all([
        rewardsService.getClientModel({ crmV2ClientId:req.myShilohClientSession.crmV2ClientId }),
        sessionService.rotateCsrfToken(req.myShilohClientSession.sessionId),
      ]);
      if (!rotated.ok) return res.status(401).type('text/plain').send('Unauthorized');
      setMyShilohPageHeaders(res, { allowInlineStyles:true });
      return res.status(200).type('html').send(renderClientRewardsPage({ model, csrfToken:rotated.csrfToken }));
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/api/rewards/redeem', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const allowed=new Set(['appointmentId','amount','operationId']);
      if(Object.keys(req.body||{}).some(key=>!allowed.has(key)))return res.status(422).json({error:'Please reload My Shiloh and try again',requestId:req.id});
      return res.status(200).json(await rewardsService.applyCredit({crmV2ClientId:req.myShilohClientSession.crmV2ClientId,clientSessionId:req.myShilohClientSession.sessionId,...req.body}));
    } catch(error){if(error instanceof ShilohRewardsError)return res.status(error.httpStatus).json({error:error.message,code:error.code,requestId:req.id});return next(error);}
  });

  router.get('/my-shiloh/api/push/config', requireSession, (_req, res) => {
    setNoStoreJson(res);
    return res.status(200).json(pushService.config());
  });

  router.post('/my-shiloh/api/push/subscribe', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const subscription = req.body?.subscription || {};
      const keys = subscription.keys || {};
      const result = await pushService.subscribe({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        endpoint: subscription.endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent: req.get('user-agent'),
      });
      return res.status(200).json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.post('/my-shiloh/api/push/unsubscribe', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await pushService.unsubscribe({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        endpoint: req.body?.endpoint,
      });
      return res.status(200).json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.post('/my-shiloh/api/push/pending', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await pushService.pending({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        endpoint: req.body?.endpoint,
      });
      return res.status(200).json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.get('/my-shiloh/api/notifications', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      return res.status(200).json(await pushService.listForClient({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      }));
    } catch (error) {
      return next(error);
    }
  });

  router.get('/my-shiloh/manifest.webmanifest', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.type('application/manifest+json').sendFile(path.join(ROOT, 'manifest.webmanifest'));
  });

  router.get('/my-shiloh/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/my-shiloh/');
    return res.type('application/javascript').send(`self.SHILOH_APP_RELEASE=${JSON.stringify(appRelease())};\n` + fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'));
  });

  router.get('/my-shiloh/offline.html', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).type('html').sendFile(path.join(ROOT, 'offline.html'));
  });

  router.get('/my-shiloh/packages', optionalSession, (req,res,next) => req.myShilohClientSession ? next() : res.redirect(303,'/my-shiloh/#wallet'), requireSession, async(req,res,next)=>{
    try { setMyShilohPageHeaders(res,{allowInlineStyles:true}); return res.type('html').send(renderClientPackages(await packageService.forClient(req.myShilohClientSession.crmV2ClientId))); }
    catch(e){return next(e);}
  });

  router.get('/my-shiloh/book', optionalSession, (req, res, next) => {
    if (!req.myShilohClientSession) {
      const serviceId = /^[1-9]\d*$/.test(String(req.query?.service || '')) ? String(req.query.service) : '';
      return res.redirect(303, `/my-shiloh/${serviceId ? `?service=${encodeURIComponent(serviceId)}${String(req.query?.for || '') === 'two' ? '&for=two' : ''}` : String(req.query?.for || '') === 'two' ? '?for=two' : ''}#book-online`);
    }
    return next();
  }, requireSession, async (req, res, next) => {
    try {
      const selectedCouplesId=normalizePublicServiceId(req.query?.service);
      if(selectedCouplesId && String(req.query?.for||'')!=='two' && !req.query?.packageService && !req.query?.welcomeVoucher) {
        const named=await namedCouplesService(selectedCouplesId);
        if(named) return res.redirect(303,`/my-shiloh/book?for=two&service=${encodeURIComponent(selectedCouplesId)}`);
      }
      const profile=await profileService.loadProfile({crmV2ClientId:req.myShilohClientSession.crmV2ClientId});
      if (profile?.requiresDobBeforeBooking) return res.redirect(303,'/my-shiloh/#profile');
      const packageServiceId = normalizePublicServiceId(req.query?.packageService);
      const welcomeVoucherMode = !packageServiceId && String(req.query?.welcomeVoucher || '') === '1';
      let voucher = null;
      let eligibleServiceIds = null;
      if (welcomeVoucherMode) {
        const [welcomeVoucher, eligible] = await Promise.all([
          welcomeVoucherService.getClientModel({
            crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
          }),
          welcomeVoucherService.listEligibleServiceIds(),
        ]);
        voucher = welcomeVoucher?.voucher || null;
        eligibleServiceIds = eligible;
        if (voucher?.state !== 'available') return res.redirect(303, '/my-shiloh/#welcome-voucher');
      }
      const couplesMode = String(req.query?.for || '') === 'two' && !welcomeVoucherMode && !packageServiceId;
      const [catalogue, rotated, depositPolicy] = await Promise.all([
        couplesMode ? couplesBookingService.catalogue() : packageServiceId ? bookingService.packageCatalogue({ crmV2ClientId:req.myShilohClientSession.crmV2ClientId,serviceId:packageServiceId }) : bookingService.catalogue({
          welcomeVoucherOnly: welcomeVoucherMode,
          minimumBookingValue: voucher?.minimumBookingValue || 450,
          eligibleServiceIds,
        }),
        sessionService.rotateCsrfToken(req.myShilohClientSession.sessionId),
        bookingService.policy(),
      ]);
      if (!rotated.ok) return res.status(401).type('text/plain').send('Unauthorized');
      setMyShilohPageHeaders(res, { allowInlineStyles: true });
      return res.status(200).type('html').send((couplesMode ? renderMyShilohCouplesBookingPage : renderMyShilohBookingPage)({
        catalogue,
        clientFirstName: req.myShilohClientSession.client.firstName,
        csrfToken: rotated.csrfToken,
        bookingPolicyText: POLICY_TEXT,
        depositPolicy,
        welcomeVoucherMode,
        prepaidPackageMode: Boolean(packageServiceId),
        pricingReviewAvailable:typeof bookingService.review === 'function',
        minimumBookingValue: voucher?.minimumBookingValue || 450,
        selectedServiceId: packageServiceId || normalizePublicServiceId(req.query?.service),
      }));
    } catch (error) {
      if (error instanceof MyShilohWelcomeVoucherError) return res.redirect(303, '/my-shiloh/#welcome-voucher');
      return next(error);
    }
  });

  router.get('/my-shiloh/request', optionalSession, (req, res, next) => {
    const serviceId = normalizePublicServiceId(req.query?.service);
    if (!req.myShilohClientSession) return res.redirect(303, `/my-shiloh/${serviceId ? `?service=${encodeURIComponent(serviceId)}` : ''}#plan-visit`);
    return next();
  }, requireSession, async (req, res, next) => {
    try {
      const serviceId = normalizePublicServiceId(req.query?.service);
      if (serviceId) {
        const named = await namedCouplesService(serviceId);
        if (named) return res.redirect(303, `/my-shiloh/book?for=two&service=${encodeURIComponent(serviceId)}`);
      }
      const [rotated, practitioners, requests, catalogue] = await Promise.all([
        sessionService.rotateCsrfToken(req.myShilohClientSession.sessionId),
        planningService.practitioners(),
        planningService.forClient(req.myShilohClientSession.crmV2ClientId),
        serviceId ? catalogueProvider() : Promise.resolve(null),
      ]);
      if (!rotated.ok) return res.status(401).type('text/plain').send('Unauthorized');
      setMyShilohPageHeaders(res, { allowInlineStyles:true });
      return res.status(200).type('html').send(renderPlanningRequestPage({
        clientFirstName:req.myShilohClientSession.client.firstName,
        csrfToken:rotated.csrfToken,
        practitioners,
        requests,
        serviceDetail: Array.isArray(catalogue) ? String(catalogue.find(item => String(item.id) === serviceId)?.name || '') : '',
        humanWhatsAppNumber:env.SHILOH_HUMAN_WHATSAPP_NUMBER,
      }));
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/api/planning-requests', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const allowed = new Set(['submissionKey','kind','serviceDetail','preferredDate','preferredDaypart',
        'practitionerId','guestCount','specialOccasion','occasionNote','clientNote']);
      if (Object.keys(payload).some(key => !allowed.has(key))) return res.status(422).json({ error:'Please reload My Shiloh and try again.', requestId:req.id });
      const result = await planningService.submit({ ...payload, crmV2ClientId:req.myShilohClientSession.crmV2ClientId });
      if (result.created) void queueWorkspaceAlert(`planning:${result.id}`);
      return res.status(result.created ? 201 : 200).json(result);
    } catch (error) {
      if (error instanceof ClientPlanningRequestError) return res.status(error.httpStatus).json({ error:error.message, code:error.code, requestId:req.id });
      return next(error);
    }
  });

  // Cached clients must not create new handoffs or pause the assistant.
  router.post('/my-shiloh/api/human-handoff', sameOrigin, requireSession, requireCsrf, (_req, res) => {
    setNoStoreJson(res);
    return res.status(410).json({ error:'Message Reception directly using the clinic WhatsApp link.', code:'HUMAN_HANDOFF_RETIRED' });
  });

  router.get('/my-shiloh/api/booking/practitioners', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      return res.status(200).json(await bookingService.practitioners({ serviceId:req.query?.serviceId,
        crmV2ClientId:req.myShilohClientSession.crmV2ClientId }));
    } catch (error) {
      if (error instanceof MyShilohBookingError) return res.status(error.httpStatus).json({ error:error.message, code:error.code, resolution:error.resolution, requestId:req.id });
      return next(error);
    }
  });

  router.get('/my-shiloh/api/booking/availability', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      return res.status(200).json(await bookingService.slots({
        serviceId:req.query?.serviceId,
        staffId:req.query?.staffId,
        date:req.query?.date,
        crmV2ClientId:req.myShilohClientSession.crmV2ClientId,
      }));
    } catch (error) {
      if (error instanceof MyShilohBookingError) return res.status(error.httpStatus).json({ error:error.message, code:error.code, resolution:error.resolution, requestId:req.id });
      return next(error);
    }
  });

  router.get('/my-shiloh/api/booking/unfinished-draft', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      return res.json(await bookingService.unfinishedDraft({ crmV2ClientId: req.myShilohClientSession.crmV2ClientId }));
    } catch (error) {
      if (error instanceof MyShilohBookingError) return res.status(error.httpStatus).json({ error: error.message, code: error.code, requestId: req.id });
      return next(error);
    }
  });
  router.post('/my-shiloh/api/booking/unfinished-draft/discard', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => key !== 'revision')) {
        return res.status(422).json({ error: 'Review the unfinished draft before discarding it.', code: 'BOOKING_DRAFT_INVALID' });
      }
      return res.json(await bookingService.discardDraft({ crmV2ClientId: req.myShilohClientSession.crmV2ClientId, sessionId: req.myShilohClientSession.sessionId, revision: payload.revision }));
    } catch (error) {
      if (error instanceof MyShilohBookingError) return res.status(error.httpStatus).json({ error: error.message, code: error.code, requestId: req.id });
      return next(error);
    }
  });

  router.post('/my-shiloh/api/booking/review',sameOrigin,requireSession,requireCsrf,async(req,res,next)=>{
    try {
      setNoStoreJson(res);
      const payload=req.body;
      const allowed=new Set(['serviceId','staffId','startsAt','useMorningOffer']);
      if(!payload || Array.isArray(payload) || Object.keys(payload).some(key=>!allowed.has(key)) || (payload.useMorningOffer!==undefined && typeof payload.useMorningOffer!=='boolean'))return res.status(422).json({error:'Review your booking price again.'});
      return res.json(await bookingService.review({...payload,crmV2ClientId:req.myShilohClientSession.crmV2ClientId}));
    }catch(error){if(error instanceof MyShilohBookingError || error?.code==='BOOKING_OFFER_QUOTE_CHANGED')return res.status(error.httpStatus || 409).json({error:error.message,code:error.code});return next(error);}
  });

  router.post('/my-shiloh/api/booking/confirm', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    let context;
    try {
      setNoStoreJson(res);
      const payload = req.body && typeof req.body === 'object' ? req.body : {};
      const allowed = new Set(['serviceId','staffId','startsAt','policyAccepted','specialOccasion','occasionNote','quoteHash','useMorningOffer']);
      if (Object.keys(payload).some((key) => !allowed.has(key))) {
        return res.status(422).json({ error:'Please reload My Shiloh and try again', requestId:req.id });
      }
      context = confirmationContext(req,'ordinary',payload);
      const result = await bookingService.createRequest({
        crmV2ClientId:req.myShilohClientSession.crmV2ClientId,
        serviceId:payload.serviceId,
        quoteHash:payload.quoteHash,useMorningOffer:payload.useMorningOffer,
        staffId:payload.staffId,
        startsAt:payload.startsAt,
        policyAccepted:payload.policyAccepted === true,
        specialOccasion:payload.specialOccasion,
        occasionNote:payload.occasionNote,
      });
      await incidentService.success(context,result).catch(() => false);
      return res.status(201).json(result);
    } catch (error) {
      return confirmationError(error,context,req,res,next);
    }
  });

  for (const action of ['review', 'confirm']) {
    router.post(`/my-shiloh/api/booking/multiple/${action}`, sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
      let context;
      try {
        setNoStoreJson(res);
        const payload = req.body && typeof req.body === 'object' ? req.body : {};
        const allowed = new Set(action === 'review' ? ['treatments','useMorningOffer']
          : ['treatments','quoteHash','requestId','policyAccepted','specialOccasion','occasionNote','useMorningOffer']);
        if (Object.keys(payload).some(key => !allowed.has(key))) {
          return res.status(422).json({ error:'Please review your appointments again.', requestId:req.id });
        }
        const input = { ...payload, crmV2ClientId:req.myShilohClientSession.crmV2ClientId };
        if (action === 'confirm') context = confirmationContext(req,'multiple',payload);
        const result = await multipleBookingService[action === 'review' ? 'review' : 'createRequest'](input);
        if (context) await incidentService.success(context,result).catch(() => false);
        return res.status(action === 'review' ? 200 : 201).json(result);
      } catch (error) {
        return confirmationError(error,context,req,res,next);
      }
    });
  }

  router.get('/my-shiloh/api/booking/couples/practitioners', requireSession, async (req,res,next) => {
    try { setNoStoreJson(res); return res.json(await couplesBookingService.practitioners({ serviceId:req.query.serviceId })); }
    catch (error) { if (error instanceof MyShilohBookingError) return res.status(error.httpStatus).json({ error:error.message,code:error.code }); return next(error); }
  });

  for (const action of ['availability','review','confirm']) {
    router.post(`/my-shiloh/api/booking/couples/${action}`, sameOrigin, requireSession, requireCsrf, async (req,res,next) => {
      let context;
      try {
        setNoStoreJson(res);
        const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const allowed = new Set(action === 'availability' ? ['serviceIds','staffIds','date','timing'] : action === 'review' ? ['guest','guests','treatments','timing','useMorningOffer']
          : ['guest','guests','treatments','timing','quoteHash','requestId','policyAccepted','specialOccasion','occasionNote','useMorningOffer']);
        if (Object.keys(payload).some(key => !allowed.has(key))) return res.status(422).json({ error:'Please review your family or friends booking again.' });
        const input = { ...payload,crmV2ClientId:req.myShilohClientSession.crmV2ClientId };
        if (action === 'confirm') context = confirmationContext(req,'couples',payload);
        const result = await couplesBookingService[action === 'confirm' ? 'createRequest' : action](input);
        if (context) await incidentService.success(context,result).catch(() => false);
        return res.status(action === 'confirm' ? 201 : 200).json(result);
      } catch (error) {
        return confirmationError(error,context,req,res,next);
      }
    });
  }

  // Client passkeys use the existing verified client session authority.
  router.post('/my-shiloh/auth/passkeys/registration/options', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const passkeyOrigin = passkeyEnrollmentService.policy().origin;
      if (passkeyOrigin && !browserUsesPasskeyOrigin(req, passkeyOrigin)) {
        return res.status(409).json({ error: 'Open My Shiloh at app.shilohmtc.co.za to save a passkey.', requestId: req.id });
      }
      const result = await passkeyEnrollmentService.begin({
        session: req.myShilohClientSession,
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        const status = result.code === 'CLIENT_PASSKEY_DISABLED' ? 404 :
          result.code === 'CLIENT_PASSKEY_UNAVAILABLE' ? 503 :
            result.code === 'CLIENT_RECENT_AUTH_REQUIRED' ? 428 : 403;
        return res.status(status).json({ error: status === 428 ? 'Your sign-in has expired. Please sign in again.' : 'Passkey setup is unavailable. Please try later.', requestId: req.id });
      }
      return res.status(200).json({ options: result.options, expiresAt: result.expiresAt });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/passkeys/registration/finish', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await passkeyEnrollmentService.finish({
        session: req.myShilohClientSession,
        response: req.body?.response,
        userAgent: req.headers['user-agent'],
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        const status = result.code === 'CLIENT_PASSKEY_DISABLED' ? 404 :
          result.code === 'CLIENT_PASSKEY_UNAVAILABLE' ? 503 :
            result.code === 'CLIENT_RECENT_AUTH_REQUIRED' ? 428 : 401;
        return res.status(status).json({ error: status === 428 ? 'Your sign-in has expired. Please sign in again.' : 'Passkey setup could not be completed. Please try again.', requestId: req.id });
      }
      return res.status(200).json({ registered: true });
    } catch (error) { return next(error); }
  });

  router.get('/my-shiloh/auth/passkeys/devices', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await passkeyEnrollmentService.list({ session: req.myShilohClientSession });
      if (!result.ok) return res.status(503).json({ error: 'Saved passkeys are unavailable.', requestId: req.id });
      return res.status(200).json({ devices: result.devices });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/passkeys/devices/rename', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await passkeyEnrollmentService.rename({
        session: req.myShilohClientSession,
        credentialId: req.body?.credentialId,
        label: req.body?.label,
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        const status = result.code === 'CLIENT_PASSKEY_LABEL_INVALID' ? 400 :
          result.code === 'CLIENT_RECENT_AUTH_REQUIRED' ? 428 :
            result.code === 'CLIENT_PASSKEY_INVALID' ? 404 : 503;
        return res.status(status).json({error: status === 400 ? 'Use a passkey name with 1 to 48 characters.' :
          status === 428 ? 'Your sign-in has expired. Please sign in again.' : 'Could not rename this passkey.', requestId: req.id});
      }
      return res.status(200).json({ renamed: true, label: result.label });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/passkeys/devices/revoke', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await passkeyEnrollmentService.revoke({
        session: req.myShilohClientSession,
        credentialId: req.body?.credentialId,
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        const status = result.code === 'CLIENT_RECENT_AUTH_REQUIRED' ? 428 :
          result.code === 'CLIENT_PASSKEY_INVALID' ? 404 : 503;
        return res.status(status).json({
          error: status === 428 ? 'Your sign-in has expired. Please sign in again.' : 'Could not remove this passkey.',
          requestId: req.id,
        });
      }
      return res.status(200).json({ revoked: true });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/passkeys/sign-in/options', sameOrigin, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const passkeyOrigin = passkeyEnrollmentService.policy().origin;
      if (passkeyOrigin && !browserUsesPasskeyOrigin(req, passkeyOrigin)) {
        return res.status(409).json({ error: 'Open My Shiloh at app.shilohmtc.co.za to use your passkey.', requestId: req.id });
      }
      const result = await passkeyAuthenticationService.begin({
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        const status = result.code === 'CLIENT_PASSKEY_DISABLED' ? 404 :
          result.code === 'CLIENT_PASSKEY_RATE_LIMITED' ? 429 : 503;
        return res.status(status).json({ error: detailsRetired()?'Passkey sign-in is unavailable. '+signinAlternative():crmAuthService.enabled()?'Passkey sign-in is unavailable. You can sign in with your Shiloh details.':'Passkey sign-in is unavailable. Please sign in with your Shiloh details.', requestId: req.id });
      }
      res.setHeader('Set-Cookie', serializeClientPasskeyAuthCookie(result.browserToken, {
        env, maxAgeSeconds: Math.max(1, Math.floor(CHALLENGE_TTL_MS / 1000)),
      }));
      return res.status(200).json({ options: result.options, expiresAt: result.expiresAt });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/passkeys/sign-in/finish', sameOrigin, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await passkeyAuthenticationService.finish({
        browserToken: clientPasskeyAuthTokenFromRequest(req, env),
        response: req.body?.response,
        requestFingerprintHash: requestFingerprintHash(req),
      });
      if (!result.ok) {
        return res.status(result.code === 'CLIENT_PASSKEY_DISABLED' ? 404 : 401).json({
          error: detailsRetired()?'We could not verify this passkey. '+signinAlternative():'We could not verify this passkey. Try again or sign in with your Shiloh details.', requestId: req.id,
        });
      }
      try { await voucherService.syncRecipientLinks({ crmV2ClientId: result.client.id }); } catch (_) {}
      return sendAuthenticatedClient(res, result);
    } catch (error) { return next(error); }
  });

  router.use('/my-shiloh/auth/crm',(_req,res,next)=>{
    if(!detailsRetired())return next();setNoStoreJson(res);
    return res.status(410).json({error:'Details sign-in has been retired. '+signinAlternative()});
  });

  for (const mode of ['sign-in', 'register', 'continue', 'reauthenticate']) {
    router.post(`/my-shiloh/auth/crm/${mode}`, sameOrigin, ...(mode === 'reauthenticate' ? [requireSession, requireCsrf] : []), async (req, res, next) => {
      try {
        setNoStoreJson(res);
        const started = Date.now();
        const cookieName = env.NODE_ENV === 'production' ? '__Host-shiloh_client_crm_device' : 'shiloh_client_crm_device';
        const previous = parseCookieValue(req.headers?.cookie, cookieName);
        const deviceToken = isValidOpaqueToken(previous) ? previous : randomOpaqueToken();
        const deviceCookie = `${cookieName}=${deviceToken}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict${env.NODE_ENV === 'production' ? '; Secure' : ''}`;
        const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const allowed = new Set(['firstName','surname','dateOfBirth','mobile',
          ...(['register', 'continue'].includes(mode) ? ['gender'] : []),
          ...(mode === 'continue' ? ['completeProfile', 'profileIntent'] : [])]);
        let result;
        try {
          result = await crmAuthService.attempt({
            input: Object.keys(payload).some(key => !allowed.has(key)) ||
              (mode === 'continue' && ((payload.completeProfile !== undefined && typeof payload.completeProfile !== 'boolean') ||
                (payload.profileIntent !== undefined && !['existing', 'new'].includes(payload.profileIntent)) ||
                (payload.completeProfile === true && !['existing', 'new'].includes(payload.profileIntent)))) ? {} : payload,
            discover: mode === 'continue', completeProfile: mode === 'continue' && payload.completeProfile === true,
            profileIntent: mode === 'continue' ? payload.profileIntent : null,
            reauthenticateSession: mode === 'reauthenticate' ? req.myShilohClientSession : null,
            register: mode === 'register', address: req.ip || req.socket?.remoteAddress,
            deviceToken, requestFingerprintHash: requestFingerprintHash(req),
          });
        } catch (_) {
          // Never expose driver/service diagnostics, including pool acquisition failures.
          result = { ok: false, code: 'CRM_AUTH_UNAVAILABLE' };
        }
        // Equal minimum response time for missing records, malformed inputs and conflicting details.
        await new Promise(resolve => setTimeout(resolve, Math.max(0, 300 - (Date.now()-started))));
        if (result.code === 'CRM_AUTH_DETAILS_REQUIRED') {
          res.setHeader('Set-Cookie', deviceCookie);
          return res.json({ next: result.next, requiredFields: result.requiredFields,
            missingFields: result.missingFields });
        }
        if (!result.ok) {
          res.setHeader('Set-Cookie', deviceCookie);
          const status = result.code === 'CRM_AUTH_RATE_LIMITED' ? 429 : result.code === 'CRM_AUTH_UNAVAILABLE' ? 503 : 401;
          return res.status(status).json({ error: status === 429 ? 'Please wait before trying again.' :
            status === 503 ? 'Sign-in is temporarily unavailable. Please try again later.' :
            mode === 'register' ? 'We could not complete your registration. Check your first name, surname, date of birth and mobile number. If you have visited Shiloh before, choose “Already a client? Sign in”. If you still cannot continue, contact Reception for help registering.' :
            mode === 'continue' ? 'We could not confirm these details. Check your name, mobile number and date of birth if entered. If you still cannot continue, contact Reception to check your Shiloh record.' :
            'We could not confirm your details. Use your first name, surname, date of birth and mobile number as recorded by Shiloh. If you still cannot sign in, ask Reception to check or complete your details on record.' });
        }
        if (mode === 'reauthenticate') { res.setHeader('Set-Cookie', deviceCookie); return res.json({ reauthenticated: true }); }
        return sendAuthenticatedClient(res, result, [deviceCookie]);
      } catch (error) { return next(error); }
    });
  }

  // Retired client routes cannot send SMS or consume an old recovery credential.
  router.post(['/my-shiloh/auth/sms/start','/my-shiloh/auth/sms/complete',
    '/my-shiloh/auth/passkeys/recovery/create','/my-shiloh/auth/passkeys/recovery/use'], sameOrigin, (_req,res) => {
    setNoStoreJson(res);
    return res.status(410).json({ error: detailsRetired()?signinAlternative():'Sign in with your Shiloh details instead.' });
  });

  router.get('/my-shiloh/auth/session', requireSession, async (req, res) => {
    try {
      await voucherService.syncRecipientLinks({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
    } catch (_) {
      // Existing sessions stay available; the Gift vouchers page retries linking.
    }
    setNoStoreJson(res);
    return res.status(200).json({
      authenticated: true,
      client: {
        name: req.myShilohClientSession.client.name,
        firstName: req.myShilohClientSession.client.firstName,
      },
    });
  });

  router.post('/my-shiloh/auth/csrf', sameOrigin, requireSession, async (req, res, next) => {
    try {
      const rotated = await sessionService.rotateCsrfToken(req.myShilohClientSession.sessionId);
      setNoStoreJson(res);
      if (!rotated.ok) return res.status(401).json({ error: 'Unauthorized', requestId: req.id });
      return res.status(200).json({ csrfToken: rotated.csrfToken });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/my-shiloh/auth/sessions/revoke-others', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await sessionService.revokeOtherSessions(req.myShilohClientSession);
      if (!result.ok) return res.status(428).json({ error: 'Your sign-in has expired. Please sign in again.' });
      return res.json({ revoked: true });
    } catch (error) { return next(error); }
  });

  router.post('/my-shiloh/auth/logout', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      await sessionService.revokeSession(req.myShilohClientSession.sessionId, 'logout');
      await assistantService.clearConversation({
        sessionId: req.myShilohClientSession.sessionId,
      });
      try {
        await actionService.revokeSessionActions({
          sessionId: req.myShilohClientSession.sessionId,
          crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        });
      } catch (_) {
        // Session revocation remains authoritative even if proposal cleanup is unavailable.
      }
      setNoStoreJson(res);
      res.setHeader('Set-Cookie', [
        serializeExpiredClientSessionCookie({ env }),
        serializeExpiredClientAuthCookie({ env }),
        serializeExpiredClientSmsAuthCookie({ env }),
        serializeExpiredClientPasskeyAuthCookie({ env }),
      ]);
      return res.status(204).send();
    } catch (error) {
      return next(error);
    }
  });

  router.get('/my-shiloh/api/previous-treatment', requireSession, async (req, res, next) => {
    setNoStoreJson(res);
    try {
      const visit = await historyService.loadLastCompletedVisit(req.myShilohClientSession.crmV2ClientId);
      const catalogue = visit?.found ? await catalogueProvider() : [];
      return res.json(previousTreatmentChoice(visit, catalogue));
    } catch (error) { return next(error); }
  });

  router.get('/my-shiloh/api/experience', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const experience = await experienceService.getExperience({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
      if (!experience) {
        return res.status(404).json({ error: 'Client profile unavailable', requestId: req.id });
      }
      return res.status(200).json(experience);
    } catch (error) {
      return next(error);
    }
  });

  router.post('/my-shiloh/api/booking-history/visibility', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    setNoStoreJson(res);
    try {
      const payload = normalizeVisibilityPayload(req.body);
      const result = await bookingHistoryVisibilityService.setVisibility({
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        ...payload,
      });
      return res.status(200).json(result);
    } catch (error) {
      if (error instanceof MyShilohBookingHistoryVisibilityError) {
        return res.status(error.httpStatus).json({ error: error.message, code: error.code });
      }
      return next(error);
    }
  });

  router.post('/my-shiloh/api/booking-proposals/respond', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    setNoStoreJson(res);
    try {
      const { appointmentId, proposalVersion, action } = req.body || {};
      if (!['accept', 'another'].includes(action)) {
        return res.status(400).json({ error: 'Choose a response to the proposed time.' });
      }
      const input = { appointmentId, proposalVersion, crmV2ClientId: req.myShilohClientSession.crmV2ClientId };
      const result = action === 'accept'
        ? await proposalService.acceptProposedAlternative(input)
        : await proposalService.requestAnotherOption(input);
      return res.status(200).json(result);
    } catch (error) {
      if (error instanceof bookingProposals.BookingRequestError) {
        return res.status(error.httpStatus).json({ error: error.message, code: error.code });
      }
      if (error instanceof BookingDepositPolicyError) {
        return res.status(409).json({ error: 'Reception needs to review the price or deposit before this time can be accepted. Your proposal has not been confirmed.', code: error.code });
      }
      return next(error);
    }
  });

  const cancellationAvailable = Boolean(require('../services/requestCancellationTemplate').configuration(env));
  router.post('/my-shiloh/api/profile/cancellation-whatsapp', sameOrigin, requireSession, requireCsrf, async (req,res,next) => {
    try {
      setNoStoreJson(res);
      if (typeof req.body?.enabled !== 'boolean' || !/^[a-f0-9]{64}$/.test(req.body?.revision || '') ||
          Object.keys(req.body).some(key => !['enabled','revision'].includes(key))) {
        return res.status(422).json({error:'Check your choice and try again.'});
      }
      const saved = await cancellationPreference(req.myShilohClientSession,{
        enabled:req.body.enabled,revision:req.body.revision,available:cancellationAvailable,
      });
      if (!saved) return res.status(409).json({error:'Refresh your profile to check your verified number.'});
      return res.json({choice:saved});
    } catch(error) { return next(error); }
  });

  router.get('/my-shiloh/api/profile', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const profile = await profileService.loadProfile({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
      if (!profile) return res.status(404).json({ error: 'Your profile is unavailable', requestId: req.id });
      let choice;
      if (cancellationAvailable || env.SHILOH_REQUEST_CANCEL_WHATSAPP_ENABLED !== undefined) {
        try { choice = await cancellationPreference(req.myShilohClientSession); }
        catch (_) { /* A preference outage must not prevent normal profile access. */ }
      }
      return res.status(200).json({ profile, ...(choice && (cancellationAvailable || choice.enabled)
        ? {cancellationWhatsApp:choice} : {}) });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/my-shiloh/api/welcome-voucher', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      return res.status(200).json(await welcomeVoucherService.getClientModel({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      }));
    } catch (error) {
      if (error instanceof MyShilohWelcomeVoucherError) {
        return res.status(error.httpStatus).json({ error:error.message, code:error.code, resolution:error.resolution, requestId:req.id });
      }
      return next(error);
    }
  });

  router.post('/my-shiloh/api/welcome-voucher/redeem', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const payload = req.body && typeof req.body === 'object' ? req.body : {};
      const allowed = new Set(['appointmentId', 'operationId']);
      if (Object.keys(payload).some((key) => !allowed.has(key))) {
        return res.status(422).json({ error:'Please reload My Shiloh and try again', resolution:['Reload My Shiloh.', 'Choose the booking again.'], requestId:req.id });
      }
      return res.status(200).json(await welcomeVoucherService.applyToBooking({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        sessionId: req.myShilohClientSession.sessionId,
        appointmentId: payload.appointmentId,
        operationId: payload.operationId,
      }));
    } catch (error) {
      if (error instanceof MyShilohWelcomeVoucherError) {
        return res.status(error.httpStatus).json({ error:error.message, code:error.code, resolution:error.resolution, requestId:req.id });
      }
      return next(error);
    }
  });

  router.post('/my-shiloh/api/profile/dob-request/acknowledge',sameOrigin,requireSession,requireCsrf,async(req,res,next)=>{
    try {
      setNoStoreJson(res);
      if (Object.keys(req.body||{}).length) return res.status(422).json({error:'Please try again.'});
      return res.json(await profileService.acknowledgeDobRequest({sessionId:req.myShilohClientSession.sessionId,
        crmV2ClientId:req.myShilohClientSession.crmV2ClientId}));
    } catch(error) {
      if(error instanceof MyShilohProfileError)return res.status(error.httpStatus).json({error:error.message,code:error.code});
      next(error);
    }
  });

  router.post('/my-shiloh/api/profile/update', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const allowed = new Set(['expectedRevision', 'name', 'dateOfBirth', 'gender', 'mobile']);
      if (Object.keys(req.body && typeof req.body === 'object' ? req.body : {}).some((key) => !allowed.has(key))) {
        return res.status(422).json({ error: 'Please reload My Shiloh and try again', requestId: req.id });
      }
      const result = await profileService.updateProfile({
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        expectedRevision: req.body?.expectedRevision,
        mobile: req.body?.mobile,
        name: req.body?.name,
        dateOfBirth: req.body?.dateOfBirth,
        gender: req.body?.gender,
      });
      const welcomeVoucher = await welcomeVoucherService.getClientModel({
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
      return res.status(200).json({ ...result, welcomeVoucher });
    } catch (error) {
      if (error instanceof MyShilohProfileError) {
        return res.status(error.httpStatus).json({ error: error.message, code: error.code, requestId: req.id });
      }
      return next(error);
    }
  });

  router.post('/my-shiloh/api/problem-reports', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const report = await problemReportService.createReport({
        source: 'my_shiloh',
        reporterType: 'client',
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        payload: req.body,
        requestId: req.id,
      });
      return res.status(201).json({ acknowledgement: REPORT_ACKNOWLEDGEMENT, report: { reference: report.reference, status: report.status } });
    } catch (error) {
      if (error instanceof ProblemReportError) {
        return res.status(error.httpStatus).json({ error: error.message, code: error.code, requestId: req.id });
      }
      return next(error);
    }
  });

  router.get('/my-shiloh/api/problem-reports', requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const result = await problemReportService.listForReporter({
        reporterType: 'client',
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
      return res.status(200).json({ reports: result.reports });
    } catch (error) {
      if (error instanceof ProblemReportError) return res.status(error.httpStatus).json({ error: error.message, code: error.code, requestId: req.id });
      return next(error);
    }
  });

  router.post('/my-shiloh/api/shiloh/message', sameOrigin, requireSession, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const extraFields = Object.keys(req.body && typeof req.body === 'object' ? req.body : {})
        .filter((key) => key !== 'message');
      if (extraFields.length) {
        return res.status(422).json({ error: 'Please reload My Shiloh and try again', requestId: req.id });
      }
      const result = await assistantService.reply({
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        message: req.body?.message,
      });
      return res.status(200).json({
        reply: result.reply,
        contextVersion: result.contextVersion,
        action: result.action || null,
      });
    } catch (error) {
      if (error instanceof MyShilohAssistantError) {
        return res.status(error.httpStatus || 400).json({
          error: error.message,
          code: error.code,
          requestId: req.id,
        });
      }
      return next(error);
    }
  });

  router.post('/my-shiloh/api/actions/confirm', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const keys = Object.keys(req.body && typeof req.body === 'object' ? req.body : {});
      if (keys.some((key) => key !== 'actionToken')) {
        return res.status(422).json({ error: 'Please reload My Shiloh and try again', requestId: req.id });
      }
      const result = await actionService.confirmAction({
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        actionToken: req.body?.actionToken,
      });
      if (result.ok && result.status === 'cancelled') {
        return res.status(200).json({
          status: 'cancelled',
          appointment: result.appointment,
        });
      }
      if (result.ok && result.status === 'pending_approval') {
        return res.status(200).json({
          status: 'pending_approval',
          appointment: result.appointment,
          message: result.reply || 'Your time-change request was sent to Reception for planning.',
        });
      }
      const status = result.status === 'appointment_started' ? 409
        : result.status === 'already_cancelled' ? 409
          : ['appointment_changed','ownership_changed','complex_booking','slot_unavailable','approval_request_failed',
             'clinic_hours','staff_schedule','crm_conflict','reschedule_hold_conflict',
             'booking_proposal_hold_conflict','notification_failed','already_pending'].includes(String(result.status || '')) ? 409
            : 401;
      const error = result.status === 'appointment_started'
        ? 'This appointment has already started and cannot be changed here.'
        : result.status === 'already_cancelled'
          ? 'This appointment is already cancelled.'
          : result.status === 'appointment_changed'
            ? 'This appointment changed after the confirmation was prepared. Please ask Shiloh to check it again.'
            : result.status === 'ownership_changed'
              ? 'The appointment ownership changed. Nothing was changed.'
              : result.status === 'complex_booking'
                ? 'This linked or complex booking needs help from the clinic team. Nothing was changed.'
                : ['slot_unavailable','clinic_hours','staff_schedule','crm_conflict','reschedule_hold_conflict','booking_proposal_hold_conflict'].includes(String(result.status || ''))
                  ? 'That replacement time is no longer safely available. Your current appointment is unchanged.'
                  : result.status === 'already_pending'
                    ? 'A time-change request is already awaiting a decision for this appointment.'
                    : result.status === 'notification_failed' || result.status === 'approval_request_failed'
                      ? 'The time-change request could not be saved safely. Your current appointment is unchanged.'
                      : 'That confirmation is no longer valid.';
      return res.status(status).json({ error, status: result.status || 'invalid', requestId: req.id });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/my-shiloh/api/actions/decline', sameOrigin, requireSession, requireCsrf, async (req, res, next) => {
    try {
      setNoStoreJson(res);
      const keys = Object.keys(req.body && typeof req.body === 'object' ? req.body : {});
      if (keys.some((key) => key !== 'actionToken')) {
        return res.status(422).json({ error: 'Please reload My Shiloh and try again', requestId: req.id });
      }
      await actionService.declineAction({
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
        actionToken: req.body?.actionToken,
      });
      return res.status(200).json({ status: 'unchanged' });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/my-shiloh/forms/complete', requireSession, async (req, res) => {
    const unavailable = (status, message) => res.status(status).type('html').send(renderUnavailablePage({ message, returnToMyShiloh: true }));
    try {
      if (!formService.isClientConsultationFormsEnabled(env)) {
        return unavailable(404, 'Consultation forms are not available in My Shiloh right now.');
      }
      formService.parseDataKey(env);
      const opened = await formActionService.openForSession({
        assignmentId: req.query.assignmentId,
        sessionId: req.myShilohClientSession.sessionId,
        crmV2ClientId: req.myShilohClientSession.crmV2ClientId,
      });
      if (!opened.ok) {
        const message = opened.code === 'CLIENT_FORM_MULTIPLE_PENDING'
          ? 'More than one consultation form is waiting. Please ask the clinic team to open the correct form.'
          : opened.code === 'CLIENT_FORM_SESSION_INVALID'
            ? 'Your secure My Shiloh session has expired. Please sign in again.'
            : 'There is no consultation form available for your secure client profile right now.';
        return unavailable(opened.code === 'CLIENT_FORM_SESSION_INVALID' ? 401 : 404, message);
      }
      if (opened.model.completed) return res.status(200).type('html').send(renderCompletedPage({ returnToMyShiloh: true }));
      return res.status(200).type('html').send(renderClientConsultationFormPage({
        ...opened.model,
        accessToken: opened.accessToken,
        myShilohReturnProof: myShilohFormReturnProof(opened.accessToken, env),
        submissionProof: submissionProof(opened.accessToken, env),
      }));
    } catch (error) {
      const status = Number(error?.httpStatus) === 410 ? 410
        : Number(error?.httpStatus) === 409 ? 409
          : Number(error?.httpStatus) === 503 ? 503 : 404;
      return unavailable(status, error?.message || 'This consultation form is not available.');
    }
  });

  router.get('/my-shiloh/health', async (_req, res) => {
    const [number, catalogue] = await Promise.all([
      whatsappResolver(),
      catalogueProvider(),
    ]);
    const ready = Boolean(number && catalogue);
    return res.status(ready ? 200 : 503).json({
      status: ready ? 'ok' : 'degraded',
      whatsappConfigured: Boolean(number),
      catalogueAvailable: Boolean(catalogue),
      activeServiceCount: catalogue?.length || 0,
      clientSessionEnabled: true,
    });
  });

  router.get(['/my-shiloh', '/my-shiloh/'], optionalSession, async (req, res) => {
    setMyShilohPageHeaders(res);
    const [whatsappNumber, catalogue] = await Promise.all([
      whatsappResolver(),
      catalogueProvider(),
    ]);
    return res.status(200).type('html').send(renderMyShilohPage({
      whatsappNumber,
      humanWhatsAppNumber: env.SHILOH_HUMAN_WHATSAPP_NUMBER,
      catalogue: catalogue || [],
      selectedServiceId: req.query?.service,
      client: req.myShilohClientSession?.client || null,
      passkeysAvailable: passkeyEnrollmentService.policy().operational,
      smsAvailable: false,
      crmAvailable: crmAuthService.enabled(),
      detailsRetired: detailsRetired(),
      codeAvailable: codeAvailable(),
      signInMethod: req.myShilohClientSession?.authMethod,
    }));
  });

  // A database failure in session/CSRF checks happens before client identity can
  // be trusted. Give a reference only; never reconstruct or save a client link.
  router.use(async (error,req,res,next) => {
    const validationStatus = Number(error?.httpStatus || error?.status);
    if (req.method !== 'POST' || !/^\/my-shiloh\/api\/booking\/(?:confirm|multiple\/confirm|couples\/confirm)$/i.test(req.path)
      || res.headersSent || (validationStatus >= 400 && validationStatus < 500)) return next(error);
    setNoStoreJson(res);
    const support = await reportConfirmationFailure({ service:incidentService,context:null,error,req });
    return res.status(500).json({error:'Internal server error',requestId:req.id,...support});
  });

  return router;
}

const router = createMyShilohRouter();

module.exports = {
  router,
  createMyShilohRouter,
  setMyShilohPageHeaders,
  setNoStoreJson,
  browserUsesPasskeyOrigin,
};
