const {test,expect}=require('@playwright/test');
const AxeBuilder=require('@axe-core/playwright').default;
for(const viewport of [{name:'phone',width:390,height:844},{name:'desktop',width:1440,height:900}]) {
  test(`Workspace sign-in recovery explains the next action on ${viewport.name}`,async({page},testInfo)=>{
    await page.setViewportSize(viewport);
    await page.goto('/iframe.html?id=staff-detail-sign-in--session-ended&viewMode=story');
    await expect(page.getByRole('heading',{name:'Sign in to Shiloh Workspace'})).toBeVisible();
    await expect(page.locator('[data-workspace-session-notice]')).toContainText('Please sign in again.');
    await expect(page.getByRole('link',{name:'Sign in with WhatsApp',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Use a saved passkey',exact:true})).toBeVisible();
    await expect(page.locator('[data-staff-detail-signin]')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
    await page.screenshot({path:testInfo.outputPath(`session-message-${viewport.name}.png`),fullPage:true});
  });
}

test('clean Workspace entry keeps recognized passkey separate at enlarged text', async ({page}, info) => {
  const {bootstrapAwareSigninScript} = require('../src/routes/staffCalendarAccessUx');
  await page.setViewportSize({width:320,height:780});
  await page.route('**/calendar/staff-auth/passkeys/known-principal', route =>
    route.fulfill({json:{known:true,displayName:'Sam Example'}}));
  await page.goto('/iframe.html?id=staff-detail-sign-in--retired-details&viewMode=story');
  const primary = page.getByRole('link',{name:'Sign in with WhatsApp',exact:true});
  await expect(primary).toBeVisible();
  await expect(page.locator('[data-workspace-session-notice]')).toHaveCount(0);
  await page.addStyleTag({content:'html{font-size:150%!important}'});
  await page.addScriptTag({content:bootstrapAwareSigninScript({SHILOH_STAFF_DETAIL_AUTH_RETIRED:'true'})});
  const passkey = page.getByRole('button',{name:'Continue as Sam Example'});
  await expect(passkey).toBeEnabled();
  await primary.focus();
  await page.keyboard.press('Tab');
  await expect(passkey).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('recognized-large.png'),fullPage:true});
});
