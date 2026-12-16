const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { renderClinicHoursPage, clinicHoursClientScript, clinicHoursTabsClientScript, assistantExceptionClientScript } = require('../src/presentation/workspaceClinicHoursUx');

for (const width of [390, 1440]) test(`holiday planning and existing override editor at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.goto('/iframe.html?id=workspace-holiday-planning--upcoming&viewMode=story&view=holidays', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
  await page.addScriptTag({ content: clinicHoursClientScript() + clinicHoursTabsClientScript() + assistantExceptionClientScript() });
  await expect(page.locator('.view-tab-count')).toHaveText('1');
  await expect(page.locator('#holiday-2026-12-16')).toContainText('Needs attention');
  for (const date of ['2026-12-24', '2026-12-25', '2027-03-21', '2027-03-22']) {
    await expect(page.locator('#holiday-'+date)).toBeVisible();
    await expect(page.locator('#holiday-'+date)).not.toHaveAttribute('open', '');
  }
  await expect(page.locator('#holiday-2026-12-10')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const axe = await new AxeBuilder({ page }).include('#special-dates').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.filter(v => ['serious', 'critical'].includes(v.impact))).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath(`holiday-planning-${width}.png`), fullPage: true });
  await page.locator('[data-holiday-period-tab="upcoming"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-holiday-period-tab="history"]')).toBeFocused();
  await expect(page.locator('#holiday-2026-12-10')).toBeVisible();
  await expect(page.locator('#holiday-2026-12-16')).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath(`holiday-history-${width}.png`), fullPage: true });
  await page.keyboard.press('Home');
  await page.locator('#holiday-2026-12-25 > summary').click();
  await page.locator('#holiday-2027-03-21 > summary').click();
  await expect(page.locator('#holiday-2027-03-21 [data-holiday-form]')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath(`holiday-decisions-expanded-${width}.png`), fullPage: true });
  const saved = page.locator('#holiday-2026-12-25 [data-holiday-form="clinic"]');
  await expect(saved.locator('[data-holiday-type]')).toHaveValue('open');
  await expect(saved.locator('[data-holiday-start]')).toHaveValue('09:00');
  await expect(saved.locator('[data-holiday-end]')).toHaveValue('12:00');
  // Inspect editor only: never submit a booking or saved-hours mutation.
});

test('a link to a later holiday opens and selects the existing editor', async ({ page }) => {
  await page.goto('/iframe.html?id=workspace-holiday-planning--upcoming&viewMode=story&date=2027-03-22', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
  await page.addScriptTag({ content: clinicHoursTabsClientScript() + clinicHoursClientScript() + assistantExceptionClientScript() });
  await expect(page.locator('#holiday-2027-03-22')).toHaveAttribute('open', '');
  await expect(page.locator('#holiday-2027-03-22 [data-holiday-type]').first()).toBeFocused();
  await expect(page.locator('[data-hours-tab="holidays"]')).toHaveAttribute('aria-selected', 'true');
});

test('later dates can be read and expanded without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.route('**/*', route => route.abort());
  await page.route('https://synthetic.shiloh.test/hours', route => route.fulfill({ contentType: 'text/html', body: renderClinicHoursPage({ today: '2026-12-15', days: [], holidays: [{ exceptionDate: '2027-03-22', holidayName: 'Synthetic later holiday', decisionNeeded: true }] }) }));
  await page.goto('https://synthetic.shiloh.test/hours');
  await expect(page.locator('#special-dates')).toContainText('Undecided public holidays remain unavailable');
  await expect(page.locator('#holiday-2027-03-22 [data-holiday-form]').first()).toBeHidden();
  await page.locator('#holiday-2027-03-22 > summary').click();
  await expect(page.locator('#holiday-2027-03-22')).toBeVisible();
  await context.close();
});


test('links to saved decisions and Sundays open their date editors without changing a decision', async ({ page }) => {
  for (const [date, group] of [['2026-12-25', 'upcoming'], ['2027-03-21', 'upcoming'], ['2026-12-10', 'history']]) {
    await page.goto(`/iframe.html?id=workspace-holiday-planning--upcoming&viewMode=story&date=${date}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
    await page.addScriptTag({ content: clinicHoursTabsClientScript() + clinicHoursClientScript() + assistantExceptionClientScript() });
    await expect(page.locator(`[data-holiday-period-tab="${group}"]`)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#holiday-'+date)).toHaveAttribute('open', '');
    await expect(page.locator('#holiday-'+date)).toBeVisible();
    if (date === '2027-03-21') await expect(page.locator('#holiday-'+date+' [data-holiday-form]')).toHaveCount(0);
  }
});


