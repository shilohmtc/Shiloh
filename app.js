require("dotenv").config();
const path = require("path");
const express = require("express");
const { createPaymentProviderRouter } = require('./src/routes/paymentProviders');
const { createPaymentReturnRouter } = require('./src/routes/paymentReturns');
const { createPaymentLinkRouter } = require('./src/routes/paymentLinks');
const { validateEnv } = require("./src/config/env");
const logger = require("./src/lib/logger");
const observability = require("./src/lib/observability");
const requestContext = require("./src/middleware/requestContext");
const { securityHeaders } = require("./src/middleware/securityHeaders");
const { canonicalHostRedirect } = require("./src/middleware/canonicalHostRedirect");
const { presentClientFamilyResult } = require("./src/presentation/clientFamilyPresentation");
const { presentClientAppointmentChangeResult } = require("./src/presentation/clientAppointmentChangePresentation");
const { presentCustomerExperienceResult } = require("./src/presentation/customerExperiencePresentation");
const clientFamilyService = require("./src/services/clientServiceFamilyDiscovery");
const appointmentChangeService = require("./src/services/appointmentChange");
const { decorateAppointmentChangeTemplate } = require("./src/services/appointmentChangeTemplateDelivery");
const customerExperienceService = require("./src/services/customerExperience");
const clientIdentityService = require("./src/services/clientIdentityOnboarding");
const clientDiscoveryService = require("./src/services/clientDiscoveryMenu");
const { installClientNavigationPriority } = require("./src/services/clientNavigationPriority");
const workspaceWhatsAppRelease = require('./src/services/workspaceWhatsAppProduction');
const clientCodeRelease = require('./src/services/clientCodeProduction');

observability.initialize();
validateEnv();
const processClientServiceFamilyMessage = clientFamilyService.processClientServiceFamilyMessage;
clientFamilyService.processClientServiceFamilyMessage = async (...args) => presentClientFamilyResult(await processClientServiceFamilyMessage(...args));
const processAppointmentChangeMessage = appointmentChangeService.processAppointmentChangeMessage;
appointmentChangeService.processAppointmentChangeMessage = async (phone, text, ...rest) => {
  const priorIntent = await appointmentChangeService.getIntent(phone);
  const result = await processAppointmentChangeMessage(phone, text, ...rest);
  const templated = await decorateAppointmentChangeTemplate(phone, priorIntent, result);
  return presentClientAppointmentChangeResult(templated);
};
const processCustomerExperienceMessage = customerExperienceService.processCustomerExperienceMessage;
customerExperienceService.processCustomerExperienceMessage = async (...args) => presentCustomerExperienceResult(await processCustomerExperienceMessage(...args));
installClientNavigationPriority({ identityService: clientIdentityService, discoveryService: clientDiscoveryService });

const webhookRoutes = require("./src/routes/webhook");
const adminRoutes = require("./src/routes/admin");
const auditReadRoutes = require("./src/routes/auditRead");
const calendarRoutes = require("./src/routes/calendar");
const { createClinicIpadPublicRouter } = require('./src/routes/clinicIpadCheckin');
const walkinRoutes = require("./src/routes/walkin");
const bookRoutes = require("./src/routes/book");
const { createMyShilohRouter } = require("./src/routes/myShiloh");
const myShilohRoutes = createMyShilohRouter({clientCodeAvailable:()=>clientCodeRelease.status().enabled});
const publicWebsiteRoutes = require("./src/routes/publicWebsite");
const serviceRoutes = require("./src/routes/services");
const { createClientConsultationFormsRouter } = require("./src/routes/clientConsultationForms");
const { checkDatabase, startConversationSessionCleanupScheduler } = require("./src/services/memory");
const { startTemporarySessionCleanupScheduler } = require("./src/services/temporarySessionRetention");
const { startGoogleBusinessProfileSyncScheduler } = require("./src/services/googleBusinessProfileSync");
const { startAppointmentLifecycleScheduler } = require("./src/services/appointmentLifecycle");
const { startCustomerCareScheduler } = require("./src/services/customerCare");
const { startBookingIntegrityScheduler } = require("./src/services/bookingIntegrityMonitor");
const { startMandatoryDemoCleanupScheduler } = require("./src/services/demoMandatoryCleanup");
const { runConfiguredClientProvenanceAudit } = require("./src/services/clientProvenanceAudit");
const { runCalendarAccessDiagnostic } = require("./src/services/calendarAccessDiagnostic");
const { verifyMigrationState } = require("./src/services/migrations");
const { startConsultationFormDeliveryScheduler } = require("./src/services/consultationFormDelivery");
const { logMyShilohCutoverCoverage } = require('./src/services/myShilohCutoverCoverage');
const {
  ensureDeliveryTable: ensureBookingConfirmationDeliverySchema,
  startCustomerBookingConfirmationScheduler,
} = require("./src/services/customerBookingConfirmation");

