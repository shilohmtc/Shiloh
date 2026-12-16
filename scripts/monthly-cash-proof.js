const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { renderDashboardPage } = require('../src/presentation/workspaceDashboardUx');
const {
  renderReportsPage,
  reportSectionsClientScript,
} = require('../src/presentation/workspaceReportsUx');
const { resolvePeriod } = require('../src/services/workspaceReports');
const { summarizeFinancials } = require('../src/domain/workspaceFinancialReports');
const { summarizeExpenses } = require('../src/domain/workspaceFinancialRecords');
const today = '2026-12-15';
function reports(preset) {
  const period = resolvePeriod({ preset, now: new Date(today + 'T08:00Z') });
  const receipt = {
    id: 1,
    entry_type: 'payment',
    created_at: today + 'T06:00Z',
    method: 'card_machine',
    amount: 650,
    appointment_id: 1,
  };
  const financial = summarizeFinancials({
    period,
    receipts: [
      { ...receipt, id: 3, created_at: '2026-11-09T09:00Z', amount: 400 },
      receipt,
      { ...receipt, id: 2, amount: 50, entry_type: 'refund' },
    ],
  });
  Object.assign(financial, {
    period,
    vouchers: {},
    openVisits: { days: 2, visits: 5, unknown: 8, closed: 4 },
    giftVoucherApplications: [],
    treatmentCredits: [],
    priorPayments: [],
    records: { ...summarizeExpenses([]), today, closes: [] },
  });
  return renderReportsPage({
    authority: { displayName: 'Synthetic owner', reportScope: 'all_business' },
    period,
    financial,
  });
}
async function main() {
  const dashboard = renderDashboardPage(
    {
      requestedDateKey: today,
      operationalDateKey: today,
      generatedAt: today + 'T00:00:00Z',
      displayName: 'Synthetic lead',
      mode: 'owner_overview',
      calendar: { timeline: { staff: [] } },
      appointments: [],
      carryOver: [],
      recentActivity: [],
      awaitingFinalization: [],
    },
    { navigation: { reportsHref: '/calendar/reports' } },
  );
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    for (const width of [320, 360, 390, 1360]) {
      const context = await browser.newContext({ viewport: { width, height: 920 } });
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== 'https://synthetic.invalid' || req.method() !== 'GET') {
          errors.push('Unexpected request');
          return route.abort();
        }
        const html = (body) => route.fulfill({ body, contentType: 'text/html' });
        const js = (body) => route.fulfill({ body, contentType: 'application/javascript' });
        switch (url.pathname) {
          case '/calendar/pwa/icon-192.png':
            return route.fulfill({
              path: 'public/assets/brand/shiloh-mark-192.png',
              contentType: 'image/png',
            });
          case '/calendar/workspace':
            return html(dashboard);
          case '/calendar/workspace/nav.js':
            return js(
              require('../src/presentation/workspaceShell').workspaceNavigationClientScript(),
            );
          case '/calendar/workspace/navigation':
            return route.fulfill({ json: {} });
          case '/calendar/reports':
            return html(reports(url.searchParams.get('range')));
          case '/calendar/reports/sections.js':
            return js(reportSectionsClientScript());
          default:
            return js('');
        }
      });
      await page.goto('https://synthetic.invalid/calendar/workspace');
      if (width <= 700)
        await page.getByRole('button', { name: 'Open Shiloh Workspace navigation' }).click();
      const link = page.getByRole('link', { name: 'Clinic reports', exact: true });
      if (!(await link.isVisible()))
        await page.getByRole('button', { name: 'More', exact: true }).click();
      await link.click();
      await page.getByText('This month', { exact: true }).first().click();
      if (width <= 700) {
        if (width === 360) await page.addStyleTag({ content: 'html{font-size:150%}' });
        await page
          .locator('.financial-note')
          .first()
          .evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 18));
        await page.waitForFunction(
          () => document.querySelector('.topbar h1').getBoundingClientRect().top === 0,
        );
        const header = page.locator('.topbar h1');
        assert.ok(
          await header.evaluate(
            (el) =>
              document.elementFromPoint(42, 24).closest('.workspace-menu-toggle') &&
              document.elementFromPoint(59, 24).closest('h1') === el,
          ),
        );
        if (process.env.PROOF_DIR)
          await page.screenshot({ path: process.env.PROOF_DIR + '/summary-' + width + '.png' });
      }
      const panel = page.locator('#monthly-cash');
      await panel.locator('summary').click();
      await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await panel.getByText(/2.5 visits per documented/).waitFor();
      if (process.env.PROOF_DIR)
        await page.screenshot({ path: process.env.PROOF_DIR + '/trend-' + width + '.png' });
      for (const [i, value] of ['300', '100', '200', '10', '50'].entries())
        await panel.locator('input').nth(i).fill(value);
      assert.match(await panel.locator('output').innerText(), /130[.,]00 above plan/);
      await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width <= 700) {
        const heading = await page.locator('.topbar h1').evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().toJSON();
        });
        const menu = await page
          .getByRole('button', { name: 'Open Shiloh Workspace navigation' })
          .boundingBox();
        assert.ok(
          heading.x >= menu.x + menu.width && heading.y >= 0 && heading.y < 80,
          JSON.stringify({ heading, menu }),
        );
      }
      if (process.env.PROOF_DIR)
        await page.screenshot({ path: process.env.PROOF_DIR + '/cash-' + width + '.png' });
      const axe = await new AxeBuilder({ page })
        .include('#monthly-cash')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      assert.deepEqual(
        axe.violations.map((v) => v.id),
        [],
      );
      await panel.getByText('Clear estimate').click();
      assert.match(await panel.locator('output').innerText(), /incomplete/);
      await panel.locator('a[href="#financial-expenses"]').click();
      await page.waitForFunction(() => document.querySelector('#financial-expenses').open);
      if (width <= 700)
        await page.waitForFunction(
          () =>
            document.querySelector('#financial-expenses>summary').getBoundingClientRect().top >=
            document.querySelector('.jump-row').getBoundingClientRect().bottom + 2,
        );
      assert.deepEqual(errors, []);
      await context.close();
      console.log(width, 'passed');
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
