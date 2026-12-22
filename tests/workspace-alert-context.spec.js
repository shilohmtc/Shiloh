const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {test,expect}=require('@playwright/test');
const AxeBuilder=require('@axe-core/playwright').default;
for(const width of [390,1440])test(`Workspace alert wording is readable at ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height:900});
  await page.goto('/iframe.html?id=workspace-alert-context--examples&viewMode=story');
  const surface=page.locator('.alert-examples');
  await expect(surface).toBeVisible();
  await expect(surface.locator('article')).toHaveCount(5);
  await expect(surface.locator('article').first()).toContainText('Mia Daniels requested Full Body Swedish Massage.');
  const bookingFallback=surface.locator('article').nth(1);
  await expect(bookingFallback.getByRole('heading')).toHaveText('New booking request');
  await expect(bookingFallback.locator('p')).toHaveText('Open Workspace to review.');
  await expect(surface.locator('article').last()).toContainText('Open Workspace to review updates.');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect((await new AxeBuilder({page}).include('.alert-examples').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations).toEqual([]);
  await page.screenshot({path:info.outputPath(`workspace-alert-context-${width}.png`),fullPage:true});
});

const { workspacePwaClientScript, decorateWorkspacePwaHtml } = require('../src/presentation/workspacePwa');
const { renderStaffCalendarAccessPage, workspaceWhatsAppSigninPanel } = require('../src/presentation/staffCalendarAccessUx');
const { workspaceWhatsAppPage, workspaceWhatsAppScript } = require('../src/presentation/workspaceWhatsAppUx');
const { renderDashboardPage } = require('../src/presentation/workspaceDashboardUx');

for (const status of ['pending', 'missing', 'awaiting_client_confirmation']) {
  test('expired booking alert resumes through staff sign-in for a ' + status + ' request', async ({ page }, info) => {
    await page.setViewportSize({ width:390, height:844 });
    let authenticated = false;
    const timestamp = '2026-11-30T08:00:00.000Z';
    const request = {
      appointmentId:42, requestedAt:timestamp, requestedStartsAt:timestamp, effectiveStatus:status,
      clientName:'Mia Daniels', serviceName:'Full Body Swedish Massage', staffName:'Fictional Practitioner',
    };
    const model = {
      requestedDateKey:'2026-11-30', operationalDateKey:'2026-11-30', generatedAt:timestamp,
      displayName:'Fictional Staff', mode:'my_day', appointments:[], recentActivity:[], carryOver:[],
      calendar:{ dateKey:'2026-11-30', timeline:{ staff:[], appointments:[], closures:[] } },
      bookingRequests:status === 'missing' ? [] : [request],
    };
    const server = createServer((req,res) => {
      const url = new URL(req.url,'http://localhost');
      const send = (type,body) => { res.setHeader('Content-Type',type); res.end(body); };
      const html = body => send('text/html',decorateWorkspacePwaHtml(body));
      const js = body => send('application/javascript',body);
      const json = body => send('application/json',JSON.stringify(body));
      switch (url.pathname) {
        case '/calendar/workspace':
          if (!authenticated) { res.writeHead(302,{location:'/calendar/staff?reason=session'}); return res.end(); }
          return html(renderDashboardPage(model, { bookingRequestReference:url.searchParams.get('bookingRequest') }));
        case '/calendar/staff':
          return html(renderStaffCalendarAccessPage({ reason:'session' }).replace(
            '<main class="card">', '<main class="card">' + workspaceWhatsAppSigninPanel(),
          ));
        case '/calendar/pwa/client.js': return js(workspacePwaClientScript());
        case '/calendar/pwa/icon-192.png':
          return send('image/png',readFileSync(path.join(__dirname,'../public/assets/pwa/shiloh-pwa-192.png')));
        case '/calendar/staff-auth/whatsapp/': return html(workspaceWhatsAppPage());
        case '/calendar/staff-auth/whatsapp/app.js': return js(workspaceWhatsAppScript());
        case '/calendar/staff-auth/whatsapp/start': return json({request:'synthetic',accepted:true});
        case '/calendar/staff-auth/whatsapp/verify':
          authenticated = true;
          return json({authenticated:true});
        default: res.statusCode=404; return res.end();
      }
    });
    await new Promise((resolve,reject) => server.listen(0,'127.0.0.1',resolve).once('error',reject));
    try {
      const origin = 'http://127.0.0.1:' + server.address().port;
      await page.goto(origin + '/calendar/workspace?bookingRequest=42#booking-request-42');
      await expect(page).toHaveURL(/\/calendar\/staff\?reason=session#booking-request-42$/);
      await page.getByRole('link', { name:'Sign in with WhatsApp' }).click();
      await page.locator('#mobile').fill('0820000000');
      await page.locator('#send').click();
      await page.locator('#code').fill('123456');
      await page.locator('#verify button').click();
      await expect(page).toHaveURL(/\/calendar\/workspace\?bookingRequest=42#booking-request-42$/);
      const destination = page.locator('#booking-request-42');
      await expect(destination).toHaveCount(1);
      if (status === 'pending') await expect(destination).toContainText('Mia Daniels');
      else {
        await expect(destination).toContainText('See Needs attention for current requests.');
        await expect(destination).not.toContainText('Mia Daniels');
      }
      const menu = await page.locator('.workspace-menu-toggle').boundingBox();
      expect(menu).not.toBeNull();
      await expect.poll(async () => (await destination.boundingBox())?.y).toBeGreaterThan(menu.y + menu.height);
      await page.screenshot({ path:info.outputPath('booking-alert-' + status + '.png') });
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
}


async function useWorkspaceIcon(page) {
  await page.route('**/calendar/pwa/icon-192.png*', route =>
    route.fulfill({path:path.join(__dirname,'../public/assets/pwa/shiloh-pwa-192.png')}));
}

for (const width of [320, 390, 1440]) {
  test('device notification details use the current alert or its transient click at ' + width, async ({ page }, info) => {
    const { workspacePwaServiceWorkerScript } = require('../src/presentation/workspacePwa');
    const { appRelease } = require('../src/presentation/appRelease');
    await useWorkspaceIcon(page);
    let allowed = true;
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/calendar/pwa/push/config', route => route.fulfill({ json: { allowed, configured: true } }));
    await page.goto('/iframe.html?id=workspace-production-surfaces--compact-menu-notifications-on&viewMode=story');
    const panel = page.locator('[data-workspace-notifications]');
    await expect(panel).toBeVisible();
    if (width === 320) await page.addStyleTag({content:'html{font-size:125%!important}'});
    const installFixture = script => {
      const handlers = {};
      const container = new EventTarget();
      const controller = {};
      let current;
      let posted;
      let route;
      const registration = {
        scope: location.origin + '/calendar/',
        getNotifications: async ({tag}) => current?.tag === tag ? [current] : [],
        pushManager: { getSubscription: async () => ({ endpoint: 'https://example.invalid/device' }) },
        showNotification: async (title, options) => { current = { ...options, close() { current = null; } }; },
      };
      function dispatch(data, source = controller) {
        const event = new Event('message');
        Object.assign(event, { data, origin: location.origin, source });
        container.dispatchEvent(event);
      }
      Object.assign(container, { controller, getRegistration: async () => registration });
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
      const fixture = {
        location: { origin: location.origin },
        addEventListener: (type, fn) => { handlers[type] = fn; },
        registration,
        clients: { openWindow: async path => {
          route = path;
          return { url: location.origin + path, postMessage(data) { posted = data; dispatch(data); } };
        } },
      };
      let generic = false;
      const lookup = async url => {
        if (generic) return new Response(null, {status:503});
        if (url !== '/calendar/pwa/push/pending') throw Error('Unexpected request');
        return Response.json({count:1,categories:['booking_request'],bookingRequestId:42,
          bookingRequestPreview:'Example client requested Example treatment.'});
      };
      new Function('self', 'fetch', script)(fixture, lookup);
      const run = async type => {
        const tasks = [];
        handlers[type]({ notification: current, waitUntil: task => tasks.push(task) });
        await Promise.all(tasks);
      };
      window.deviceProof = {
        wake: () => run('push'),
        generic: () => { generic = true; return run('push'); },
        dismiss: () => current.close(),
        spoof: () => dispatch({ type:'SHILOH_ALERT_OUTCOME', outcome:'timeout', workerVersion:'2.1.0-local' }, {}),
        click: async () => { await run('notificationclick'); return { posted, route, dismissed: !current }; },
      };
    };
    await page.evaluate(installFixture, workspacePwaServiceWorkerScript());
    await page.addScriptTag({ content: workspacePwaClientScript() });
    const drawer = page.locator('[data-workspace-navigation-drawer]');
    await expect(drawer.getByRole('switch')).toBeVisible();
    await expect(drawer.locator('[data-workspace-alert-diagnostic]')).toHaveCount(0);
    await expect(drawer).not.toContainText('Notification troubleshooting');
    const reports = drawer.getByRole('link',{name:'Problem reports'});
    await reports.scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath('drawer-' + width + '.png')});

    const {createWorkspacePwaHtmlMiddleware} = require('../src/routes/workspacePwa');
    const {renderProblemReportsPage} = require('../src/presentation/workspaceProblemReportsUx');
    const res = {getHeader:name => name==='Content-Type'?'text/html':'',send:html=>html};
    createWorkspacePwaHtmlMiddleware()({method:'GET',path:'/problem-reports',headers:{
      'user-agent':width<700?'Android':'Desktop',
    }},res,()=>{});
    const html = res.send(renderProblemReportsPage({model:{
      displayName:'Synthetic Staff',canManage:width>700,canSubmit:true,reports:[],
    }}));
    await page.route('**/calendar/problem-reports', route=>route.fulfill({contentType:'text/html',body:html}));
    await page.route('**/calendar/pwa/client.js*', route=>route.fulfill({contentType:'application/javascript',body:workspacePwaClientScript()}));
    await page.route('**/calendar/problem-reports/client.js', route=>route.fulfill({contentType:'application/javascript',body:''}));
    await page.route('**/calendar/workspace/nav.js', route=>route.fulfill({contentType:'application/javascript',body:''}));
    await page.addInitScript(installFixture, workspacePwaServiceWorkerScript());
    await page.evaluate(async()=>{await window.deviceProof.generic();await window.deviceProof.click();});
    await reports.click();
    await expect(page).toHaveURL(/\/calendar\/problem-reports$/);
    await expect(drawer.locator('[data-workspace-alert-diagnostic]')).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Back to Dashboard'})).toHaveAttribute('href','/calendar/workspace');
    const diagnostic = page.locator('main [data-workspace-alert-diagnostic]');
    const summary = diagnostic.getByText('Notification troubleshooting', { exact: true });
    await summary.press('Enter');
    await expect(diagnostic).toContainText('Preview lookup unavailable · Worker ' + appRelease());
    expect(await page.evaluate(()=>sessionStorage.getItem('shiloh.reportAlert'))).toBeNull();
    await page.screenshot({path:info.outputPath('after-tap-' + width + '.png')});
    await page.reload();
    await summary.click();
    await expect(diagnostic).toContainText('Notification details are unavailable.');
    await summary.click();
    await page.evaluate(() => window.deviceProof.wake());
    await summary.click();
    const expected = 'Detailed preview shown · Worker ' + appRelease();
    await expect(diagnostic).toContainText(expected);
    await expect(diagnostic).not.toContainText('Example client');
    await expect(diagnostic.locator('p')).toBeInViewport({ratio:1});
    await page.screenshot({ path: info.outputPath('notification-details-' + width + '.png') });
    await summary.click();
    await page.evaluate(() => { window.deviceProof.dismiss(); window.deviceProof.spoof(); });
    await summary.click();
    await expect(diagnostic).toContainText('Notification details are unavailable.');
    await summary.click();
    await page.evaluate(() => window.deviceProof.wake());
    expect(await page.evaluate(() => window.deviceProof.click())).toEqual({
      route: '/calendar/workspace?bookingRequest=42#booking-request-42',
      posted: { type:'SHILOH_ALERT_OUTCOME', outcome:'preview', workerVersion:appRelease() },
      dismissed: true,
    });
    await summary.click();
    await expect(diagnostic).toContainText(expected);
    await page.evaluate(() => window.deviceProof.generic());
    const fallback = 'Preview lookup unavailable · Worker ' + appRelease();
    await expect(diagnostic).toContainText(fallback);
    await summary.click();
    await page.evaluate(() => window.deviceProof.click());
    await summary.press('Enter');
    await expect(diagnostic).toContainText(fallback);
    await expect(diagnostic.locator('p')).toBeInViewport({ratio:1});
    await page.screenshot({path:info.outputPath('generic-alert-' + width + '.png')});
    await page.evaluate(() => dispatchEvent(new Event('pagehide')));
    await summary.click();
    await expect(diagnostic).toContainText('Notification details are unavailable.');
    allowed = false;
    await page.evaluate(() => dispatchEvent(new Event('pageshow')));
    await expect(panel).toBeHidden();
    await expect(diagnostic).toBeHidden();
  });
}

test('Problem reports has in-page notification troubleshooting with keyboard return', async ({page},info) => {
  await useWorkspaceIcon(page);
  await page.setViewportSize({width:320,height:800});
  await page.route('**/calendar/pwa/push/config', route => route.fulfill({json:{allowed:true,configured:true}}));
  await page.goto('/iframe.html?id=workspace-problem-reports--staff-submission&viewMode=story');
  const tools=page.locator('[data-report-notification-tools]');
  await expect(tools).toBeAttached();
  await page.addScriptTag({content:workspacePwaClientScript()});
  const summary=tools.getByText('Notification troubleshooting',{exact:true});
  await summary.press('Enter');
  await expect(tools).toContainText('Notification details are unavailable');
  expect((await new AxeBuilder({page}).include('[data-report-notification-tools]').analyze()).violations).toEqual([]);
  await page.screenshot({path:info.outputPath('report-tools.png')});
  await summary.press('Enter');
  await expect(summary).toBeFocused();
  await expect(tools.locator('details')).not.toHaveAttribute('open','');
});

test('Workspace displays the build of the rendered document at enlarged text', async ({page},info) => {
  const {renderWorkspaceNavigation, workspaceShellStyles} = require('../src/presentation/workspaceShell');
  const {workspaceIconClientScript} = require('../src/presentation/workspaceIconClient');
  const original=process.env.RENDER_GIT_COMMIT;
  function render(commit) {
    try {
      process.env.RENDER_GIT_COMMIT=commit;
      return renderWorkspaceNavigation({active:'dashboard',problemReportsHref:'/calendar/problem-reports'});
    } finally {
      if (original===undefined) delete process.env.RENDER_GIT_COMMIT;
      else process.env.RENDER_GIT_COMMIT=original;
    }
  }
  const first=render('123abcd'+'0'.repeat(33)), second=render('abc9876'+'0'.repeat(33));
  await useWorkspaceIcon(page);
  for (const [width, markup, label] of [[320,first,'Build 123abcd'],[360,second,'Build abc9876'],[390,render('invalid'),'Local build'],[1440,second,'Build abc9876']]) {
    await page.setViewportSize({width,height:850});
    await page.goto('/iframe.html?id=workspace-production-surfaces--compact-menu-notifications-on&viewMode=story');
    await expect(page.locator('[data-workspace-navigation-drawer]')).toBeVisible();
    await page.evaluate(html=>{
      const drawer=document.querySelector('[data-workspace-navigation-drawer]');
      const template=document.createElement('template');
      template.innerHTML=html;
      drawer.querySelector('[data-workspace-refresh]').replaceWith(template.content.querySelector('[data-workspace-refresh]'));
    },markup);
    await page.addStyleTag({content:workspaceShellStyles()+'html{font-size:125%!important}'});
    await page.addScriptTag({content:workspaceIconClientScript()});
    const refresh=page.locator('[data-workspace-refresh]');
    await expect(refresh).toHaveAccessibleName('Refresh Workspace Version 2.1.0 '+label);
    expect((await new AxeBuilder({page}).include('[data-workspace-refresh]').analyze()).violations).toEqual([]);
    await expect(refresh.locator('#workspace-build')).toHaveText(label);
    // Check the full rendered text, including wrapped lines. IntersectionObserver
    // rounds fractional container edges differently between Chromium builds.
    const build = refresh.locator('#workspace-build');
    await expect(build).toBeVisible();
    const lines = await build.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const drawer = node.closest('[data-workspace-navigation-drawer]').getBoundingClientRect();
      const button = node.closest('button').getBoundingClientRect();
      return Array.from(range.getClientRects(), rect => ({
        inside: rect.width > 0 && rect.height > 0
          && rect.left >= Math.max(0,drawer.left,button.left)
          && rect.right <= Math.min(innerWidth,drawer.right,button.right)
          && rect.top >= Math.max(0,drawer.top,button.top)
          && rect.bottom <= Math.min(innerHeight,drawer.bottom,button.bottom),
        uncovered: [rect.left+1,rect.left+rect.width/2,rect.right-1].every(x =>
          node.contains(document.elementFromPoint(x,rect.top+rect.height/2))),
      }));
    });
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toEqual({inside:true,uncovered:true});
    expect(await refresh.evaluate(b=>b.scrollWidth<=b.clientWidth && b.scrollHeight<=b.clientHeight)).toBe(true);
    await page.screenshot({path:info.outputPath('build-'+width+'.png')});
  }
});
