'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const { PGlite }=require('@electric-sql/pglite');
const {createWebsiteContentService}=require('../src/services/websiteContent');
const {fallback,normalizeNotice}=require('../src/domain/websiteNotice');
const {renderHome,renderContact}=require('../src/services/publicWebsite');
const {renderBookingPage}=require('../src/services/publicBookingPageEditorial');
const proposal=fs.readFileSync('migrations/209_website_announcement.sql','utf8');
const doc={title:'Seasonal news & updates',message:'Example $& text',visible:true};
test('Three public placements preserve the holiday pause through edit, hide and fallback',async()=>{
 const unavailable=createWebsiteContentService({db:{query:async()=>{throw Error('offline')}}});
 assert.deepEqual(await unavailable.publicNotice(),fallback);
 for(const bad of [{title:'<script>'},{message:''},{title:'a'.repeat(81)},{message:'b'.repeat(321)},{visible:'true'},{bookingsPaused:false}])assert.throws(()=>normalizeNotice({...doc,...bad}));
 for(const notice of [undefined,doc,{...doc,visible:false},{...doc,title:'<script>'}]){
  for(const html of [renderHome([],{notice}),renderContact(notice),renderBookingPage('',[],'',{notice})]){
   assert.equal(html.split('id="holiday-notice"').length,2);
   assert.ok(html.includes(fallback.title));
   assert.equal(html.includes('Seasonal news &amp; updates'),notice===doc);
   assert.equal(html.includes('Example $&amp; text'),notice===doc);
   assert.doesNotMatch(html,/Jacobs Street|Du Preez Street|Book an appointment|Book online/i);
  }
 }
});
test('199 upgrade, rollback rehearsal, publication, revision history and access boundaries',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 await pg.exec('CREATE TABLE staff_admin_accounts(id bigint PRIMARY KEY);INSERT INTO staff_admin_accounts VALUES(1);CREATE TABLE booking_payment_accounts(id bigint PRIMARY KEY,appointment_id bigint);CREATE TABLE booking_welcome_voucher_allocations(id bigserial PRIMARY KEY,booking_payment_account_id bigint,state text);CREATE TABLE admin_booking_sessions(admin_id bigint);CREATE TABLE appointments(id bigint PRIMARY KEY);CREATE TABLE crm_v2_clients(id bigint PRIMARY KEY)');
 await pg.exec(fs.readFileSync('migrations/199_website_publishing_morning_offer.sql','utf8'));
 const snapshot=async()=> (await pg.query("SELECT * FROM website_content_posts WHERE kind IN ('episode','offer') ORDER BY id")).rows;
 const before=await snapshot();
 const db={query:pg.query.bind(pg),connect:async()=>({query:pg.query.bind(pg),release(){}})};
 let role='owner';
 const service=createWebsiteContentService({db,authorize:async()=>({calendarAuthority:{businessRole:role,calendarScope:'all_business',serviceScope:'all_services'}})});
 const publish=(revision,document=doc)=>service.publishNotice({adminId:1,revision,document});
 assert.deepEqual(await service.publicNotice(),fallback);
 await pg.exec('BEGIN;'+proposal+'ROLLBACK;');
 await assert.rejects(publish(0),e=>e.code==='23514');
 await pg.exec('BEGIN;'+proposal+'COMMIT;');
 const oldHistory=(await pg.query('SELECT * FROM website_content_revisions ORDER BY id')).rows;
 role='practitioner';
 await assert.rejects(publish(0),e=>e.httpStatus===403);
 await assert.rejects(service.model({adminId:1}),e=>e.httpStatus===403);
 role='business_admin';
 await assert.rejects(service.publishNotice({adminId:99,revision:0,document:doc}));
 assert.deepEqual(await service.publicNotice(),fallback);
 const first=await publish(0);
 assert.equal(first.revision,1);
 await assert.rejects(publish(0),e=>e.httpStatus===409);
 assert.deepEqual((await service.model({adminId:1})).notice.previous,fallback);
 const id=(await pg.query("SELECT id FROM website_content_posts WHERE kind='notice'")).rows[0].id;
 await assert.rejects(pg.query("UPDATE website_content_posts SET slug='other' WHERE id=$1",[id]));
 await assert.rejects(service.edit({adminId:1,postId:id,revision:1,action:'unpublish'}));
 assert.equal((await service.publicPosts()).some(p=>p.id===id),false);
 role='owner';
 await publish(1,{...doc,visible:false});
 await assert.rejects(publish(1),e=>e.httpStatus===409);
 const state=await service.model({adminId:1});
 assert.deepEqual(state.notice.previous,doc);
 assert.equal(state.posts.length,before.length);
 assert.equal((await service.publicNotice()).visible,false);
 await publish(2,state.notice.previous);
 assert.deepEqual(await service.publicNotice(),doc);
 assert.deepEqual(await snapshot(),before);
 const revisions=(await pg.query('SELECT * FROM website_content_revisions ORDER BY id')).rows;
 assert.deepEqual(revisions.slice(0,oldHistory.length),oldHistory);
 assert.deepEqual(revisions.slice(oldHistory.length).map(r=>[r.revision,r.action,Number(r.actor_admin_id)]),[[1,'publish',1],[2,'publish',1],[3,'publish',1]]);
});
