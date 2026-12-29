const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const express = require('express');
const { chromium } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createWorkspaceStaffRouter } = require('../src/routes/workspaceStaff');
const { createWorkspaceStaffMutationRouter } = require('../src/routes/workspaceStaffMutations');
const { requireStaffSession, sameOriginGuard } = require('../src/middleware/staffBrowserSession');

const OUT_DIR = path.join(process.cwd(), 'artifacts', 'workspace-staff-access-ui');
const ENV = {
  SHILOH_CALENDAR_READONLY_UX_ENABLED: 'true',
  SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED: 'true',
};
const SESSION_TOKEN = 'synthetic-staff-access-session';
const CSRF_TOKEN = 'synthetic-staff-access-csrf';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const { project, canonicalProfileConfig } = require('../src/services/workspaceStaffAccessProfiles');
function staff() {
  return [project({ id: 21, staff_id: 41, display_name: 'Naomi', active: true, staff_status: 'active', business_role: 'employee_practitioner', calendar_scope: 'own_appointments', service_scope: 'own_services', permissions: canonicalProfileConfig('clinic_team_v1').permissions }),
    project({ id: 31, staff_id: 51, display_name: 'Synthetic practitioner', active: true, staff_status: 'active', business_role: 'tenant_practitioner', calendar_scope: 'own_appointments', service_scope: 'own_services', permissions: { ...canonicalProfileConfig('own_workspace_v1').permissions, 'synthetic:protected': true } })];
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const people = [...staff(), project({ id: 42, display_name: 'Jean-Pierre', active: true, business_role: 'business_admin', calendar_scope: 'all_business', service_scope: 'all_services', permissions: { 'voucher:issue': true, 'payment:refund': true, 'appointment:create': true } }), project({ id: 43, display_name: 'Shiloh Reception', active: true, business_role: 'booking_operator', calendar_scope: 'all_business', service_scope: 'all_services', permissions: { 'appointment:create': true } })];
  let toggleWrites = 0;
  const authority = { operatorAdminId: 1, displayName: 'Owner' };

  const sessionService = {
    validateSessionToken: async token => token === SESSION_TOKEN
      ? { ok: true, adminId: 1, sessionId: 'synthetic-owner-session', viewer: { id: 1, displayName: 'Owner' } }
      : { ok: false },
    rotateCsrfToken: async () => ({ csrfToken: CSRF_TOKEN }),
    validateCsrfToken: (_session, token) => token === CSRF_TOKEN,
  };
  const accessService = {
    async resolveManageAccess(adminId) { return Number(adminId) === 1 ? authority : null; },
    async requireManageAccess(adminId) { if (Number(adminId) !== 1) throw Object.assign(new Error('Forbidden'), { httpStatus: 403 }); return authority; },
  };
  const profileService = {
    async list({ adminId }) { assert.equal(adminId, 1); return { authority, people: people.filter(p => p.staffId), otherPeople: people.filter(p => !p.staffId) }; },
    async get({ adminId, principalId }) {
      assert.equal(adminId, 1);
      const person = people.find(item => item.id === Number(principalId));
      if (!person) throw Object.assign(new Error('Staff access was not found.'), { httpStatus: 404, code: 'STAFF_ACCESS_NOT_FOUND' });
      return { authority, person };
    },
    async applyProfile({ adminId, principalId, profile }) {
      assert.equal(adminId, 1);
      const person = people.find(item => item.id === Number(principalId));
      assert.equal(profile, person.profileKey);
      return { status: 'updated', person };
    },
    async saveChanges({ adminId, principalId, expectedRevision, changes }) {
      assert.equal(adminId, 1);
      const person = people.find(item => item.id === Number(principalId));
      assert.equal(expectedRevision, person.revision);
      if (!changes.every(change => person.toggles.some(toggle => toggle.key === change.key))) throw Object.assign(new Error('Unsupported switch.'), { httpStatus: 400, code: 'STAFF_ACCESS_TOGGLE_UNSUPPORTED' });
      for (const change of changes) person.toggles.find(toggle => toggle.key === change.key).on = change.on;
      person.revision = crypto.createHash('sha256').update(`${person.id}:${toggleWrites}`).digest('hex');
      toggleWrites += 1;
      return { status: 'updated', person };
    },
    async setToggle({ adminId, principalId, toggle, on }) {
      assert.equal(adminId, 1);
      const person = people.find(item => item.id === Number(principalId));
      const target = person?.toggles.find(item => item.key === toggle);
      if (!target) throw Object.assign(new Error('That Staff access switch is not available for this profile.'), { httpStatus: 400, code: 'STAFF_ACCESS_TOGGLE_UNSUPPORTED' });
      target.on = on === true;
      person.revision = crypto.createHash('sha256').update(`${person.id}:${toggle}:${target.on}:${toggleWrites}`).digest('hex');
      toggleWrites += 1;
      return { status: 'updated', person };
    },
  };
  const staffService = {
    async resolveAccess() { return { displayName: 'Owner' }; },
    async resolveManageAccess() { return authority; },
  };

  const app = express();
  app.use(express.json());
  app.get('/calendar/workspace/nav.js', (_req, res) => res.type('application/javascript').send("'use strict';"));
  app.get('/calendar/staff/client.js', (_req, res) => res.type('application/javascript').send("'use strict';"));
  const requireSession = requireStaffSession({ service: sessionService, env: ENV });
  app.post('/calendar/staff-auth/csrf', sameOriginGuard({ env: ENV }), requireSession, async (req, res) => {
    const rotated = await sessionService.rotateCsrfToken(req.staffBrowserSession.sessionId);
    return res.status(200).json({ csrfToken: rotated.csrfToken });
  });
  app.use('/calendar/team', createWorkspaceStaffRouter({
    env: ENV,
    sessionService,
    service: staffService,
    accessService,
    accessV2Service: {
      async getPrincipal(args) {
        const { person } = await profileService.get(args);
        return { principal: { ...person, capabilities: [], preset: { label: person.profileLabel } } };
      },
    },
    profileService,
    clientAccessService: { async resolveAccess() { return {}; } },
  }));
  app.use('/calendar/team', createWorkspaceStaffMutationRouter({
    env: ENV,
    sessionService,
    service: staffService,
    accessService,
    accessCompletionService: {},
    accessPolicyService: {},
    accessV2Service: {},
    profileService,
    receptionDeviceSigninService: {},
  }));

  const server = http.createServer(app);
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });

    const unauthenticated = await browser.newContext();
    const unauthenticatedPage = await unauthenticated.newPage();
    const denied = await unauthenticatedPage.goto(`${origin}/calendar/team/staff-access`, { waitUntil: 'networkidle' });
    assert.equal(denied.status(), 401);
    await unauthenticated.close();

    const evidence = [];
    for (const viewport of [
      { name: 'desktop', width: 1440, height: 960 },
      { name: 'phone', width: 390, height: 844 },
    ]) {
      for (const id of [42, 43]) people.find(person => person.id === id).toggles.forEach(toggle => { toggle.on = true; });
      const marietjie = people.find(person => person.id === 31);
      marietjie.toggles.forEach(toggle => { toggle.on = true; });
      marietjie.revision = 'b'.repeat(64);

      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        locale: 'en-ZA',
        timezoneId: 'Africa/Johannesburg',
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      await context.addCookies([{ name: 'shiloh_staff_session', value: SESSION_TOKEN, url: origin, httpOnly: true, sameSite: 'Strict' }]);
      const page = await context.newPage();

      const listResponse = await page.goto(`${origin}/calendar/team/staff-access`, { waitUntil: 'networkidle' });
      assert.equal(listResponse.status(), 200);
      assert.equal(await page.getByRole('heading', { name: 'Staff access', exact: true }).isVisible(), true);
      assert.equal(await page.getByText('Naomi', { exact: true }).isVisible(), true);
      assert.equal(await page.getByText('Synthetic practitioner', { exact: true }).isVisible(), true);
      await page.getByRole('link', { name: /Jean-Pierre/ }).click();
      assert.equal(await page.getByRole('heading', { name: 'Jean-Pierre', exact: true }).isVisible(), true);
      assert.equal(await page.locator('[data-access-toggle][role="switch"]').count(), people.find(person => person.id === 42).toggles.length);
      assert.equal(await page.getByRole('switch', { name: 'Manage Reception booking requests', exact: true }).getAttribute('aria-checked'), 'true');
      assert.equal(await page.getByRole('button', { name: 'Save changes', exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('link', { name: 'Open device setup', exact: true }).isVisible(), true);
      await page.locator('details.access-group > summary').filter({ hasText: /^Clinic reports & finance/ }).click();
      assert.equal(await page.getByText('Issue permitted payment refunds', { exact: true }).isVisible(), true);
      await page.screenshot({ path: path.join(OUT_DIR, viewport.name+'-administrator-access.png'), fullPage: true });
      const refundSwitch = page.getByRole('switch', { name: 'Issue permitted payment refunds', exact: true });
      await refundSwitch.click();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByText('Access changes saved.', { exact: true }).waitFor();
      assert.equal(people.find(person => person.id === 42).toggles.find(toggle => toggle.key === 'payment:refund').on, false);
      assert.equal(people.find(person => person.id === 42).toggles.find(toggle => toggle.key === 'appointment:create').on, true);
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('details.access-group > summary').filter({ hasText: /^Clinic reports & finance/ }).click();
      assert.equal(await refundSwitch.getAttribute('aria-checked'), 'false');
      await page.goto(`${origin}/calendar/team/staff-access/43`, { waitUntil: 'networkidle' });
      const receptionSwitch = page.getByRole('switch', { name: 'Manage Reception booking requests', exact: true });
      await receptionSwitch.click();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByText('Access changes saved.', { exact: true }).waitFor();
      assert.equal(people.find(person => person.id === 43).toggles.find(toggle => toggle.key === 'booking_requests:manage').on, false);
      await page.screenshot({ path: path.join(OUT_DIR, viewport.name+'-reception-access.png'), fullPage: true });

      const detailResponse = await page.goto(`${origin}/calendar/team/staff-access/31`, { waitUntil: 'networkidle' });
      assert.equal(detailResponse.status(), 200);
      assert.equal(await page.getByRole('heading', { name: 'Synthetic practitioner', exact: true }).isVisible(), true);
      const summary = page.getByText('Advanced details', { exact: true });
      const device = page.getByRole('link', { name: 'Open device setup', exact: true });
      const before = JSON.stringify(people);
      const writesBefore = toggleWrites;
      for (const width of viewport.name === 'phone' ? [320, 360, 390] : [1440]) {
        await page.setViewportSize({ width, height: viewport.height });
        await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
        assert.equal(await summary.count(), 1);
        assert.equal(await device.isVisible(), true);
        assert.equal(await device.getAttribute('href'), '/calendar/team/workspace-access/31');
        for (const label of ['Current enabled access', 'Additional protected access', 'Protected boundaries']) {
          assert.equal(await page.getByText(label, { exact: true }).isVisible(), false);
        }
        await summary.focus();
        for (const state of ['closed', 'open']) {
          if (state === 'open') await summary.press('Enter');
          assert.equal(await summary.evaluate(el => el.parentElement.open), state === 'open');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.screenshot({ path: path.join(OUT_DIR, width+'-'+state+'.png'), fullPage: true });
        }
        for (const label of ['Current enabled access', 'Additional protected access', 'Protected boundaries']) {
          assert.equal(await page.getByText(label, { exact: true }).isVisible(), true);
        }
        await summary.press('Space');
        assert.equal(await summary.evaluate(el => el.parentElement.open), false);
      }
      await device.click();
      assert.equal(page.url(), origin+'/calendar/team/workspace-access/31');
      await page.getByRole('heading', { name: 'Staff sign-in', exact: true }).waitFor();
      await page.goto(origin+'/calendar/team/staff-access/31', { waitUntil: 'networkidle' });
      assert.equal(JSON.stringify(people), before);
      assert.equal(toggleWrites, writesBefore);
      await summary.click();

      assert.equal(await page.getByText('Cannot change Clinic Hours.', { exact: true }).isVisible(), true);
      assert.equal(await page.getByText('Cannot edit, cancel, reassign or delete another practitioner’s appointments.', { exact: true }).isVisible(), true);
      const switches = page.locator('[data-access-toggle][role="switch"]');
      assert.equal(await switches.count(), 14);
      for (let i = 0; i < await switches.count(); i += 1) assert.equal(await switches.nth(i).getAttribute('aria-checked'), 'true');

      const geometry = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        targets: [...document.querySelectorAll('.detail-card button,.detail-card a,.topbar a')]
          .filter(node => node.getClientRects().length > 0)
          .map(node => ({ label: node.textContent.trim(), width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })),
      }));
      assert.ok(geometry.documentWidth <= geometry.viewportWidth + 1, `${viewport.name} has horizontal overflow`);
      if (viewport.name === 'phone') {
        assert.deepEqual(geometry.targets.filter(target => target.height < 43 || target.width < 43), [], `Phone Staff access targets must retain 44px touch size: ${JSON.stringify(geometry.targets)}`);
      }

      const accessibility = await new AxeBuilder({ page })
        .include('[data-access-person]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      const serious = accessibility.violations.filter(item => ['serious', 'critical'].includes(item.impact));
      assert.deepEqual(serious, [], `${viewport.name} accessibility violations: ${JSON.stringify(serious)}`);

      const invalidCsrf = await page.evaluate(async () => (await fetch('/calendar/team/staff-access/31/changes', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changes: [{ key: 'client:manage', on: false }] }) })).status);
      assert.equal(invalidCsrf, 403);
      await page.locator('details.access-group > summary').filter({ hasText: /^Clients/ }).click();
      const clientSwitch = page.getByRole('switch', { name: /Add, edit and archive clients/i });
      let accessPosts = 0;
      page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/staff-access/31/changes')) accessPosts += 1; });
      await clientSwitch.click();
      assert.equal(await clientSwitch.getAttribute('aria-checked'), 'false');
      assert.equal(accessPosts, 0, 'switches stage changes without a write');
      assert.equal(await page.getByRole('button', { name: 'Save changes', exact: true }).isEnabled(), true);
      await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
      assert.equal(await clientSwitch.getAttribute('aria-checked'), 'true');
      assert.equal(accessPosts, 0, 'discard must not write');
      await clientSwitch.focus();
      await page.keyboard.press('Space');
      const mutation = page.waitForResponse(response => response.url().endsWith('/calendar/team/staff-access/31/changes') && response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      const mutationResponse = await mutation;
      assert.equal(mutationResponse.status(), 200);
      await page.getByText('Access changes saved.', { exact: true }).waitFor();
      assert.equal(await clientSwitch.getAttribute('aria-checked'), 'false');
      assert.equal(await clientSwitch.getByText('Off', { exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('button', { name: 'Save changes', exact: true }).isDisabled(), true);
      assert.equal(accessPosts, 1);
      // A rejected save keeps the staged choice visible and retryable, without changing saved access.
      await page.route('**/staff-access/31/changes', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Access changed. Reload before saving.' }) }));
      await clientSwitch.click();
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByText('Access changed. Reload before saving. Your changes have not been saved.', { exact: true }).waitFor();
      assert.equal(await clientSwitch.getAttribute('aria-checked'), 'true');
      assert.equal(await page.getByRole('button', { name: 'Save changes', exact: true }).isEnabled(), true);
      await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
      assert.equal(await clientSwitch.getAttribute('aria-checked'), 'false');
      await page.unroute('**/staff-access/31/changes');

      const forbidden = await page.evaluate(async () => {
        const csrfResponse = await fetch('/calendar/staff-auth/csrf', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
        const { csrfToken } = await csrfResponse.json();
        const response = await fetch('/calendar/team/staff-access/31/toggle', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-shiloh-csrf-token': csrfToken },
          body: JSON.stringify({ expectedRevision: document.querySelector('[data-access-person]').dataset.accessRevision, requestId: 'staffaccess_forbidden_123', toggle: 'schedule:manage', on: true }),
        });
        return { status: response.status, body: await response.json() };
      });
      assert.equal(forbidden.status, 400);
      assert.equal(forbidden.body.code, 'STAFF_ACCESS_TOGGLE_UNSUPPORTED');

      const file = `${viewport.name}-staff-access.png`;
      const filePath = path.join(OUT_DIR, file);
      await page.screenshot({ path: filePath, fullPage: true });
      evidence.push({ file, width: viewport.width, height: viewport.height, sha256: sha256(filePath), noHorizontalOverflow: true, accessibilitySeriousOrCritical: 0, protectedCrossStaffBoundaryVisible: true });
      await context.close();
    }

    assert.equal(toggleWrites, 6, 'only the two permitted UI toggle writes may reach the profile service');
    const exactHead = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({
      exactHead,
      authenticated: true,
      syntheticDataOnly: true,
      productionReads: 0,
      productionMutations: 0,
      providerWrites: 0,
      staffAccessProfiles: ['Clinic team', 'Own workspace'],
      marietjieCalendarMutationScope: 'own_appointments',
      marietjieServiceMutationScope: 'own_services',
      clinicHoursMutationAllowedForMarietjie: false,
      crossStaffAppointmentMutationAllowedForMarietjie: false,
      desktopPhoneEvidence: evidence,
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    if (server.listening) server.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
