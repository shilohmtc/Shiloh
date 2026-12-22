const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const express = require('express');

const requestContext = require('../src/middleware/requestContext');
const { requireStaffSession, serializeSessionCookie } = require('../src/middleware/staffBrowserSession');
const { createWorkspaceOperationalRouter } = require('../src/routes/workspaceOperational');
const { createWorkspaceMessagesRouter } = require('../src/routes/workspaceMessages');
const { createWorkspaceClientsRouter } = require('../src/routes/workspaceClients');
const { createWorkspaceDashboardService } = require('../src/services/workspaceDashboard');
const { createWorkspaceMessagesService } = require('../src/services/workspaceMessages');
const { createWorkspaceNavigationService } = require('../src/services/workspaceNavigation');
const { renderCalendarPage } = require('../src/presentation/calendarReadOnlyUx');
const { renderServicesListPage } = require('../src/presentation/workspaceServicesUx');
const { injectWorkspaceServiceCreateAction } = require('../src/presentation/workspaceServiceCreationUx');
const { renderStaffListPage } = require('../src/presentation/workspaceStaffUx');
const { renderReportsPage } = require('../src/presentation/workspaceReportsUx');
const { renderClinicHoursPage } = require('../src/presentation/workspaceClinicHoursUx');
const { applyCalendarResponsivePolish } = require('../src/routes/calendarReadOnlyUx');
const { periodFor } = require('../src/services/calendarReadOnlyUx');

const OUT_DIR = path.join(process.cwd(), 'artifacts', 'workspace-dashboard-v2-p1');
const DATE_KEY = '2026-09-05';
const OWNER_SESSION_TOKEN = 'synthetic-owner-workspace-session';
const PRACTITIONER_SESSION_TOKEN = 'synthetic-practitioner-workspace-session';
const ENV = {
  NODE_ENV: 'production',
  SHILOH_CALENDAR_READONLY_UX_ENABLED: 'true',
  SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED: 'true',
};

function chromeExecutable() {
  return [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    .find(candidate => candidate && fs.existsSync(candidate)) || null;
}

function fileSha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function createCertificate(directory) {
  const keyPath = path.join(directory, 'key.pem');
  const certPath = path.join(directory, 'cert.pem');
  const generated = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-days', '1',
  ], { encoding: 'utf8' });
  if (generated.status !== 0) throw new Error(`OpenSSL proof certificate failed: ${generated.stderr}`);
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

async function reservePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function poll(load, accept, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await load();
      if (accept(value)) return value;
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (lastError) throw lastError;
  throw new Error('Timed out waiting for authenticated Workspace consolidation proof');
}

async function connectCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      clearTimeout(waiter.timeout);
      if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else waiter.resolve(message.result || {});
      return;
    }
    for (const listener of listeners.get(message.method) || []) listener(message.params || {});
  });
  return {
    send(method, params = {}, timeoutMs = 15_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Chrome DevTools command timed out: ${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, listener) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(listener);
    },
    close() { socket.close(); },
  };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Browser evaluation failed');
  return result.result?.value;
}

function calendarModel({ practitionerOnly = false } = {}) {
  const staff = [
    { id: 31, displayName: 'Cedar Practitioner', schedulingType: 'regular' },
    { id: 32, displayName: 'Willow Practitioner', schedulingType: 'regular' },
  ];
  const appointment = (id, hour, staffIds, clientName) => ({
    id, kind: 'appointment', canonical: true, revision: `2026-09-05T06:${String(id % 60).padStart(2, '0')}:00.000Z`, status: 'scheduled',
    clientName, clientMobile: '27820000000', serviceName: 'Synthetic treatment',
    serviceContexts: [{ serviceId: 71, categoryName: 'Massage' }],
    startsAt: `${DATE_KEY}T${String(hour).padStart(2, '0')}:00:00.000Z`,
    endsAt: `${DATE_KEY}T${String(hour + 1).padStart(2, '0')}:00:00.000Z`,
    staffIds,
    staff: staffIds.map(staffId => ({ staffId, nameSnapshot: staff.find(person => person.id === staffId).displayName })),
  });
  const appointments = [
    appointment(8101, 7, [31], 'Aloe Client'),
    appointment(8102, 9, [31, 32], 'Shared Client'),
    appointment(8103, 11, [32], 'Protea Client'),
  ];
  const visibleStaff = practitionerOnly ? staff.slice(0, 1) : staff;
  const visibleAppointments = practitionerOnly ? appointments.filter(item => item.staffIds.includes(31)) : appointments;
  return {
    view: 'day', dateKey: DATE_KEY, period: periodFor('day', DATE_KEY),
    selectedStaffId: null, visibleStaffIds: staff.map(person => person.id), visibleStaffSelectionExplicit: true,
    permittedStaff: visibleStaff, mutationCapability: { enabled: false },
    timeline: {
      staff: visibleStaff,
      workingWindows: visibleStaff.flatMap(person => [{ staffId: person.id, dayOfWeek: 6, startsLocal: '08:00:00', endsLocal: '15:00:00' }]),
      scheduleExceptions: [], recurringClosures: [], closures: [], leave: [], externalBusy: [], blocks: [],
      appointments: visibleAppointments, events: visibleAppointments,
    },
  };
}

function communicationActivity() {
  return [
    { clientId: 201, clientName: 'Aloe Client', mobileLast4: '1001', appointmentId: 8101, label: 'Booking confirmation', status: 'unknown', statusLabel: 'Unknown', occurredAt: '2026-09-05T08:10:00.000Z' },
    { clientId: 202, clientName: 'Protea Client', mobileLast4: '1002', appointmentId: 8103, label: 'Booking confirmation', status: 'delivered', statusLabel: 'Delivered', occurredAt: '2026-09-05T07:40:00.000Z' },
    { clientId: 203, clientName: 'Shared Client', mobileLast4: '1003', appointmentId: 8102, label: 'Reschedule request', status: 'pending', statusLabel: 'Pending', occurredAt: '2026-09-05T07:05:00.000Z' },
    { clientId: 204, clientName: 'Fynbos Client', mobileLast4: '1004', label: 'Customer care message', status: 'failed', statusLabel: 'Failed', occurredAt: '2026-09-05T06:20:00.000Z' },
  ];
}

