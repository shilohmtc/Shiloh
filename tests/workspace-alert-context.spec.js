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