const app = express();
app.disable("x-powered-by");
app.use(securityHeaders);
app.use(canonicalHostRedirect);
app.use(requestContext);
workspaceWhatsAppRelease.mount(app);
clientCodeRelease.mount(app);
const cancellationDelivery = require('./src/services/requestCancellationTemplate');
const cancellationOptions = {db:require('./src/db/pool').pool,env:process.env,fetchImpl:globalThis.fetch};
if (cancellationDelivery.configuration(process.env)) {
  app.locals.notifyBookingCancellation = (appointmentId,clientId) =>
    cancellationDelivery.notifyByTemplate({...cancellationOptions,appointmentId,clientId});
}
let cancellationRecovery;
// The WhatsApp route owns its JSON parser so it can verify exact callback bytes.
app.use("/", clientCodeRelease.bookingWebhook || webhookRoutes);
app.use(express.json({ limit: "2mb" }));
app.use("/assets/service-images", express.static(path.join(__dirname, "public", "service-images"), { maxAge: "30d", immutable: true }));
app.use("/assets/brand", express.static(path.join(__dirname, "public", "assets", "brand"), { maxAge: "30d", immutable: true }));
app.use("/assets/pwa", express.static(path.join(__dirname, "public", "assets", "pwa"), { maxAge: "30d", immutable: true }));
app.use("/assets/website", express.static(path.join(__dirname, "public", "assets", "website"), { maxAge: "30d", immutable: true }));
app.get("/health", async (req, res) => { const ok = await checkDatabase(); return res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "degraded", database: ok ? "ok" : "unavailable", timestamp: new Date().toISOString() }); });
const paymentProviderRouter = createPaymentProviderRouter();
app.use("/payments", createPaymentReturnRouter()); app.use("/payments/providers", paymentProviderRouter); app.use("/", paymentProviderRouter); app.use("/pay", createPaymentLinkRouter()); app.use("/audit-read", auditReadRoutes); app.use("/admin", adminRoutes); app.use("/calendar", calendarRoutes); app.use('/check-in', createClinicIpadPublicRouter()); app.use("/forms", createClientConsultationFormsRouter()); app.use("/", myShilohRoutes); app.use("/", publicWebsiteRoutes); app.use("/", serviceRoutes); app.use("/", walkinRoutes); app.use("/", bookRoutes);
app.use((err, req, res, next) => {
  if (!res.headersSent && err?.code === 'P0M01') return res.status(409).json({
    error: 'This booking has a Morning Welcome Offer price. Choose a start from 08:00 and before 12:00, excluding Saturdays, on the same visit date, or review its price with Shiloh before moving it.',
    code: 'MORNING_OFFER_MOVE_REQUIRES_REVIEW', requestId: req.id,
  });
  if (!res.headersSent && err?.code === 'P0M02') return res.status(409).json({
    error: 'One promotional offer per booking. Choose the Morning Welcome Offer or your promotional voucher. Purchased gift vouchers can still be used to pay.',
    code: 'MORNING_OFFER_PROMOTION_CONFLICT', requestId: req.id,
  });
  const log = req.log || logger;
  const route = `${req.baseUrl || ""}${req.route?.path || ""}` || "unmatched";
  observability.captureException(err, {
    "error.kind": "express",
    "error.code": err?.code,
    "http.method": req.method,
    "http.route": route,
  });
  log.error({ err }, "Unhandled Express error");
  if (res.headersSent) return next(err);
  return res.status(500).json({ error: "Internal server error", requestId: req.id });
});