function attentionExceptions() {
  return [{
    client: { id: 201, name: 'Aloe Client', mobileLast4: '1001' },
    appointment: { id: 8101, serviceName: 'Synthetic treatment', startsAt: '2026-09-05T07:00:00.000Z' },
    confirmation: {
      status: 'failed', statusLabel: 'Failed',
      deliveryExplanation: 'WhatsApp could not deliver this message to the recipient.',
    },
    canRecover: true, actionLabel: 'Retry confirmation safely', reasonMessage: null,
    recoveryExplanation: 'Retry is available through Shiloh’s existing booking-confirmation channel.',
  }];
}

function createFixture() {
  const state = { providerNetworkCalls: 0, senderCalls: 0, productionReads: 0, productionMutations: 0, syntheticProposalRequests: [] };
  const sessionService = {
    async validateSessionToken(token) {
      if (token === OWNER_SESSION_TOKEN) return { ok: true, sessionId: 88, adminId: 77, csrfHash: 'synthetic-owner', recoveryRequired: false, viewer: { calendarScope: 'business_all_staff', operatorAdminId: 77 } };
      if (token === PRACTITIONER_SESSION_TOKEN) return { ok: true, sessionId: 89, adminId: 78, csrfHash: 'synthetic-practitioner', recoveryRequired: false, viewer: { calendarScope: 'own_staff', staffId: 31, operatorAdminId: 78 } };
      return { ok: false };
    },
    validateCsrfToken(_session, token) { return token === 'synthetic-csrf'; },
  };
  const access = { async resolveAccess() { return { canonical: true }; } };
  const messageService = createWorkspaceMessagesService({
    clientAccessService: { ...access, async requireAccess() { return { capability: 'client:lookup' }; } },
    notificationService: {
      ...access,
      async listBookingConfirmationExceptions() { return { exceptions: attentionExceptions() }; },
    },
    communicationService: { async listRecent({ limit }) { return communicationActivity().slice(0, limit); } },
  });
  const canonicalDashboardService = createWorkspaceDashboardService({
    calendarService: { async buildModel(input) { return calendarModel({ practitionerOnly: input.viewer.calendarScope === 'own_appointments' }); } },
    messagesService: messageService,
    resolvePrincipal: async adminId => {
      const practitioner = Number(adminId) === 78;
      const calendarScope = practitioner ? 'own_appointments' : 'all_business';
      const businessRole = practitioner ? 'employee_practitioner' : 'business_admin';
      return {
        id: Number(adminId), staff_id: practitioner ? 31 : null,
        display_name: practitioner ? 'Cedar Practitioner' : 'Clinic Owner',
        business_role: businessRole, calendar_scope: calendarScope,
        service_scope: practitioner ? 'own_services' : 'all_services',
        permissions: { 'appointment:view': true, 'booking:update': true },
        admin_active: true, staff_status: practitioner ? 'active' : null,
        calendarAuthority: {
          capabilities: ['appointment:view'], linkedStaffId: practitioner ? 31 : null,
          businessRole, calendarScope, serviceScope: practitioner ? 'own_services' : 'all_services',
        },
      };
    },
    canCertifyAppointmentFn: async (principal, appointmentId) => !(Number(principal.id) === 78 && Number(appointmentId) === 8102),
    finalizeAppointmentFn: async () => { state.productionMutations += 1; return { status: 'updated' }; },
    bookingRequestService: {
      async listUnresolvedBookingRequests() {
        return [
          {
            appointmentId: 8201, effectiveStatus: 'pending', clientName: 'Request Client', serviceName: 'Synthetic treatment',
            staffName: 'Cedar Practitioner', requestedStartsAt: '2026-09-08T08:00:00.000Z', requestedRevision: '2026-09-05T06:40:00.000Z',
            currentStaffId: 31, canChangePractitioner: true,
            eligiblePractitioners: [{ id: 31, displayName: 'Cedar Practitioner' }],
          },
          {
            appointmentId: 8202, effectiveStatus: 'awaiting_client_confirmation', clientName: 'Awaiting Client', serviceName: 'Synthetic treatment',
            staffName: 'Cedar Practitioner', proposedStaffName: 'Willow Practitioner', requestedStartsAt: '2026-09-09T08:00:00.000Z',
            proposedStartsAt: '2026-09-10T09:00:00.000Z', requestedRevision: '2026-09-05T06:41:00.000Z',
            currentStaffId: 31, proposedStaffId: 32, canChangePractitioner: true,
            eligiblePractitioners: [{ id: 31, displayName: 'Cedar Practitioner' }, { id: 32, displayName: 'Willow Practitioner' }],
          },
        ];
      },
      async acceptRequestedAppointment() { throw new Error('browser proof must not mutate'); },
      async proposeAlternative() { throw new Error('browser proof must not mutate'); },
      async cannotAccommodate() { throw new Error('browser proof must not mutate'); },
    },
  });
  const dashboardService = {
    async buildModel(input) {
      return canonicalDashboardService.buildModel({ ...input, now: new Date('2026-09-05T14:00:00.000Z') });
    },
    finalizeVisit: canonicalDashboardService.finalizeVisit,
    async resolveBookingRequest(input) {
      state.syntheticProposalRequests.push(input);
      const error = new Error('Selected time is unavailable because the practitioner is already booked.');
      error.code = 'BOOKING_REQUEST_SLOT_UNAVAILABLE';
      error.httpStatus = 409;
      throw error;
    },
  };
  const navigationService = createWorkspaceNavigationService({
    clientAccessService: access, staffAccessService: access, servicesAccessService: access, reportsAccessService: access,
    clinicHoursAccessService: access,
  });
  const clientService = {
    async listClients() {
      return {
        query: '', status: 'active', offset: 0, pageSize: 24, hasMore: false,
        clients: Array.from({ length: 8 }, (_, index) => ({
          id: 201 + index, name: `${['Aloe', 'Protea', 'Fynbos', 'Willow', 'Cedar', 'Amber', 'Sage', 'Olive'][index]} Client`,
          normalized_mobile: `27820001${String(index).padStart(3, '0')}`, status: 'active', last_visit_at: '2026-09-05T08:00:00.000Z',
        })),
      };
    },
    async getClientDetail() { throw new Error('Detail is outside this browser proof'); },
  };
  const app = express();
  app.use(express.json());
  app.use(requestContext);
  app.get('/proof', (_req, res) => {
    res.setHeader('Set-Cookie', serializeSessionCookie(OWNER_SESSION_TOKEN, { env: ENV }));
    return res.redirect(302, '/calendar/workspace');
  });
  app.get('/proof-practitioner', (_req, res) => {
    res.setHeader('Set-Cookie', serializeSessionCookie(PRACTITIONER_SESSION_TOKEN, { env: ENV }));
    return res.redirect(302, '/calendar/workspace');
  });
  app.get('/calendar/staff/client.js', (_req, res) => res.type('application/javascript').send("'use strict';"));
  app.post('/calendar/staff-auth/csrf', (_req, res) => res.status(200).json({ csrfToken: 'synthetic-csrf' }));
  app.get('/calendar/operations/client.js', (_req, res) => res.type('application/javascript').send("'use strict';"));
  app.get('/calendar/pwa/icon-192.png', (_req, res) => res.type('image/png').sendFile(path.join(__dirname, '..', 'public', 'assets', 'pwa', 'shiloh-pwa-192.png')));
  app.use('/calendar/workspace', createWorkspaceOperationalRouter({ env: ENV, sessionService, dashboardService, navigationService }));
  app.use('/calendar/messages', createWorkspaceMessagesRouter({ env: ENV, sessionService, service: messageService }));
  app.use('/calendar/clients', createWorkspaceClientsRouter({
    paymentService: { async getDirectoryReviews({ ids }) { return Object.fromEntries(ids.map(id => [id, { state: 'unavailable' }])); } },
    env: ENV, sessionService, service: clientService, notificationService: { async resolveAccess() { return null; } },
  }));
  app.get('/calendar/team', requireStaffSession({ service: sessionService, env: ENV }), (_req, res) => {
    return res.status(200).type('html').send(renderStaffListPage({
      authority: { displayName: 'Clinic Owner' }, query: '', status: 'active', offset: 0, pageSize: 30, hasMore: false,
      manageAllowed: true,
      staff: Array.from({ length: 12 }, (_, index) => ({
        id: 31 + index, display_name: `${['Cedar', 'Willow', 'Olive', 'Aloe'][index % 4]} Practitioner ${index + 1}`,
        status: 'active', business_role: 'employee_practitioner', resource_type: 'practitioner',
        service_count: 2, client_bookable: true, active_admin_count: 1,
      })),
    }, {
      calendarNavigationAllowed: true, clientsNavigationAllowed: true, staffNavigationAllowed: true,
      staffAccessScriptPath: '/calendar/staff/client.js', manageAllowed: true,
    }));
  });
  app.get('/calendar/services', requireStaffSession({ service: sessionService, env: ENV }), (_req, res) => {
    const html = renderServicesListPage({
      authority: { displayName: 'Clinic Owner' }, query: '', status: 'active', offset: 0, pageSize: 30, hasMore: false,
      services: [
        { id: 71, name: 'Synthetic treatment', category_name: 'Massage', duration_minutes: 60, total_minutes: 60, price: '700.00', status: 'active', assigned_staff_count: 2, booking_eligibility: { eligible: true, clientBookableStaffCount: 2 } },
        { id: 72, name: 'Consultation', category_name: 'Facial', duration_minutes: 45, total_minutes: 45, price: '450.00', status: 'active', assigned_staff_count: 0, booking_eligibility: { eligible: false, clientBookableStaffCount: 0 } },
      ],
    }, {
      calendarNavigationAllowed: true, clientsNavigationAllowed: true, staffNavigationAllowed: true,
      staffAccessScriptPath: '/calendar/staff/client.js', manageAllowed: true,
    });
    return res.status(200).type('html').send(injectWorkspaceServiceCreateAction(html));
  });
  app.get('/calendar/reports', requireStaffSession({ service: sessionService, env: ENV }), (_req, res) => {
    return res.status(200).type('html').send(renderReportsPage({
      authority: { displayName: 'Clinic Owner', reportScope: 'all_business' }, selectedStaffId: null,
      permittedStaff: [{ id: 31, displayName: 'Cedar Practitioner' }, { id: 32, displayName: 'Willow Practitioner' }],
      period: { preset: '7d', startKey: '2026-08-30', endInclusiveKey: '2026-09-05', dayCount: 7 },
      appointments: { operational: 9, allRecorded: 10, statusCounts: { scheduled: 5, completed: 4, cancelled: 1 } },
      services: [{ name: 'Synthetic treatment', category: 'Massage', appointments: 7 }],
      capacity: [{ name: 'Cedar Practitioner', scheduledMinutes: 1800, bookedMinutes: 420, blockedMinutes: 60, leaveMinutes: 0, remainingMinutes: 1320, utilisationPct: 23 }],
      totals: { bookedMinutes: 420, remainingMinutes: 1320, utilisationPct: 23 }, clients: { uniqueClients: 8, newClients: 2, returningClients: 6 },
      trend: { delta: 2, currentOperationalAppointments: 9, previousOperationalAppointments: 7 }, closures: 0,
    }));
  });
  app.get('/calendar/clinic-hours', requireStaffSession({ service: sessionService, env: ENV }), (_req, res) => {
    return res.status(200).type('html').send(renderClinicHoursPage({
      authority: { displayName: 'Clinic Owner' }, revision: 'synthetic-revision', location: { name: 'Shiloh' },
      days: [
        { dayOfWeek: 0, name: 'Sunday', permanent: true, open: false },
        ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((name, index) => ({ dayOfWeek: index + 1, name, open: index < 5, startsLocal: '08:00', endsLocal: index === 5 ? '14:00' : '17:00' })),
      ],
    }));
  });
  app.get('/calendar/clinic-hours/client.js', (_req, res) => res.type('application/javascript').send("'use strict';"));
  app.get('/calendar/read-only', requireStaffSession({ service: sessionService, env: ENV }), (_req, res) => {
    const html = renderCalendarPage(calendarModel(), {
      clientNavigationAllowed: true,
      timelineReadOnlyMessage: 'Authenticated synthetic proof. No provider or production write occurs.',
    });
    return res.status(200).type('html').send(applyCalendarResponsivePolish(html, calendarModel()));
  });
  return { app, state };
}

