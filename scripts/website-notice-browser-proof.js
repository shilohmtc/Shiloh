'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const express=require('express');
const {chromium}=require('playwright');
const {AxeBuilder}=require('@axe-core/playwright');
const {PGlite}=require('@electric-sql/pglite');
const {renderDashboardPage}=require('../src/presentation/workspaceDashboardUx');
const {createWorkspaceWebsiteRouter}=require('../src/routes/workspaceWebsite');
const {createStaffBrowserSessionService}=require('../src/services/staffBrowserSession');
const {createWebsiteContentService}=require('../src/services/websiteContent');
const {fallback}=require('../src/domain/websiteNotice');
async function main(){
 const app=express();
 const pg=new PGlite();
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
 const server=app.listen(0,"127.0.0.1");await require("node:events").once(server,"listening");
 try{
 await pg.exec('CREATE TABLE staff_admin_accounts(id bigint PRIMARY KEY);INSERT INTO staff_admin_accounts VALUES(1);CREATE TABLE booking_payment_accounts(id bigint PRIMARY KEY,appointment_id bigint);CREATE TABLE booking_welcome_voucher_allocations(id bigserial PRIMARY KEY,booking_payment_account_id bigint,state text);CREATE TABLE admin_booking_sessions(admin_id bigint);CREATE TABLE appointments(id bigint PRIMARY KEY);CREATE TABLE crm_v2_clients(id bigint PRIMARY KEY)');
 await pg.exec(fs.readFileSync('migrations/199_website_publishing_morning_offer.sql','utf8'));
 await pg.exec('BEGIN;'+fs.readFileSync('migrations/209_website_announcement.sql','utf8')+'COMMIT;');
 const db={query:pg.query.bind(pg),connect:async()=>({query:pg.query.bind(pg),release(){}})};
 const service=createWebsiteContentService({db,authorize:async()=>({calendarAuthority:{businessRole:'owner',calendarScope:'all_business',serviceScope:'all_services'}})});
 let hash;
 const sessions=createStaffBrowserSessionService({db:{query:async(sql,args)=>{assert.match(sql,/UPDATE staff_browser_sessions/);hash=args[1];return{rowCount:1}}}});
 sessions.validateSessionToken=async()=>({ok:true,sessionId:1,adminId:1,csrfHash:hash,viewer:{displayName:'Synthetic'}});
 app.use(express.json());
 app.post('/calendar/staff-auth/csrf',async(req,res)=>res.json(await sessions.rotateCsrfToken(1)));
 app.use('/calendar/website',createWorkspaceWebsiteRouter({env:{NODE_ENV:'test'},sessionService:sessions,service}));
 const dashboard=renderDashboardPage({requestedDateKey:'2026-12-15',operationalDateKey:'2026-12-15',
    generatedAt:'2026-12-15T00:00:00Z',displayName:'Synthetic lead',mode:'owner_overview',calendar:{timeline:{staff:[]}},
    appointments:[],carryOver:[],recentActivity:[],awaitingFinalization:[]});
 app.get('/calendar/workspace',(_q,r)=>r.send(dashboard));
 app.get('/calendar/workspace/nav.js',(_q,r)=>r.type('js').send(require('../src/presentation/workspaceShell').workspaceNavigationClientScript()+'\n'+require('../src/presentation/workspaceIconClient').workspaceIconClientScript()));
 app.get('/calendar/workspace/navigation',(_q,r)=>r.json({website:{allowed:true,href:'/calendar/website'}}));
 app.get('/calendar/pwa/icon-192.png',(_q,r)=>r.sendFile(require('node:path').resolve('public/assets/brand/shiloh-mark-192.png')));
 app.use('/assets',express.static('public/assets'));
 // Replace only external reads inside this standalone fixture process.
 require('../src/services/publicServiceCatalogue').getPublicServiceCatalogue=async()=>[];
 require('../src/services/publicWhatsApp').resolveWhatsAppNumber=async()=>null;
 require('../src/services/myShilohBooking').createMyShilohBookingService=()=>({catalogue:async()=>[]});
 require('../src/db/pool').pool.query=async sql=>{assert.match(sql,/couples-massage-v1/);return {rows:[]}};
 require('../src/services/websiteContent').createWebsiteContentService=()=>service;
 app.use(require('../src/routes/book'));
 app.use(require('../src/routes/publicWebsite').createPublicWebsiteRouter({contentService:service}));
 const base='http://127.0.0.1:'+server.address().port;
 const path='/calendar/website/announcement/publish';
 const bad=await fetch(base+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'{}'});
 assert.equal(bad.status,403);
 for(const width of [390,1360,320]){
 const context=await browser.newContext({viewport:{width,height:950}});
 await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 const page=await context.newPage(), visitor=await context.newPage();
 page.setDefaultTimeout(5000);visitor.setDefaultTimeout(5000);
 let writes=0;
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',req=>{if(req.url()===base+path)writes++;});
 await page.goto(base+'/calendar/workspace');
 if(width<=700)await page.getByRole('button',{name:'Open Shiloh Workspace navigation'}).click();
 await page.getByRole('link',{name:'Website',exact:true}).click();
 const open=()=>page.getByText('Website announcement',{exact:true}).click();
 await open();
 const panel=page.locator('[data-notice]');
 const title=panel.getByLabel('Announcement title');
 const name='Reception update '+width;
 const prior=await title.inputValue();
 await title.fill(name);
 await panel.getByLabel("Show on the website").check();
 await panel.getByLabel('Message',{exact:true}).fill('Thank you for your support. Contact Reception with any questions.');
 const check=async visible=>{
 for(const [placement,url] of [['Home','/'],['Book','/book'],['Contact','/contact']]){
 if(!visible){
 await panel.getByLabel('Preview placement').selectOption(placement);
 assert.equal(await panel.locator('[data-sample] strong').innerText(),name);
 }
 const response=await visitor.goto(base+url);
 assert.equal(response.status(),200);
 assert.equal(await visitor.locator('#holiday-notice-title').innerText(),fallback.title);
 assert.equal(await visitor.getByText(name,{exact:true}).count(),visible?1:0);
 assert.doesNotMatch(await visitor.locator('body').innerText(),/Jacobs Street|Du Preez Street|Book an appointment|Book online/i);
 if(visible){
 await visitor.locator('.website-announcement').evaluate(el=>el.scrollIntoView({block:'center'}));
 assert.ok(await visitor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(process.env.PROOF_DIR)await visitor.screenshot({path:process.env.PROOF_DIR+'/'+placement+width+'.png'});
 }
 }
 };
 await check(false);
 await panel.getByText('Review changes').click();
 assert.equal(writes,0);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.evaluate(()=>window.scrollTo(0,0));
 if(process.env.PROOF_DIR)await page.screenshot({path:process.env.PROOF_DIR+'/Editor'+width+'.png',fullPage:true});
 const axe=await new AxeBuilder({page}).include('[data-notice]').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
 assert.deepEqual(axe.violations.map(v=>v.id),[]);
 await panel.getByRole('button',{name:'Publish',exact:true}).click();
 await panel.getByText('Published on the website.').waitFor();
 await check(true);
 await page.reload();await open();
 await panel.getByText('Restore previous version').click();
 assert.equal(await title.inputValue(),prior);
 assert.equal(writes,1);
 await check(true);
 await panel.getByLabel('Show on the website').uncheck();
 assert.equal(await panel.locator('[data-sample]').isVisible(),false);
 await panel.getByText('Review changes').click();
 const {notice}=await service.model({adminId:1});
 await service.publishNotice({adminId:1,revision:notice.revision,document:notice.current});
 await panel.getByRole('button',{name:'Publish',exact:true}).click();
 await panel.getByText(/Another version is live/).waitFor();
 assert.equal((await service.publicNotice()).title,name);
 assert.equal(writes,2);
 await page.reload(); await open();
 await panel.getByLabel("Show on the website").uncheck();
 await panel.getByText("Review changes").click();
 await panel.getByRole("button",{name:"Publish",exact:true}).click();
 await panel.getByText("Published. The extra notice is hidden.").waitFor();
 assert.equal((await service.publicNotice()).visible,false);
 for (const url of ["/","/book","/contact"]) {
   await visitor.goto(base+url);
   assert.equal(await visitor.locator(".website-announcement").count(),0);
   assert.equal(await visitor.locator("#holiday-notice-title").innerText(),fallback.title);
 }
 assert.deepEqual(errors,[]);
 console.log('Workspace and three public pages passed',width);
 await context.close();
 }
 }finally{server.closeAllConnections();server.close();await browser.close();await pg.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
