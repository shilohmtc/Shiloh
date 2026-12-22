const {test,expect}=require('@playwright/test');
const AxeBuilder=require('@axe-core/playwright').default;
const staff=require('../src/presentation/workspaceStaffUx');
const services=require('../src/presentation/workspaceServicesUx');

for(const width of [320,390,1440]) test('Staff and Services use one booking setting at '+width,async({page},info)=>{
  await page.setViewportSize({width,height:920});
  await page.route('**/calendar/pwa/icon-192.png*',r=>r.fulfill({path:require.resolve('../public/assets/pwa/shiloh-pwa-192.png')}));
  await page.goto('/iframe.html?id=workspace-staff-access--treatment-bookings&viewMode=story');
  const panel=page.locator('#new-bookings');
  await expect(panel).toBeVisible();
  if(width===320) await page.addStyleTag({content:'html{font-size:135%!important}'});
  await panel.scrollIntoViewIfNeeded();
  expect(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
  expect((await new AxeBuilder({page}).include('#new-bookings').analyze()).violations).toEqual([]);
  await panel.screenshot({path:info.outputPath('profile-'+width+'.png')});
  let enabled=true;
  const posts=[];
  const snapshots=()=>({authority:{displayName:'Example owner'},manageAllowed:true,services:[{name:'Sports massage'}],
    staff:{id:1,display_name:'Robin Example',status:'active',resource_type:'practitioner',business_role:'employee_practitioner',client_bookable:true},
    service:{id:5,name:'Sports massage',duration_minutes:60,price:500,status:'active',category_name:'Massage',revision:'a'.repeat(64)},
    assignedStaff:[{id:1,display_name:'Robin Example',status:'active',resource_type:'practitioner',client_bookable:true}],
    bookingPairs:[{staff_id:1,service_id:5,display_name:'Robin Example',name:'Sports massage',duration_minutes:60,new_bookings:enabled,booking_revision:enabled?'11111111-1111-1111-1111-111111111111':'22222222-2222-2222-2222-222222222222'}]});
  await page.route('**/calendar/**',route=>{
    const path=new URL(route.request().url()).pathname;
    const html=body=>route.fulfill({contentType:'text/html',body});
    const js=body=>route.fulfill({contentType:'application/javascript',body});
    if(path==='/calendar/team/1') return html(staff.renderStaffDetailPage(snapshots()));
    if(path==='/calendar/services/5') return html(services.renderServiceDetailPage(snapshots(),{manageAllowed:true}));
    if(path==='/calendar/team/manage.js') return js(staff.workspaceStaffManageClientScript());
    if(path==='/calendar/services/manage.js') return js(services.workspaceServicesManageClientScript());
    if(path==='/calendar/staff-auth/csrf') return route.fulfill({json:{csrfToken:'fixture'}});
    if(path==='/calendar/services/5/practitioners/1/bookings'){
      expect(route.request().headers()['x-shiloh-csrf-token']).toBe('fixture');
      const payload=route.request().postDataJSON();
      expect(payload.expectedRevision).toBe(snapshots().bookingPairs[0].booking_revision);
      enabled=payload.enabled;
      posts.push(enabled);
      return route.fulfill({json:{enabled}});
    }
    return js('');
  });
  await page.goto('/calendar/team/1');
  for(const action of ['Pause','Resume']){
    const control=panel.getByRole('button',{name:new RegExp(action)});
    if(action==='Resume') await panel.screenshot({path:info.outputPath('services-'+width+'.png')});
    await control.click();
    const dialog=page.getByRole('dialog');
    await dialog.getByText('Go back').click();
    await control.click();
    await dialog.getByRole('button',{name:action,exact:true}).click();
    await expect(panel).toContainText(action==='Pause'?'Paused':'Enabled');
    await page.goto(action==='Pause'?'/calendar/services/5':'/calendar/team/1');
    await expect(panel).toContainText(action==='Pause'?'Paused':'Enabled');
  }
  expect(posts).toEqual([false,true]);
});