const METRICS_EXPRESSION = `(() => {
  const visible = node => { if (!node) return false; const s=getComputedStyle(node),r=node.getBoundingClientRect(); return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight; };
  const text = selector => Array.from(document.querySelectorAll(selector)).filter(visible).map(node=>node.textContent.trim());
  const targets = Array.from(document.querySelectorAll('.workspace-nav a,.workspace-nav button')).filter(visible);
  const nav = document.querySelector('.workspace-nav');
  const frame = document.querySelector('.workspace-frame');
  const active = document.querySelector('.workspace-link.active,.workspace-link.current-section');
  const menuToggle = document.querySelector('[data-workspace-drawer-toggle]');
  const drawerHeader = document.querySelector('.workspace-drawer-header');
  const drawerClose = document.querySelector('[data-workspace-drawer-close]');
  const drawerLinks = document.querySelector('.workspace-links');
  const drawerLogo = document.querySelector('.workspace-brand-icon');
  const menuLogo = document.querySelector('.workspace-menu-brand-icon');
  return {
    viewport:{width:innerWidth,height:innerHeight,screenWidth:screen.width,screenHeight:screen.height},
    rootScrollWidth:document.documentElement.scrollWidth,
    primary:text('.workspace-primary-links .workspace-link'),
    secondary:text('.workspace-secondary-links .workspace-link'),
    moreVisible:visible(document.querySelector('[data-workspace-more-toggle]')),
    moreOpen:Boolean(document.querySelector('[data-workspace-more-menu].open')),
    active:active?.textContent.trim()||'',
    minNavTargetHeight:targets.length?Math.min(...targets.map(node=>node.getBoundingClientRect().height)):0,
    navHeight:nav?.getBoundingClientRect().height||0,
    navWidth:nav?.getBoundingClientRect().width||0,
    navRight:nav?.getBoundingClientRect().right||0,
    drawerHeaderRight:drawerHeader?.getBoundingClientRect().right||0,
    drawerCloseRight:drawerClose?.getBoundingClientRect().right||0,
    drawerLinksOverflowY:drawerLinks?getComputedStyle(drawerLinks).overflowY:'',
    drawerLogoSource:drawerLogo?.getAttribute('src')||'',
    drawerLogoLoaded:Boolean(drawerLogo?.complete&&drawerLogo?.naturalWidth>0),
    menuLogoLoaded:Boolean(menuLogo?.complete&&menuLogo?.naturalWidth>0),
    drawerOpen:Boolean(nav?.classList.contains('open')),
    menuHeight:menuToggle?.getBoundingClientRect().height||0,
    menuLeft:menuToggle?.getBoundingClientRect().left||0,
    framePaddingBottom:frame?parseFloat(getComputedStyle(frame).paddingBottom)||0:0,
    signoutHeight:document.querySelector('[data-shiloh-logout]')?.getBoundingClientRect().height||0,
    signoutText:document.querySelector('[data-shiloh-logout]')?.textContent.trim()||'',
    signoutToTabsGap:(()=>{const button=document.querySelector('[data-shiloh-logout]'),tabs=document.querySelector('.tabs');return button&&tabs?tabs.getBoundingClientRect().top-button.getBoundingClientRect().bottom:null;})(),
    attentionVisible:visible(document.querySelector('[data-needs-attention]')),
    attentionText:document.querySelector('[data-message-attention]')?.textContent.trim()||'',
    unknownVisible:Array.from(document.querySelectorAll('[data-message-status="unknown"]')).some(visible),
    dashboardMode:document.body.dataset.dashboardMode||'',
    dashboardGreeting:(document.querySelector('.dashboard-welcome-heading')||document.querySelector('.brand h1'))?.textContent.trim()||'',
    dashboardVisibleHeading:document.querySelector('.brand h1')?.innerText.trim()||'',
    dashboardTodayTop:document.querySelector('[data-dashboard-today]')?.getBoundingClientRect().top??null,
    dashboardAttentionJumpVisible:visible(document.querySelector('.topbar a[href="#dashboard-attention"]')),
    dashboardAttentionJumpHeight:document.querySelector('.topbar a[href="#dashboard-attention"]')?.getBoundingClientRect().height||0,
    dashboardAttentionJumpCount:document.querySelector('.topbar a[href="#dashboard-attention"] .summary-pill')?.textContent.trim()||'',
    dashboardAttentionCount:document.querySelector('[data-dashboard-attention-panel]>.panel-head .summary-pill')?.textContent.trim()||'',
    dashboardTodayReturnHref:document.querySelector('[data-dashboard-attention-panel] .dashboard-phone-jump')?.getAttribute('href')||'',
    dashboardDayHeading:document.querySelector('[data-dashboard-today] h2')?.textContent.trim()||'',
    dashboardEyebrow:document.querySelector('[data-dashboard-today] .eyebrow')?.textContent.trim()||'',
    dashboardAppointments:document.querySelectorAll('[data-dashboard-appointment]').length,
    dashboardTeamGroups:document.querySelectorAll('[data-dashboard-team-group]').length,
    dashboardActions:document.querySelectorAll('[data-dashboard-finalize]').length,
    bookingRequests:document.querySelectorAll('[data-booking-request]').length,
    bookingRequestText:Array.from(document.querySelectorAll('[data-booking-request]')).map(node=>node.textContent.trim()).join(' '),
    bookingActionLabels:Array.from(document.querySelectorAll('[data-booking-action]')).map(node=>node.textContent.trim()),
    minBookingActionHeight:(()=>{const nodes=Array.from(document.querySelectorAll('[data-booking-action]'));return nodes.length?Math.min(...nodes.map(node=>node.getBoundingClientRect().height)):0;})(),
    minDashboardActionHeight:(()=>{const nodes=Array.from(document.querySelectorAll('[data-dashboard-finalize]'));return nodes.length?Math.min(...nodes.map(node=>node.getBoundingClientRect().height)):0;})(),
    dashboardCommunicationText:document.querySelector('[data-dashboard-communications-panel]')?.textContent.trim()||'',
    accountFooterVisible:visible(document.querySelector('[data-workspace-account-footer]')),
    accountFooterText:[...document.querySelector('[data-workspace-account-footer]')?.children||[]]
      .filter(node=>!node.matches('[data-workspace-notifications]')).map(node=>node.textContent).join(' ').trim(),
    hasNotificationsToggle:!!document.querySelector('[data-workspace-push-toggle]'),
    servicesCopy:document.querySelector('[data-services-list-view]')?.parentElement?.textContent.trim()||'',
    addServiceVisible:visible(document.querySelector('[data-service-primary-action] a')),
    addStaffVisible:visible(document.querySelector('#add-staff-panel > summary')),
    addStaffCollapsed:document.querySelector('#add-staff-panel')?.open===false,
    clinicSaveVisible:visible(document.querySelector('[data-clinic-hours-save]')),
    dashboardAttentionBeforeToday:(()=>{const attention=document.querySelector('[data-dashboard-attention-panel]'),today=document.querySelector('[data-dashboard-today]');return attention&&today?attention.getBoundingClientRect().top<today.getBoundingClientRect().top:null;})(),
  };
})()`;

