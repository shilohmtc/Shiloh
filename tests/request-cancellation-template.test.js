'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {readFileSync}=require('node:fs');
const {preference}=require('../src/services/requestCancellationPreference');
const {configuration,notifyByTemplate,reconcile}=require('../src/services/requestCancellationTemplate');
const spec=require('../design/whatsapp-booking/request-cancellation-template.json');
const env={
  SHILOH_REQUEST_CANCEL_WHATSAPP_ENABLED:'true', SHILOH_REQUEST_CANCEL_WHATSAPP_MAX_ATTEMPTS:'2',
  SHILOH_REQUEST_CANCEL_WHATSAPP_WABA_ID:'10001',SHILOH_REQUEST_CANCEL_WHATSAPP_TEMPLATE_ID:'10002',
  SHILOH_WHATSAPP_BOOKING_PHONE_ID:'10003',SHILOH_WHATSAPP_BOOKING_API_VERSION:'v26.0',
  SHILOH_WHATSAPP_BOOKING_META_TOKEN:'fictional',SHILOH_WHATSAPP_BOOKING_PILOT_KEY:'a'.repeat(64),
};
test('requires explicit sender, template, ceiling and activation',()=>{
  for(const k of Object.keys(env))assert.equal(configuration({...env,[k]:undefined}),null);
  for(const cap of ['0','-1','1.5','1000000'])assert.equal(configuration({...env,SHILOH_REQUEST_CANCEL_WHATSAPP_MAX_ATTEMPTS:cap}),null);
});
test('individual app request, consent and automatic utility delivery stay independent of booking pilot',async t=>{
 const pg=new PGlite();
 t.after(()=>pg.close());
 await pg.exec(readFileSync(require.resolve('../migrations/203_whatsapp_booking_deliveries.sql'),'utf8'));
 await pg.exec(`
 CREATE TABLE appointments(id bigint,crm_v2_client_id bigint,client_id bigint,status text,starts_at timestamptz);
 CREATE TABLE appointment_booking_approvals(appointment_id bigint,requested_crm_v2_client_id bigint,requested_client_phone text,decided_at timestamptz,decided_by_admin_id bigint,status text,decision_note text);
 CREATE TABLE crm_v2_clients(id bigint,status text,profile_status text,normalized_mobile text,mobile_verified_at timestamptz);
 CREATE TABLE crm_audit_events(id bigserial,actor_admin_id bigint,action text,entity_type text,entity_id bigint,metadata jsonb,created_at timestamptz default NOW());
 CREATE TABLE client_browser_sessions(id bigint,crm_v2_client_id bigint,revoked_at timestamptz,expires_at timestamptz);
 CREATE TABLE my_shiloh_push_notifications(crm_v2_client_id bigint,event_key text);
 CREATE TABLE client_contacts(normalized_value text,contact_type text);
 CREATE TABLE appointment_group_members(appointment_id bigint);
 INSERT INTO crm_v2_clients VALUES(7,'active','registered','27820000001',now());
 INSERT INTO client_browser_sessions VALUES(8,7,null,now()+interval '1 hour');
 INSERT INTO appointments SELECT i,7,null,'cancelled','2027-01-05 08:00:00Z' FROM generate_series(1,3) i;
 INSERT INTO appointment_booking_approvals SELECT id,7,'27820000001',now(),9,'declined','request_cancelled_by_clinic' FROM appointments;
 INSERT INTO crm_audit_events(actor_admin_id,action,entity_type,entity_id,metadata)
 SELECT 9,'calendar.appointment_cancelled','appointment',id,'{"reason":"Clinic closed.","cancelledBy":"clinic"}'::jsonb FROM appointments;
 INSERT INTO my_shiloh_push_notifications SELECT 7,'appointment-cancellation:'||id||':request' FROM appointments;
 `);
 const db={query:pg.query.bind(pg),connect:async()=>({query:pg.query.bind(pg),release(){}})};
 const session={sessionId:8,crmV2ClientId:7};
 const writes=[];
 let template={...spec,status:'APPROVED',id:'10002'},fail=false,owned=true;
 const fetchImpl=async(url,init)=>{
   assert.equal(init.redirect,'error');
   if(url.includes('/phone_numbers'))return Response.json({data:owned?[{id:'10003'}]:[]});
   if(url.includes('/message_templates'))return Response.json({data:[template]});
   assert.equal(url,'https://graph.facebook.com/v26.0/10003/messages');
   writes.push(JSON.parse(init.body));
   if(fail)throw Error('synthetic lost response');
   return Response.json({messages:[{id:'wamid.test'}]});
 };
 const send=(appointmentId=1,clientId=7)=>notifyByTemplate({db,env,fetchImpl,appointmentId,clientId});
 assert.equal(await preference(db,{...session,sessionId:1}),null);
 const off=await preference(db,session);
 assert.equal(off.enabled,false);
 assert.equal(await send(),'ineligible');
 const on=await preference(db,session,{enabled:true,available:true,revision:off.revision});
 assert.equal(on.enabled,true);
 assert.equal(await send(1,8),'ineligible');
 const revoked=await preference(db,session,{enabled:false,available:false,revision:on.revision});
 assert.equal(revoked.enabled,false);
 assert.equal(await preference(db,session,{enabled:true,available:true,revision:off.revision}),null);
 assert.equal(await send(),'ineligible');
 await preference(db,session,{enabled:true,available:true,revision:revoked.revision});
 await pg.exec("UPDATE crm_v2_clients SET mobile_verified_at=now()+interval '1 second'");
 assert.equal(await send(),'ineligible');
 const updated=await preference(db,session);
 assert.equal(updated.enabled,false);
 assert.equal(await preference(db,session,{enabled:true,available:true,revision:off.revision}),null);
 await preference(db,session,{enabled:true,available:true,revision:updated.revision});
 assert.equal(await send(),'ineligible'); // Never send an old cancellation on later opt-in.
 await pg.exec(`UPDATE crm_audit_events SET metadata=metadata||jsonb_build_object('cancellationPermission',
   (SELECT max(id)::text FROM crm_audit_events WHERE entity_type='crm_v2_client'))
   WHERE entity_type='appointment'`);
 await pg.exec("INSERT INTO client_contacts VALUES('27820000001','whatsapp')");
 assert.equal(await send(),'ineligible');
 await pg.exec('TRUNCATE client_contacts');
 owned=false;
 assert.equal(await send(),'template_unavailable');
 owned=true;
 for(const change of [{status:'PENDING'},{category:'MARKETING'},{components:[]},{language:'fr'}]){
   const prev=template;template={...prev,...change};
   assert.equal(await send(),'template_unavailable');template=prev;
 }
 assert.equal(writes.length,0);
 assert.equal(await send(),'accepted');
 assert.equal(await send(),'blocked');
 assert.equal(writes[0].to,'27820000001');
 assert.deepEqual(writes[0].template.components[0].parameters.map(p=>p.text),['05 January 2027','10:00','Clinic closed.']);
 fail=true;
 await pg.exec(`UPDATE appointment_booking_approvals SET decided_at=decided_at-interval '1 minute' WHERE appointment_id=2;
 UPDATE crm_audit_events SET created_at=created_at-interval '1 minute' WHERE entity_type='appointment' AND entity_id=2`);
 await reconcile({db,env,fetchImpl});
 await reconcile({db,env,fetchImpl});
 assert.equal(await send(2),'blocked');
 assert.equal(await send(3),'blocked');
 assert.equal(writes.length,2);
 assert.deepEqual((await pg.query('SELECT state FROM whatsapp_booking_deliveries ORDER BY delivery_key')).rows,[{state:'accepted'},{state:'uncertain'}]);
 assert.equal((await pg.query('SELECT * FROM whatsapp_booking_pilot_admission')).rows.length,0);
});
