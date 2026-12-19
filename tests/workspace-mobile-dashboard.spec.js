const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const path = require('node:path');
const { dashboardModel } = require('../stories/fixtures/workspaceBrowserReview');
const { dashboardDepositsModel } = require('../stories/fixtures/workspaceDashboardDeposits');
const { renderDashboardPage, dashboardClientScript, depositQueueClientScript } = require('../src/presentation/workspaceDashboardUx');

async function assets(page) {
  await page.route('**/calendar/pwa/icon-192.png*', route => route.fulfill({ path: path.resolve('public/assets/pwa/shiloh-pwa-192.png') }));
  await page.route('**/calendar/workspace/navigation', route => route.fulfill({ json: {} }));
}

for (const width of [320, 390, 500, 700, 701, 1440]) {
  test(`phone dashboard reaches Today and attention without losing actions at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await assets(page);
    const writes = [];
    page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
    await page.goto('/iframe.html?id=workspace-browser-review--today-counts&viewMode=story', { waitUntil: 'networkidle' });
    await expect.poll(() => page.frames().some(frame => frame.url().includes('/dashboard-') || frame.url().endsWith('/dashboard.html'))).toBe(true);
    const fixture = page.frames().find(frame => frame.url().includes('/dashboard-') || frame.url().endsWith('/dashboard.html'));
    expect(fixture).toBeTruthy();
    await page.goto(fixture.url(), { waitUntil: 'networkidle' });
    const today = page.locator('[data-dashboard-today]');
    const attention = page.locator('[data-dashboard-attention-panel]');
    const jump = page.locator('.topbar').getByRole('link', { name: /Needs attention/ });
    if (width <= 700) {
      await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible();
      expect((await today.boundingBox()).y).toBeLessThan(130);
      expect((await today.boundingBox()).y).toBeLessThan((await attention.boundingBox()).y);
      await expect(jump).toBeVisible();
      await expect(jump).toContainText('3');
      expect((await jump.boundingBox()).height).toBeGreaterThanOrEqual(44);
      for (let repeat = 0; repeat < 2; repeat++) {
        await jump.click();
        await expect(attention).toBeFocused();
        expect((await attention.boundingBox()).y).toBeGreaterThanOrEqual(0);
        await attention.getByRole('link', { name: 'Back to Today' }).click();
        await expect(today).toBeFocused();
      }
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page).toHaveURL(/#dashboard-today$/);
      expect((await today.boundingBox()).y).toBeGreaterThanOrEqual(0);
      expect((await today.boundingBox()).y).toBeLessThan(130);
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(jump).toBeVisible();
      await expect(page.locator('.topbar .brand p')).not.toBeVisible();
    } else {
      await expect(jump).not.toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Welcome, Synthetic Reviewer' })).toBeVisible();
    }
    await expect(today).toContainText('1 appointment');
    await expect(today.locator('.day-summary')).not.toContainText('pending requests');
    await expect(today.locator('.day-summary')).not.toContainText('holiday');
    await expect(attention.locator('[data-dashboard-planning-request]')).toHaveCount(2);
    await expect(attention.getByRole('link', { name: 'Set holiday hours' })).toHaveAttribute('href', '/calendar/clinic-hours');
    await expect(today.getByRole('link', { name: 'Open calendar', exact: true })).toHaveAttribute('href', /date=2026-10-14/);
    for (const control of await today.locator(width <= 700 ? 'a,button' : 'button').all()) expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const axe = await new AxeBuilder({ page }).include('.workspace-main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(axe.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`dashboard-${width}.png`) });
    expect(writes).toEqual([]);
  });
}

for (const state of ['busy', 'empty', 'loading', 'unavailable', 'practitioner', 'next-day']) {
  test(`compact dashboard preserves ${state} state and recovery at 390px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await assets(page);
    const model = state === 'busy' ? dashboardDepositsModel('busy') : dashboardModel();
    if (['empty', 'loading', 'unavailable'].includes(state)) {
      Object.assign(model, { appointments: [], teamGroups: [], planningRequests: [], holidayDecisions: [], recentActivity: [] });
      if (state !== 'empty') model.depositQueue = { [state]: true };
    }
    if (state === 'practitioner') model.mode = 'practitioner';
    if (state === 'next-day') model.requestedDateKey = '2026-10-13';
    const html = renderDashboardPage(model).replace(/<script\b[^>]*src="[^"]+"><\/script>/g, '')
      .replace('</body>', `<script>${dashboardClientScript()}${depositQueueClientScript()}</script></body>`);
    await page.route('**/__mobile-dashboard', route => route.fulfill({ contentType: 'text/html', body: html }));
    let writes = 0;
    await page.route('**/calendar/staff-auth/csrf', route => { writes++; return route.fulfill({ json: { csrfToken: 'synthetic-only' } }); });
    await page.goto('/__mobile-dashboard', { waitUntil: 'networkidle' });
    const today = page.locator('[data-dashboard-today]');
    expect((await today.boundingBox()).y).toBeLessThan(130);
    if (state === 'practitioner') await expect(today.getByRole('heading', { name: 'Today’s appointments', exact: true })).toBeVisible();
    if (state === 'next-day') await expect(today.getByText('Next operational day', { exact: true })).toBeVisible();
    if (state === 'empty') {
      await expect(today).toContainText('No appointments are scheduled');
      await expect(page.locator('.topbar a')).toHaveCount(0);await expect(page.getByRole('link',{name:'Review unfinished visits',exact:true})).toBeVisible();
    }
    if (state === 'busy') {
      const deposits = page.locator('[data-dashboard-deposits]');
      await expect(deposits.locator('[data-deposit-account]')).toHaveCount(2);
      await expect(today.locator('[data-dashboard-appointment]')).toHaveCount(12);
      const t = await today.boundingBox(), d = await deposits.boundingBox();
      const unfinished=await page.locator('[data-dashboard-carryover-panel]').boundingBox();expect(unfinished.y).toBeGreaterThan(t.y+t.height);expect(d.y-unfinished.y-unfinished.height).toBeCloseTo(12,0);
      const finalize = today.locator('[data-dashboard-finalize="completed"]').first();
      for (let repeat = 0; repeat < 2; repeat++) {
        await finalize.click();
        await page.getByRole('button', { name: 'Close payment window', exact: true }).click();
        await expect(finalize).toBeFocused();
      }
      await finalize.click();
      await page.keyboard.press('Escape');
      await expect(finalize).toBeFocused();
    }
    if (['loading', 'unavailable'].includes(state)) {
      const content = page.locator('[data-deposits-content]');
      await expect(content).toContainText(state === 'loading' ? 'Checking current deposits' : 'temporarily unavailable');
      await page.locator('[data-deposits-review] summary').click();
      let release;
      await page.route('**/calendar/workspace/deposits', async route => { await new Promise(resolve => { release = resolve; }); return route.fulfill({ status: 503, body: 'Synthetic unavailable' }); });
      await page.getByRole('button', { name: 'Refresh deposits' }).click();
      await expect(content).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByRole('button', { name: 'Refresh deposits' })).toBeDisabled();
      await expect.poll(() => Boolean(release)).toBe(true);
      release();
      await expect(page.locator('[data-deposits-status]')).toContainText('Could not refresh deposits');await expect(content).toContainText(state === 'loading' ? 'Checking current deposits' : 'temporarily unavailable');
      await expect(page.getByRole('button', { name: 'Refresh deposits' })).toBeEnabled();
    }
    expect(writes).toBe(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`dashboard-${state}.png`) });
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
}