async function main() {
  const executable = chromeExecutable();
  if (!executable) {
    if (process.env.CI) throw new Error('CI must provide Chrome for authenticated Workspace Dashboard and Messages proof');
    console.log('Chrome not installed; authenticated Workspace Dashboard and Messages proof is CI-only.');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shiloh-workspace-consolidation-'));
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { app, state } = createFixture();
  let server;
  let chrome;
  let cdp;
  try {
    server = https.createServer(createCertificate(directory), app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `https://127.0.0.1:${server.address().port}`;
    const debugPort = await reservePort();
    chrome = spawn(executable, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars',
      '--ignore-certificate-errors', '--allow-insecure-localhost', '--remote-allow-origins=*',
      `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(directory, 'profile')}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let browserErrors = '';
    chrome.stderr.on('data', chunk => { browserErrors = `${browserErrors}${String(chunk)}`.slice(-8_000); });
    const targets = await poll(
      async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json(),
      items => Array.isArray(items) && items.some(item => item.type === 'page' && item.webSocketDebuggerUrl),
    ).catch(error => { throw new Error(`${error.message}\n${browserErrors}`); });
    cdp = await connectCdp(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
    const externalRequests = [];
    const browserExceptions = [];
    cdp.on('Network.requestWillBeSent', event => {
      try { if (new URL(event.request.url).origin !== origin && !event.request.url.startsWith('data:')) externalRequests.push(event.request.url); }
      catch (_error) { externalRequests.push(event.request.url); }
    });
    cdp.on('Runtime.exceptionThrown', event => browserExceptions.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text));
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    async function navigate(url) {
      const navigation = await cdp.send('Page.navigate', { url });
      assert.equal(navigation.errorText, undefined, 'Synthetic Workspace navigation must succeed');
      // A same-URL navigation can otherwise read the old document as complete.
      if (navigation.loaderId) await poll(() => cdp.send('Page.getFrameTree'), tree => tree.frameTree.frame.loaderId === navigation.loaderId);
      await poll(() => evaluate(cdp, 'document.readyState'), value => value === 'complete');
      const expectedDestinations = ['dashboard', 'calendar', 'clients', 'clientInsights', 'staff', 'services', 'reports', 'clinicHours'];
      const enabledDestinations = await poll(
        () => evaluate(cdp, `Array.from(document.querySelectorAll('[data-workspace-destination]')).filter(n=>n.tagName==='A'||n.classList.contains('active')).map(n=>n.dataset.workspaceDestination)`),
        value => JSON.stringify(value) === JSON.stringify(expectedDestinations),
      );
      assert.deepEqual(enabledDestinations, expectedDestinations, 'Workspace must expose exactly the authorized destinations in order');
      assert.equal(await evaluate(cdp, `document.querySelector('[data-workspace-destination="clients"]').nextElementSibling.dataset.workspaceDestination`), 'clientInsights');
      assert.equal(await evaluate(cdp, `new URL(document.querySelector('[data-workspace-destination="clientInsights"]').href).pathname`), '/calendar/clients/insights');
    }
    async function screenshot(name) {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
      const file = `${name}.png`;
      const target = path.join(OUT_DIR, file);
      fs.writeFileSync(target, Buffer.from(result.data, 'base64'));
      return { file, bytes: fs.statSync(target).size, sha256: fileSha256(target) };
    }
    async function proof({ name, path: urlPath, width, height, phone, openDrawer = false }) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 1, mobile: phone, screenWidth: width, screenHeight: height,
      });
      await navigate(`${origin}${urlPath}`);
      await evaluate(cdp, `new Promise(resolve=>{scrollTo(0,0);setTimeout(resolve,300);})`);
      if (openDrawer) {
        await evaluate(cdp, `document.querySelector('[data-workspace-drawer-toggle]').click();true`);
        await poll(() => evaluate(cdp, `document.querySelector('[data-workspace-navigation-drawer]').classList.contains('open')`), Boolean);
        await poll(() => evaluate(cdp, `document.querySelector('[data-workspace-navigation-drawer]').getBoundingClientRect().left`), value => value >= -1);
      }
      if (new URL(urlPath, origin).pathname === '/calendar/clients') {
        assert.equal(await evaluate(cdp, `document.querySelector('[data-client-management]') === null`), true);
        assert.equal(await evaluate(cdp, `document.querySelector('#client-search').getClientRects().length > 0`), true);
        assert.equal(await evaluate(cdp, `Array.from(document.querySelectorAll('.workspace-main a[href]')).some(link=>new URL(link.href).pathname==='/calendar/clients/insights')`), false, 'Client Insights belongs in navigation, not the Directory content');
      }
      const metrics = await evaluate(cdp, METRICS_EXPRESSION);
      assert.deepEqual(metrics.viewport, { width, height, screenWidth: width, screenHeight: height });
      assert.ok(metrics.rootScrollWidth <= width + 1, `${name} leaked horizontal page overflow`);
      assert.ok(metrics.active, `${name} has no active destination`);
      if (phone) {
        assert.equal(metrics.menuLogoLoaded, true, `${name} did not paint the Shiloh menu logo`);
        assert.ok(metrics.menuHeight >= 44, `${name} has a menu touch target below 44px`);
        assert.ok(metrics.menuLeft >= 7, `${name} captured the responsive drawer transition before the Phone shell settled`);
        if (!urlPath.startsWith('/calendar/read-only')) {
          assert.ok(metrics.signoutHeight >= 44, `${name} has a collapsed sign-out control`);
          assert.equal(metrics.signoutText, 'Sign out');
        }
        assert.equal(metrics.framePaddingBottom, 0, `${name} still reserves bottom-navigation space`);
        if (openDrawer) {
          assert.equal(metrics.drawerOpen, true);
          assert.deepEqual(metrics.primary, ['Dashboard', 'Calendar', 'Client Directory', 'Client Insights']);
          assert.deepEqual(metrics.secondary, ['Staff', 'Services', 'Clinic reports', 'Clinic hours']);
          assert.ok(Math.abs(metrics.navWidth - Math.min(width * 0.6, 220)) <= 1, `${name} drawer width is not compactly contained: ${metrics.navWidth}px`);
          assert.ok(metrics.drawerHeaderRight <= metrics.navRight, `${name} drawer header escapes its panel`);
          assert.ok(metrics.drawerCloseRight <= metrics.navRight, `${name} close control escapes its panel`);
          assert.equal(metrics.drawerLinksOverflowY, 'auto');
          assert.equal(metrics.drawerLogoSource, '/calendar/pwa/icon-192.png?v=official-brand-v4');
          assert.equal(metrics.drawerLogoLoaded, true, `${name} did not paint the Shiloh drawer logo`);
          assert.equal(metrics.moreVisible, false);
          assert.equal(metrics.moreOpen, false);
          assert.ok(metrics.minNavTargetHeight >= 44, `${name} has a drawer target below 44px`);
          assert.equal(metrics.accountFooterVisible, true, `${name} does not show the account footer in the open drawer`);
          assert.equal(await evaluate(cdp, "document.querySelector('[data-app-version]').textContent.trim()"), 'Version 2.1.0');
          assert.match(metrics.accountFooterText, /Signed in as\s*Clinic Owner\s*Refresh Workspace\s*Version 2\.1\.0\s*(?:Local build|Build [a-f0-9]{7})\s*Sign out/);
          assert.equal(metrics.hasNotificationsToggle,true, `${name} is missing the Workspace notifications control`);
        } else {
          assert.equal(metrics.drawerOpen, false);
          assert.ok(metrics.navRight <= 1, `${name} leaves the closed drawer on-screen`);
          assert.deepEqual(metrics.primary, []);
          assert.equal(metrics.moreVisible, false);
          assert.deepEqual(metrics.secondary, []);
        }
      } else {
        assert.equal(metrics.drawerLogoLoaded, true, `${name} did not paint the Shiloh desktop logo`);
        assert.deepEqual([...metrics.primary, ...metrics.secondary], ['Dashboard', 'Calendar', 'Client Directory', 'Client Insights', 'Staff', 'Services', 'Clinic reports', 'Clinic hours', 'Problem reports']);
        assert.equal(metrics.moreVisible, false);
        assert.equal(metrics.accountFooterVisible, true, `${name} does not show the Desktop account footer`);
      }
      if (urlPath.startsWith('/calendar/messages')) {
        assert.equal(metrics.attentionVisible, true);
        assert.equal(metrics.unknownVisible, true);
        assert.match(metrics.attentionText, /Delivery\s*WhatsApp could not deliver this message to the recipient\./);
        assert.match(metrics.attentionText, /Recovery\s*Retry is available through Shiloh/);
      }
      if (metrics.dashboardMode) {
        assert.ok(metrics.dashboardAppointments > 0, `${name} has no operational appointments`);
        assert.ok(metrics.dashboardGreeting.startsWith('Welcome, '), `${name} has no canonical greeting`);
        assert.equal(metrics.dashboardEyebrow, metrics.dashboardMode === 'my_day' ? 'My day' : 'Across the team');
        assert.equal(metrics.dashboardDayHeading, 'Today’s appointments', `${name} does not prove the clinic-today state`);
        assert.equal(metrics.dashboardCommunicationText, '');
        if (metrics.dashboardActions) assert.ok(metrics.minDashboardActionHeight >= (phone ? 44 : 36), `${name} has undersized outcome actions`);
        assert.equal(metrics.bookingRequests, 2, `${name} does not project both unresolved booking-request states`);
        assert.match(metrics.bookingRequestText, /Awaiting confirmation/);
        assert.doesNotMatch(metrics.bookingRequestText, /Requested · Awaiting confirmation/);
        assert.match(metrics.bookingRequestText, /Awaiting client response/);
        assert.ok(metrics.bookingActionLabels.includes('Accept requested appointment'));
        assert.ok(metrics.bookingActionLabels.includes('Propose alternative'));
        assert.ok(!metrics.bookingActionLabels.includes('Cannot accommodate'));
        assert.ok(!metrics.bookingActionLabels.includes('Start planning'));
        assert.ok(metrics.minBookingActionHeight >= (phone ? 44 : 36), `${name} has undersized booking-request actions`);
        if (name === 'desktop-dashboard' || name === 'phone-dashboard') {
          const practitionerChoices = await evaluate(cdp, `Array.from(document.querySelector('[data-booking-request] [data-proposal-staff]').options).filter(option=>!option.disabled).map(option=>({id:option.value,label:option.textContent.trim()}))`);
          assert.deepEqual(practitionerChoices, [{ id: '31', label: 'Cedar Practitioner (current)' }], `${name} offered a practitioner not assigned to the booked service`);
          const before = state.syntheticProposalRequests.length;
          await evaluate(cdp, `document.querySelector('[data-booking-request] [data-booking-action="propose"]').click();true`);
          await poll(() => evaluate(cdp, `document.querySelector('[data-booking-request-status] .shiloh-error-copy').textContent.trim()`), value => value === 'Choose an alternative date and time.');
          assert.equal(state.syntheticProposalRequests.length, before, `${name} sent an invalid blank proposal`);
          await evaluate(cdp, `(()=>{const card=document.querySelector('[data-booking-request]');card.querySelector('[data-proposal-date]').value='2026-09-14';card.querySelector('[data-proposal-time]').value='10:00';card.querySelector('[data-booking-action="propose"]').click();return true;})()`);
          await poll(() => evaluate(cdp, `document.querySelector('[data-booking-request-status]').textContent.trim()`), value => value.includes('practitioner is already booked'));
          assert.equal(state.syntheticProposalRequests.length, before + 1, `${name} did not reach the canonical proposal endpoint`);
          assert.equal(state.syntheticProposalRequests.at(-1).startsAt, '2026-09-14T08:00:00.000Z', `${name} did not interpret clinic time in Africa/Johannesburg`);
          assert.equal(await evaluate(cdp, `document.querySelector('[data-booking-request] [data-booking-action="propose"]').disabled`), false, `${name} did not restore proposal controls after an unavailable slot`);
        }
        if (phone) {
          assert.equal(metrics.dashboardVisibleHeading, 'Dashboard', `${name} does not show the compact phone heading`);
          assert.equal(metrics.dashboardAttentionBeforeToday, false, `${name} does not lead with Today`);
          assert.ok(metrics.dashboardTodayTop >= 0 && metrics.dashboardTodayTop < 130, `${name} puts Today below the first screen`);
          assert.equal(metrics.dashboardAttentionJumpVisible, true, `${name} hides the attention shortcut`);
          assert.ok(metrics.dashboardAttentionJumpHeight >= 44, `${name} has an undersized attention shortcut`);
          assert.equal(metrics.dashboardAttentionJumpCount, metrics.dashboardAttentionCount, `${name} changes the scoped attention count`);
          assert.equal(metrics.dashboardTodayReturnHref, '#dashboard-today', `${name} loses the return to Today`);
        } else {
          assert.equal(metrics.dashboardVisibleHeading, metrics.dashboardGreeting, `${name} changes the desktop greeting`);
        }
      }
      if (urlPath.startsWith('/calendar/services')) {
        assert.match(metrics.servicesCopy, /Manage services, pricing and practitioner assignments\./);
        assert.match(metrics.servicesCopy, /Available for booking/);
        assert.doesNotMatch(metrics.servicesCopy, /Canonical offerings|Results are bounded|Booking ready/);
        assert.equal(metrics.addServiceVisible, true, `${name} does not expose Add service at the top`);
      }
      if (urlPath.startsWith('/calendar/team')) {
        assert.equal(metrics.addStaffVisible, true, `${name} does not expose Add staff at the top`);
        assert.equal(metrics.addStaffCollapsed, true, `${name} must keep Add staff collapsed until requested`);
      }
      if (urlPath.startsWith('/calendar/clinic-hours')) {
        // Save follows the weekly rows instead of floating over their controls.
        await evaluate(cdp, `document.querySelector('[data-clinic-hours-save]').scrollIntoView({block:'center'});true`);
        await poll(() => evaluate(cdp, METRICS_EXPRESSION), value => value.clinicSaveVisible);
        const save = await evaluate(cdp, `(() => {
          const button=document.querySelector('[data-clinic-hours-save]'),r=button.getBoundingClientRect();
          const rows=[...document.querySelectorAll('[data-clinic-day]')];
          const last=rows.at(-1).getBoundingClientRect();
          return {height:r.height,top:r.top,bottom:r.bottom,left:r.left,right:r.right,lastBottom:last.bottom,
            viewportHeight:innerHeight,viewportWidth:innerWidth,disabled:button.disabled,
            unobscured:button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),
            days:rows.map(row=>Number(row.dataset.clinicDay))};
        })()`);
        assert.deepEqual(save.days, [1,2,3,4,5,6], `${name} must omit Sunday without losing another day`);
        assert.equal(save.disabled, false);
        assert.ok(save.height >= 44 && save.top >= 0 && save.bottom <= save.viewportHeight, `${name} Save must be fully reachable with a usable touch target`);
        assert.ok(save.left >= 0 && save.right <= save.viewportWidth, `${name} Save escapes the viewport`);
        assert.ok(save.top >= save.lastBottom, `${name} Save overlays the weekly rows`);
        assert.equal(save.unobscured, true, `${name} Save is covered by another control`);
        metrics.clinicSaveAfterScroll = save;
      }
      return { name, phone, viewport: { width, height }, active: metrics.active, metrics, ...(await screenshot(name)) };
    }

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 960 });
    await cdp.send('Page.navigate', { url: `${origin}/proof` });
    await poll(() => evaluate(cdp, 'location.pathname'), value => value === '/calendar/workspace');
    const screenshots = [];
    const destinations = [
      ['dashboard', '/calendar/workspace'], ['calendar', '/calendar/read-only'], ['clients', '/calendar/clients'], ['messages', '/calendar/messages?view=all'],
      ['staff', '/calendar/team'], ['services', '/calendar/services'], ['reports', '/calendar/reports'], ['clinic-hours', '/calendar/clinic-hours'],
    ];
    for (const [name, urlPath] of destinations) screenshots.push(await proof({ name: `desktop-${name}`, path: urlPath, width: 1440, height: 960, phone: false }));
    const ownerDashboard = screenshots.find(item => item.name === 'desktop-dashboard').metrics;
    assert.equal(ownerDashboard.dashboardMode, 'owner_overview');
    assert.equal(ownerDashboard.dashboardGreeting, 'Welcome, Clinic Owner');
    assert.equal(ownerDashboard.dashboardAppointments, 3);
    assert.equal(ownerDashboard.dashboardTeamGroups, 3);
    for (const [name, urlPath] of destinations) screenshots.push(await proof({ name: `phone-${name}`, path: urlPath, width: 390, height: 844, phone: true }));
    screenshots.push(await proof({ name: 'phone-practitioner-my-day', path: '/proof-practitioner', width: 390, height: 844, phone: true }));
    const practitionerMetrics = screenshots.at(-1).metrics;
    assert.equal(practitionerMetrics.dashboardMode, 'my_day');
    assert.equal(practitionerMetrics.dashboardGreeting, 'Welcome, Cedar Practitioner');
    assert.equal(practitionerMetrics.dashboardTeamGroups, 0);
    assert.equal(practitionerMetrics.dashboardAppointments, 2);
    assert.equal(practitionerMetrics.dashboardActions, 2);
    await cdp.send('Page.navigate', { url: `${origin}/proof` });
    await poll(() => evaluate(cdp, 'location.pathname'), value => value === '/calendar/workspace');
    screenshots.push(await proof({ name: 'phone-drawer-open', path: '/calendar/workspace', width: 390, height: 844, phone: true, openDrawer: true }));

    const navigationSequence = [
      ['staff', '/calendar/team'], ['services', '/calendar/services'], ['reports', '/calendar/reports'],
      ['clinicHours', '/calendar/clinic-hours'], ['calendar', '/calendar/read-only'],
    ];
    await navigate(`${origin}/calendar/workspace`);
    for (const [key, expectedPath] of navigationSequence) {
      await evaluate(cdp, `document.querySelector('[data-workspace-drawer-toggle]').click();true`);
      await poll(() => evaluate(cdp, `document.querySelector('[data-workspace-navigation-drawer]').classList.contains('open')`), Boolean);
      await evaluate(cdp, `document.querySelector('[data-workspace-destination="${key}"]').click();true`);
      await poll(() => evaluate(cdp, 'location.pathname'), value => value === expectedPath);
      await poll(() => evaluate(cdp, `!document.querySelector('[data-workspace-navigation-drawer]').classList.contains('open')`), Boolean);
    }

    assert.deepEqual(browserExceptions, []);
    assert.deepEqual(externalRequests, []);
    assert.equal(state.syntheticProposalRequests.length, 2);
    assert.deepEqual({ ...state, syntheticProposalRequests: undefined }, { providerNetworkCalls: 0, senderCalls: 0, productionReads: 0, productionMutations: 0, syntheticProposalRequests: undefined });
    const exactHead = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    assert.match(exactHead, /^[0-9a-f]{40}$/);
    const manifest = {
      generatedAt: new Date().toISOString(), exactHead, authenticatedSession: true, syntheticDataOnly: true,
      authority: 'Existing CalendarReadOnlyUx, canonical appointment_booking_approvals lifecycle, Calendar principal/capability scope, canonical appointment finalization, client:lookup, client:notify and workspaceCommunicationEvidence composition',
      productionReads: 0, productionMutations: 0, providerNetworkCalls: 0, senderCalls: 0, realClientSends: 0,
      screenshots,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Authenticated Workspace Dashboard and Messages proof passed: ${screenshots.length} screenshots at ${exactHead}`);
  } finally {
    if (cdp) cdp.close();
    if (chrome && !chrome.killed) {
      chrome.kill('SIGTERM');
      await Promise.race([once(chrome, 'exit'), new Promise(resolve => setTimeout(resolve, 2_000))]);
      if (chrome.exitCode == null) chrome.kill('SIGKILL');
    }
    if (server) await new Promise(resolve => server.close(() => resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
