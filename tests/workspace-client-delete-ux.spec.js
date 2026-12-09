const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { workspaceClientsManageClientScript } = require('../src/presentation/workspaceClientsManageUx');
for (const [name,width,height] of [['phone',390,844],['desktop',1280,900]]) {
  test(`permanent client deletion has safe cancellation, linked-record error and exact retry on ${name}`,async({page},testInfo)=>{
    await page.setViewportSize({width,height});
    await page.route('**/calendar/pwa/icon-192.png*',r=>r.fulfill({path:require('node:path').resolve('public/assets/brand/shiloh-mark-192.png')}));
    let calls=[];
    await page.route('**/calendar/staff-auth/csrf',r=>r.fulfill({json:{csrfToken:'synthetic-csrf'}}));
    await page.route('**/calendar/clients/*/delete',r=>{
      expect(r.request().headers()['x-shiloh-csrf-token']).toBe('synthetic-csrf');
      const body=r.request().postDataJSON(); calls.push(body);
      expect(body.confirmation).toBe('DELETE');
      return r.fulfill({status:409,json:{code:'WORKSPACE_CLIENT_DELETE_LINKED',error:'This profile cannot be permanently deleted because it is linked to appointments, payments, an app account, or other clinic records. No records were deleted.'}});
    });
    await page.goto('/iframe.html?id=workspace-clients--clinic-client-deletion&viewMode=story');
    await expect(page.locator('[data-client-edit-form]')).toBeHidden();
    await expect(page.getByRole('button',{name:'Delete client',exact:true})).toBeHidden();
    await expect(page.locator('[data-client-edit-start]')).toBeVisible();
    await page.locator('.client-more-options summary').click();
    const button=page.getByRole('button',{name:'Delete client',exact:true});
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS('color', 'rgb(125, 57, 52)');
    await expect(page.getByRole('button',{name:'Archive client',exact:true})).toHaveCount(0);
    await page.addScriptTag({content:workspaceClientsManageClientScript()});
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const dialog=page.getByRole('dialog',{name:'Permanently delete client?'});
    await expect(dialog.getByRole('button',{name:'Keep client'})).toBeFocused();
    await expect(dialog).toContainText('cannot be undone');
    expect((await new AxeBuilder({page}).include('[data-shiloh-confirm]').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations).toEqual([]);
    await page.screenshot({path:testInfo.outputPath(`client-delete-confirm-${name}.png`),fullPage:false});
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused(); expect(calls).toHaveLength(0);
    await button.click(); await dialog.getByRole('button',{name:'Keep client'}).click(); expect(calls).toHaveLength(0);
    await button.click(); await dialog.getByRole('button',{name:'Delete permanently'}).click();
    await expect(page.locator('[data-client-operation-status]')).toContainText('No records were deleted.');
    await expect(button).toBeEnabled(); expect(calls).toHaveLength(1);
    await button.click(); await dialog.getByRole('button',{name:'Delete permanently'}).click();
    await expect.poll(()=>calls.length).toBe(2); expect(calls[1]).toEqual(calls[0]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect((await new AxeBuilder({page}).include('[data-client-management]').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations).toEqual([]);
    await page.screenshot({path:testInfo.outputPath(`client-delete-blocked-${name}.png`),fullPage:false});
    await page.route('**/calendar/clients',r=>r.fulfill({contentType:'text/html',body:'<h1>Clients</h1>'}));
    await page.unroute('**/calendar/clients/*/delete');
    await page.route('**/calendar/clients/*/delete',r=>r.fulfill({json:{status:'deleted'}}));
    await button.click(); await dialog.getByRole('button',{name:'Delete permanently'}).click();
    await expect(page).toHaveURL(/\/calendar\/clients$/);
    await expect(page.getByRole('heading',{name:'Clients'})).toBeVisible();
  });
}

for (const [name,width] of [['phone',390],['desktop',1440]]) {
  test(`staff pilot profile checks and confirmation on ${name}`, async ({page},testInfo) => {
    const { injectClientDetailManagement } = require('../src/presentation/workspaceClientsManageUx');
    const { renderClientDetailPageWithCommunications } = require('../src/presentation/workspaceCommunicationEvidenceUx');
    const model = {
      authority:{businessRole:'owner',deleteAllowed:true,clientScope:{kind:'clinic'}},
      manageAllowed:true,client:{id:912,name:'Fictional Staff Tester',status:'active',revision:'a'.repeat(64)},
      appointments:[],policyAcceptances:[],communications:[],
    };
    await page.setViewportSize({width,height:900});
    let calls = 0;
    await page.route('**/calendar/clients/912', route => route.fulfill({
      contentType:'text/html',body:injectClientDetailManagement(renderClientDetailPageWithCommunications(model),model),
    }));
    await page.route('**/calendar/staff-auth/csrf',route=>route.fulfill({json:{csrfToken:'fixture'}}));
    await page.route('**/calendar/clients/912/reset-staff-pilot-profile',route=>{
      const body = route.request().postDataJSON();
      expect(body.confirmation).toBe('DELETE PILOT PROFILE #912');
      expect(body.expectedRevision).toBe(model.client.revision);
      expect(route.request().headers()['x-shiloh-csrf-token']).toBe('fixture');
      calls++;
      return route.fulfill({status:409,json:{error:'This test profile has a terms acceptance.'}});
    });
    const open = async () => {
      await page.goto('http://localhost:6006/calendar/clients/912');
      await page.addScriptTag({content:workspaceClientsManageClientScript()});
    };
    model.staffPilotCard = {eligible:false,reason:'This test profile has an unfinished booking draft and a terms acceptance.'};
    await open();
    const button = page.getByRole('button',{name:'Delete test profile',exact:true});
    await expect(button).toBeDisabled();
    await expect(page.locator('#pilot-delete-reason')).toBeVisible();
    await button.scrollIntoViewIfNeeded();
    await page.screenshot({path:testInfo.outputPath('blocked-'+name+'.png')});
    model.staffPilotCard = {eligible:true};
    await open();
    await button.click();
    const dialog = page.getByRole('dialog',{name:'Delete test profile #912?'});
    await expect(dialog.getByRole('button',{name:'Keep profile'})).toBeFocused();
    await page.screenshot({path:testInfo.outputPath('confirm-'+name+'.png')});
    await dialog.getByRole('button',{name:'Keep profile'}).click();
    expect(calls).toBe(0);
    await button.click();
    await dialog.getByRole('button',{name:'Delete test profile #912',exact:true}).click();
    await expect(page.locator('[data-client-operation-status]')).toContainText('terms acceptance');
    expect(calls).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
}