for(const [width,scale] of [[320,1],[360,1.35],[390,1],[1440,1]]){
  test(`Dashboard jumps keep the menu clear at ${width} and ${scale} text`,async({page},info)=>{
    await page.setViewportSize({width,height:820});
    await assets(page);
    const html=renderDashboardPage(dashboardDepositsModel('busy')).replace(/<script\b[^>]*src="[^"]+"><\/script>/g,'')
      .replace('</body>',`<script>${dashboardClientScript()}</script></body>`);
    await page.route('**/__recovery-layout',route=>route.fulfill({contentType:'text/html',body:html}));
    await page.goto('/__recovery-layout');
    await page.addStyleTag({content:`html{font-size:${scale*100}%}`});
    const attention=page.locator('[data-dashboard-attention-panel]');
    if(width<=700){
      const menu=page.locator('.workspace-menu-toggle');
      await page.locator('.topbar .dashboard-phone-jump').click();
      await expect(attention).toBeFocused();
      const bar=await page.locator('.topbar').boundingBox();
      const toggle=await menu.boundingBox();
      expect((await attention.boundingBox()).y).toBeGreaterThanOrEqual(toggle.y+toggle.height);
      expect((await attention.boundingBox()).y).toBeGreaterThanOrEqual(bar.y+bar.height-1);
      await page.screenshot({path:info.outputPath('attention.png')});
      await attention.getByRole('link',{name:'Back to Today'}).click();
      await expect(page.locator('[data-dashboard-today]')).toBeFocused();
      for(const key of ['carryover-panel','deposits','activity-panel']){
        const section=page.locator('[data-dashboard-'+key+']');
        await section.evaluate(el=>el.scrollIntoView({block:'start'}));
        expect((await section.boundingBox()).y).toBeGreaterThanOrEqual(toggle.y+toggle.height);
        await page.screenshot({path:info.outputPath(key+'.png')});
      }
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(await page.locator('.panel-head,.button,.summary-pill,.status-pill').evaluateAll(nodes=>nodes.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className))).toEqual([]);
    await page.screenshot({path:info.outputPath('layout.png')});
  });
}