for (const width of [390, 820, 1440]) test(`proclaimed election holiday can be selected in the existing editor at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.goto('/iframe.html?id=workspace-holiday-planning--election-day&viewMode=story&date=2026-11-04', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
  await page.addScriptTag({ content: clinicHoursTabsClientScript() + clinicHoursClientScript() + assistantExceptionClientScript() });
  await expect(page.locator('#holiday-2026-11-04')).toContainText('Local Government Election Day');
  await expect(page.locator('#holiday-2026-11-04')).toContainText('Needs attention');
  await expect(page.locator('#holiday-2026-11-04 [data-holiday-type]').first()).toBeFocused();
  await expect(page.locator('.view-tab-count')).toHaveText('1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const axe = await new AxeBuilder({ page }).include('#special-dates').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.filter(v => ['serious', 'critical'].includes(v.impact))).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath(`election-holiday-${width}.png`), fullPage: true });
  if (width === 820) {
    const nav = await page.locator('.workspace-nav').boundingBox();
    const heading = await page.getByRole('heading', { name: 'Clinic & booking hours', exact: true }).boundingBox();
    expect(heading.y).toBeLessThan(180);
    expect(nav.x + nav.width).toBeLessThanOrEqual(heading.x);
    const accountControls = page.locator('.workspace-account .workspace-account-signout:visible');
    await expect(accountControls).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    for (const control of await accountControls.all()) {
      const bounds = await control.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(nav.x);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(nav.x + nav.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(1000);
    }
  }
  // Synthetic UI inspection only: do not save clinic decisions.
});


for (const width of [390, 1440]) test(`weekly hours omit Sunday and retain six-day save payload at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.route('**/calendar/pwa/icon-192.png*', route => route.fulfill({ path: require('node:path').join(__dirname, '../public/assets/brand/shiloh-mark-192.png') }));
  const saved = [];
  await page.route('**/calendar/staff-auth/csrf', route => route.fulfill({ json: { csrfToken: 'synthetic-csrf' } }));
  await page.route(/\/calendar\/clinic-hours(?:\/assistant)?$/, async route => {
    saved.push({ url: route.request().url(), body: route.request().postDataJSON(), token: route.request().headers()['x-shiloh-csrf-token'] });
    await route.fulfill({ json: { revision: 'synthetic-next' } });
  });
  await page.goto('/iframe.html?id=workspace-production-surfaces--clinic-and-assistant-hours&viewMode=story', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
  await page.addScriptTag({ content: clinicHoursTabsClientScript() + clinicHoursClientScript() + assistantExceptionClientScript() });
  for (const kind of ['clinic', 'assistant']) {
    await page.locator('[data-hours-tab="'+kind+'"]').click();
    const form = page.locator('[data-hours-form="'+kind+'"]');
    await expect(form.locator('[data-open]')).toHaveCount(6);
    await expect(form.locator('[data-'+kind+'-day="0"]')).toHaveCount(0);
    await form.getByLabel('Monday status').selectOption('closed');
    await expect(form.getByLabel('Monday opening time')).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath(`weekly-${kind}-${width}.png`), fullPage: true });
    await form.locator('[type="submit"]').click();
    await expect(form.locator('[data-hours-status]')).toContainText('saved');
  }
  expect(saved).toHaveLength(2);
  for (const request of saved) {
    expect(request.token).toBe('synthetic-csrf');
    expect(request.body.days.map(x => x.dayOfWeek)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(request.body.days[0]).toEqual({ dayOfWeek: 1, open: false, startsLocal: null, endsLocal: null });
  }
});