const PORT = process.env.PORT || 3000; let server;
async function start() {
  const migrationAuthority = await verifyMigrationState();
  logger.info({ migrationFiles: migrationAuthority.migrationFiles, ledgerRows: migrationAuthority.ledgerRows, pending: migrationAuthority.pending.length, checksumMismatches: migrationAuthority.checksumMismatches.length, ledgerRowsAbsentFromRelease: migrationAuthority.ledgerRowsAbsentFromRelease.length, mutationAuthority: 'npm run db:migrate', startupMode: 'verify_only' }, "Production migration authority verified");
  try { const calendarAccess = await runCalendarAccessDiagnostic(); logger.info(calendarAccess, "Sanitized Calendar staff access diagnostic"); } catch (error) { logger.warn({ err: error }, "Sanitized Calendar staff access diagnostic failed"); }
  logger.info({ initialized: true, migrationAppliedNow: false, identityContractVersion: 'whatsapp_crm_identity_compat_v1', legacyCompatibility: true, crmV2RegistrationActive: true, registrationBoundary: 'crmV2ClientService.registerWhatsAppClient' }, "WhatsApp CRM V2 identity compatibility schema verified");
  try { logger.info(await require("./src/services/workspacePackages").readiness(), "Workspace package readiness verified"); } catch (error) { logger.warn({ err: error }, "Workspace package readiness check failed"); }
  await ensureBookingConfirmationDeliverySchema(); logger.info({ initialized: true, migrations: ['071_booking_confirmation_template_evidence.sql', '083_initial_booking_confirmation_guarantee.sql', '085_calendar_clean_crm_v2_cutover.sql'], migrationAppliedNow: false, checksumVerified: true, durableRetryColumns: true, crmV2RecipientSnapshots: true }, "Booking confirmation delivery evidence schema verified");
  try { await runConfiguredClientProvenanceAudit(logger); } catch (error) { logger.error({ err: error }, "Read-only CRM provenance audit failed"); }
  logger.info(await workspaceWhatsAppRelease.inspectParticipants(), 'Workspace WhatsApp private participant inspection');
  logger.info(await workspaceWhatsAppRelease.start(), 'Workspace WhatsApp pilot readiness');
  logger.info(await clientCodeRelease.start(), 'My Shiloh client WhatsApp readiness');
  logger.info(await require('./src/services/clientAuthReadinessProduction')(), 'My Shiloh client authentication read-only preflight');
  cancellationRecovery = cancellationDelivery.startCancellationRecovery(cancellationOptions,logger);
  server = app.listen(PORT, () => { logger.info({ port: PORT }, "Shiloh started");
    void require("./src/services/retentionCoverageDiagnostic").runConfiguredDiagnostic({logger});
    void require('./src/services/clientCodeHttpProof').inspectClientCodeHttp({port:PORT,requested:clientCodeRelease.status().enabled,retired:clientCodeRelease.status().detailsSigninRetired})
      .then(result=>logger.info(result,'My Shiloh client authentication mounted HTTP proof'));
    startConversationSessionCleanupScheduler(); startTemporarySessionCleanupScheduler(); startGoogleBusinessProfileSyncScheduler(); startAppointmentLifecycleScheduler(); startCustomerCareScheduler(); startBookingIntegrityScheduler(); startCustomerBookingConfirmationScheduler(); startConsultationFormDeliveryScheduler(); startMandatoryDemoCleanupScheduler(); setTimeout(logMyShilohCutoverCoverage, 15000).unref(); });
}
start().catch(async (error) => {
  try {await clientCodeRelease.stop();} catch (_) {}
  try {await workspaceWhatsAppRelease.stop();} catch (_) {}
  observability.captureException(error, { "error.kind": "startup", "error.code": error?.code, "runtime.phase": "startup" });
  await observability.flush();
  logger.fatal({ err: error }, "Shiloh failed during startup");
  process.exit(1);
});
let shuttingDown=false;
async function shutdown(signal) {
  if(shuttingDown)return;shuttingDown=true;
  clearInterval(cancellationRecovery);
  logger.info({signal},'Shutting down Shiloh');
  setTimeout(()=>{logger.error('Forced shutdown after timeout');process.exit(1);},25000).unref();
  try {await clientCodeRelease.stop();} catch (_) {logger.warn('My Shiloh WhatsApp stop could not complete');}
  try {await workspaceWhatsAppRelease.stop();} catch (_) {logger.warn('Workspace WhatsApp pilot stop could not complete');}
  if(!server)return process.exit(0);
  server.close(()=>{logger.info('HTTP server closed');process.exit(0);});
}
process.on("SIGTERM", () => shutdown("SIGTERM")); process.on("SIGINT", () => shutdown("SIGINT"));
