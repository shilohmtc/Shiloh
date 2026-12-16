'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {AxeBuilder}=require('@axe-core/playwright');
const {renderDashboardPage}=require('../src/presentation/workspaceDashboardUx');

async function main(){
  const dir=process.env.RECOVERY_SYNTHETIC_DIR;
  assert(dir,'Run the synthetic PostgreSQL proof with a temporary output directory first.');
  let pageHtml=fs.readFileSync(dir+'/index.html','utf8');
  const script=fs.readFileSync(dir+'/recovery.js','utf8');
  const dashboard=renderDashboardPage({requestedDateKey:'2026-12-15',operationalDateKey:'2026-12-15',
    generatedAt:'2026-12-15T00:00:00Z',displayName:'Synthetic lead',mode:'owner_overview',calendar:{timeline:{staff:[]}},
    appointments:[],carryOver:[],recentActivity:[],awaitingFinalization:[],recovery:{due:1}});
  const browser=await chromium.launch({executablePath:process.env.RECOVERY_BROWSER_PATH});
  try {
    const original=pageHtml;
    for(const width of [390,1360]){
      pageHtml=original;
      const context=await browser.newContext({viewport:{width,height:900}});
      const page=await context.newPage();
      const saves=[];
      await context.route('**/*',route=>{
        const req=route.request();
        const url=new URL(req.url());
        if(url.origin!=='https://synthetic.invalid')return route.abort();
        if(url.pathname==='/calendar/workspace/nav.js')return route.fulfill({contentType:'text/javascript',body:require('../src/presentation/workspaceShell').workspaceNavigationClientScript()+'\n'+require('../src/presentation/workspaceIconClient').workspaceIconClientScript()});
        if(url.pathname==='/calendar/workspace/navigation')return route.fulfill({json:{recovery:{allowed:true,href:'/calendar/workspace/recovery'}}});
        if(url.pathname==='/calendar/workspace')return route.fulfill({contentType:'text/html',body:dashboard});
        if(url.pathname==='/calendar/workspace/recovery.js')return route.fulfill({contentType:'text/javascript',body:script});
        if(url.pathname==='/calendar/staff-auth/csrf')return route.fulfill({json:{csrfToken:'fixture'}});
        if(url.pathname==='/calendar/workspace/recovery'){
          if(req.method()==='GET')return route.fulfill({contentType:'text/html',body:pageHtml});
          assert.equal(req.headers()['x-shiloh-csrf-token'],'fixture');
          saves.push(req.postDataJSON());
          return route.fulfill({status:409,json:{saved:false}});
        }
        return route.abort();
      });
      page.setDefaultTimeout(6000);
      await page.goto('https://synthetic.invalid/calendar/workspace');
      if(width<=700)await page.getByRole('button',{name:'Open Shiloh Workspace navigation'}).click();
      const menuLink=page.getByRole('link',{name:'Client Recovery',exact:true});
      await menuLink.waitFor();
      assert.equal(await page.locator('a[href="/calendar/workspace/recovery"]').count(),1);
      assert.equal(await page.locator('[data-workspace-destination="dashboard"] + [data-workspace-destination="recovery"] svg[aria-hidden="true"]').count(),1);
      assert.equal(await page.locator('[data-dashboard-attention-panel]').count(),0);
      await menuLink.scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      await page.screenshot({path:dir+'/menu-'+width+'.png'});
      await menuLink.click();
      const card=page.getByRole('article').first();
      await card.getByText('Update follow-up').click();
      await card.getByLabel('Outcome').selectOption('waived');
      assert.equal(await card.locator('form').evaluate(f=>f.checkValidity()),false);
      await card.getByLabel(/Close this follow-up/).check();
      assert.equal(await card.locator('form').evaluate(f=>f.checkValidity()),true);
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({path:dir+'/waive-'+width+'.png',fullPage:true});
      await card.getByLabel('Outcome').selectOption('later');
      await card.getByLabel('Reminder date').fill('2030-01-08');
      await card.getByLabel('Staff note').fill('Call after reopening');
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:dir+'/recovery-'+width+'.png',fullPage:true});
      await card.getByRole('button',{name:'Save follow-up'}).click();
      await card.getByText(/Could not confirm/).waitFor();
      assert.equal(saves.length,1);
      assert.equal(saves[0].history,'1');
      assert.equal(saves[0].reminder,'2030-01-08');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
      assert.deepEqual(axe.violations.map(v=>[v.id,v.nodes[0]?.target]),[]);
      const {waiverFixture}=require('../stories/fixtures/bookingDepositWaiverPresentation');
      const model=waiverFixture();
      const waivers=[];
      await page.route('**/calendar/payments/appointments/779/state',route=>route.fulfill({json:model}));
      await page.route('**/calendar/payments/appointments/779/deposit/waive',route=>{
        assert.equal(route.request().headers()['x-shiloh-csrf-token'],'fixture');
        waivers.push(route.request().postDataJSON());
        return route.fulfill({status:201,json:{state:'waived'}});
      });
      await page.route('**/resolved',route=>route.fulfill({contentType:'text/html',body:fs.readFileSync(dir+'/resolved.html','utf8')}));
      await page.goto('https://synthetic.invalid/resolved');
      const panel=page.locator('[data-recovery-deposit]');
      const review=panel.getByRole('button',{name:'Waive deposit for #779'});
      const confirm=panel.getByRole('button',{name:'Confirm deposit waiver'});
      await review.click();
      await confirm.waitFor();
      assert.equal(await confirm.isDisabled(),true);
      await panel.getByRole('button',{name:'Keep deposit'}).click();
      assert.equal(waivers.length,0);
      await review.click();
      await panel.getByRole('checkbox').check();
      await panel.screenshot({path:dir+'/deposit-'+width+'.png'});
      assert.deepEqual((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id),[]);
      await confirm.click();
      await panel.getByText('Deposit waived for booking #779.').waitFor();
      assert.equal(waivers.length,1);
      assert.equal(waivers[0].reason,undefined);
      assert.equal(waivers[0].confirmed,true);
      assert.equal(waivers[0].recoveryHistory,await panel.getAttribute('data-history'));
      pageHtml=fs.readFileSync(dir+'/groups.html','utf8');
      await page.goto('https://synthetic.invalid/calendar/workspace/recovery');
      const group=page.getByRole('article').filter({hasText:'Second Guest'});
      assert.equal(await group.count(),1);
      assert.equal(await group.locator('li').count(),2);
      assert.equal(await group.locator('a,[data-recovery-deposit]').count(),0);
      await group.scrollIntoViewIfNeeded();
      await group.screenshot({path:dir+'/group-'+width+'.png'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.deepEqual((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id),[]);
      await group.getByText('Update follow-up').click();
      await group.getByRole('button',{name:'Save follow-up'}).click();
      await group.getByText(/Could not confirm/).waitFor();
      assert.equal(saves.at(-1).groupKey,'90-10-11');
      await context.close();
      console.log('Passed Dashboard to recovery at '+width);
    }
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