test('per-date saves preserve other edits, use the existing endpoints and retain values on refusal', async ({ page }) => {
  const requests = []; let refuse = true;
  await page.route('**/calendar/staff-auth/csrf', route => route.fulfill({ json: { csrfToken: 'synthetic-csrf' } }));
  await page.route(/\/calendar\/clinic-hours\/(?:assistant-)?exceptions$/, async route => {
    requests.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await route.fulfill({ status: refuse ? 400 : 200, json: refuse ? { error: 'Synthetic hours refusal' } : { ok: true } });
  });
  await page.goto('/iframe.html?id=workspace-holiday-planning--upcoming&viewMode=story&view=holidays', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Clinic & booking hours', exact: true })).toBeVisible();
  await page.addScriptTag({ content: clinicHoursTabsClientScript() + clinicHoursClientScript() + assistantExceptionClientScript() });
  await expect(page.locator('[data-assistant-special-form]')).toBeHidden();
  await expect(page.locator('.other-date [data-assistant-special-form]')).toHaveCount(1);
  const row = page.locator('#holiday-2026-12-16'), clinic = row.locator('[data-holiday-form="clinic"]');
  await expect(clinic.locator('[data-holiday-save]')).toBeDisabled();
  await expect(clinic.locator('[data-holiday-start]')).toHaveValue('');
  await expect(clinic.locator('[data-holiday-end]')).toHaveValue('');
  await row.locator(':scope > summary').click();
  await page.locator('#holiday-2026-12-25 > summary').click();
  const other = page.locator('#holiday-2026-12-25 [data-holiday-start]').first();
  await other.fill('10:15');
  await page.locator('[data-holiday-period-tab="history"]').click();
  await page.locator('[data-holiday-period-tab="upcoming"]').click();
  await expect(other).toHaveValue('10:15');
  await clinic.locator('[data-holiday-type]').selectOption('open');
  await clinic.locator('[data-holiday-start]').fill('09:00');
  await clinic.locator('[data-holiday-end]').fill('13:00');
  await clinic.evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await expect(clinic.locator('[data-holiday-status]')).toHaveClass(/error/);
  expect(requests).toHaveLength(1);
  await expect(clinic.locator('[data-holiday-start]')).toHaveValue('09:00');
  await expect(page.locator('.view-tab-count')).toHaveText('1');
  refuse = false;
  await clinic.locator('[data-holiday-save]').click();
  await expect(clinic.locator('[data-holiday-status]')).toHaveText('Saved.');
  await expect(page.locator('.view-tab-count')).toHaveCount(0);
  await expect(other).toHaveValue('10:15');
  await expect(page.locator('#holiday-2026-12-25 [data-holiday-status]').first()).toHaveText('Not saved');
  await row.locator('.holiday-online > summary').click();
  const online = row.locator('[data-holiday-form="assistant"]');
  await online.locator('[data-holiday-type]').selectOption('closed');
  await expect(online.locator('[data-holiday-start]')).toBeDisabled();
  await online.locator('[data-holiday-save]').click();
  await expect(online.locator('[data-holiday-status]')).toHaveText('Saved.');
  expect(requests).toHaveLength(3);
  expect(requests[1].body).toEqual({ exceptionDate: '2026-12-16', exceptionType: 'open', startsLocal: '09:00', endsLocal: '13:00' });
  expect(requests[2].url).toMatch(/assistant-exceptions$/);
  expect(requests[2].body).toEqual({ exceptionDate: '2026-12-16', exceptionType: 'closed', startsLocal: null, endsLocal: null });
});

for (const story of ['empty', 'read-only']) test(`holiday ${story} controls`, async ({page}) => {
  await page.goto('/iframe.html?id=workspace-holiday-planning--'+story+'&viewMode=story&view=holidays');
  await expect(page.locator('#special-dates')).toBeAttached();
  await page.addScriptTag({content:clinicHoursTabsClientScript()});
  if(story === 'empty') {
    await expect(page.locator('[data-holiday-period="upcoming"]')).toContainText('No upcoming');
    await page.getByRole('button',{name:'Add special date',exact:true}).click();
    await expect(page.locator('[data-special-date]')).toBeFocused();
    await page.getByRole('button',{name:'Close special date',exact:true}).click();
    await expect(page.locator('[data-special-date]')).toBeHidden();
  } else {
    await expect(page.locator('[data-holiday-form]')).toHaveCount(0);
    await expect(page.locator('[data-add-special-date]')).toHaveCount(0);
  }
});

for (const [width,scale] of [[320,1],[360,1.35],[390,1],[390,2],[1440,1]]) {
  test(`Clinic tabs and Staff profiles clear Workspace navigation at ${width} and ${scale} text`,async({page},info)=>{
    await page.setViewportSize({width,height:780});
    const days=Array.from({length:6},(_,i)=>({dayOfWeek:i+1,name:'Day '+(i+1),open:true,startsLocal:'08:00',endsLocal:'17:00'}));
    const holidays=Array.from({length:12},(_,i)=>({exceptionDate:'2026-12-'+(16+i),holidayName:'Synthetic holiday '+(i+1),decisionNeeded:true}));
    const people=Array.from({length:9},(_,i)=>({id:i+1,displayName:'Staff member '+(i+1),businessRole:'practitioner',active:true,editable:true}));
    const staff=require('../src/presentation/workspaceStaffAccessProfilesUx').renderStaffAccessPage({people});
    const hours=renderClinicHoursPage({today:'2026-12-15',days,holidays});
    const nav=require('../src/presentation/workspaceShell').workspaceNavigationClientScript();
    const writes=[];
    await page.route('**/*',route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(request.method()!=='GET'){writes.push(path);return route.abort();}
      if(path==='/calendar/workspace/nav.js')return route.fulfill({contentType:'application/javascript',body:nav});
      if(path==='/calendar/workspace/navigation')return route.fulfill({json:{}});
      if(path==='/calendar/clinic-hours/client.js')return route.fulfill({contentType:'application/javascript',body:clinicHoursTabsClientScript()});
      if(path==='/calendar/clinic-hours'||path==='/calendar/team/staff-access')return route.fulfill({contentType:'text/html',body:path.endsWith('hours')?hours:staff});
      if(path.includes('icon-192'))return route.fulfill({path:require('node:path').resolve('public/assets/pwa/shiloh-pwa-192.png')});
      return route.abort();
    });
    const open=async path=>{
      await page.goto('https://synthetic.shiloh.test/calendar/'+path);
      await page.addStyleTag({content:`html{font-size:${scale*100}%}`});
    };
    await open('clinic-hours');
    const toggle=page.locator('.workspace-menu-toggle');
    for(const key of ['clinic','assistant','holidays']){
      const tab=page.locator('[data-hours-tab="'+key+'"]');
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected','true');
      await page.evaluate(()=>window.scrollTo(0,document.querySelector('.view-tabs').getBoundingClientRect().top+scrollY+90));
      const box=await page.locator('.view-tabs').boundingBox();
      if(width<=700){
        const logo=await toggle.boundingBox();
        expect(box.y).toBeGreaterThanOrEqual(logo.y+logo.height+4);
        const title=await page.locator('.brand h1').boundingBox();
        expect(title.x).toBeGreaterThanOrEqual(logo.x+logo.width+8);
        expect(box.y).toBeGreaterThanOrEqual(title.y+title.height-1);
        expect(box.y).toBeLessThan(title.height+8);
      }
      for(const button of await page.getByRole('tab').all()){
        expect(await button.evaluate(b=>b.scrollWidth<=b.clientWidth+1)).toBe(true);
        await button.click({trial:true});
      }
      await page.screenshot({path:info.outputPath(key+'.png')});
    }
    await open('team/staff-access');
    const button=await page.getByRole('link',{name:'Staff profiles',exact:true}).boundingBox();
    const card=await page.locator('.person-card').first().boundingBox();
    if(width<=700){
      expect(Math.abs(button.x-card.x)).toBeLessThan(2);
      expect(Math.abs(button.width-card.width)).toBeLessThan(2);
      expect(Math.abs(button.x+button.width/2-width/2)).toBeLessThan(2);
    }
    await page.screenshot({path:info.outputPath('staff.png')});
    if(width<=700){
      await page.evaluate(()=>window.scrollTo(0,350));
      const heading=await page.locator('.brand h1').boundingBox();
      const logo=await toggle.boundingBox();
      expect(heading.x).toBeGreaterThanOrEqual(logo.x+logo.width+8);
      expect(heading.y).toBe(0);
      await page.screenshot({path:info.outputPath('scrolled.png')});
    }
    expect(writes).toEqual([]);
  });
}
