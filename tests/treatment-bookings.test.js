const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const {pool} = require('../src/db/pool');
const {createWorkspaceServicesService} = require('../src/services/workspaceServices');
const {createCalendarCreateBookingService} = require('../src/services/calendarCreateBooking');
const {createWorkspaceAppointmentNotesService} = require('../src/services/workspaceAppointmentNotes');
const {createMyShilohBookingService} = require('../src/services/myShilohBooking');
const {createWhatsAppBookingChoices} = require('../src/services/whatsAppBookingChoices');

test('pause one assigned treatment, preserve existing authority, resume with a fresh revision',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const db={query:async(sql,args)=>{
    const result=await pg.query(sql,args);
    return {...result,rowCount:result.rows.length};
  },connect:async()=>({...db,release(){}})};
  t.mock.method(pool,'query',db.query);
  await pg.exec(`
    CREATE TABLE staff(id bigint primary key,display_name text,status text default 'active',resource_type text default 'practitioner',business_role text default 'employee_practitioner',client_bookable boolean default true);
    INSERT INTO staff(id,display_name) VALUES(1,'Robin'),(2,'Sam'),(3,'Room'),(4,'Tenant');
    UPDATE staff SET resource_type='business_resource',client_bookable=false WHERE id=3;
    UPDATE staff SET business_role='tenant_practitioner' WHERE id=4;
    CREATE TABLE staff_admin_accounts(id bigint primary key,staff_id bigint,business_role text,calendar_scope text,service_scope text,permissions jsonb,active boolean default true,role text,display_name text);
    INSERT INTO staff_admin_accounts(id,staff_id,business_role,calendar_scope,service_scope,permissions) VALUES
      (10,NULL,'owner','all_business','all_services','{"services:view":true,"services:manage":true,"staff:view":true,"staff:manage":true,"appointment:create":true,"client:lookup":true}'),
      (11,1,'employee_practitioner','own_appointments','own_services','{"calendar:booking:cancel":true}'),
      (12,2,'employee_practitioner','own_appointments','own_services','{"calendar:booking:cancel":true}'),
      (13,NULL,'owner','all_business','all_services','{"staff:view":true}'),
      (14,4,'tenant_practitioner','own_appointments','own_services','{"services:manage":true,"calendar:booking:cancel":true}');
    CREATE TABLE services(id bigint primary key,name text,status text default 'active',duration_minutes int default 60,deleted_at timestamp,external_source text,external_id text,price numeric default 500,variable_price boolean default false,category_id bigint,processing_time_minutes int,extra_time_minutes int);
    INSERT INTO services(id,name) VALUES (5,'Example treatment'),(6,'Private treatment');
    ALTER TABLE staff ADD COLUMN scheduling_type text,ADD COLUMN calendar_scope text;
    ALTER TABLE services ADD COLUMN display_price text,ADD COLUMN customer_description text,ADD COLUMN booking_note text;
    CREATE TABLE service_categories(id bigint,name text,status text,display_order int);
    CREATE TABLE service_visibility_policies(service_id bigint,owner_staff_id bigint,visibility_scope text);
    INSERT INTO service_visibility_policies VALUES(6,4,'tenant_private');
    CREATE TABLE service_packages(id bigint,session_service_id bigint,status text);
    CREATE TABLE staff_services(staff_id bigint,service_id bigint,primary key(staff_id,service_id));
    INSERT INTO staff_services VALUES(1,5),(2,5),(3,5),(4,5),(1,6);
    CREATE TABLE appointments(id bigint primary key,notes text,updated_at timestamptz default now(),client_id bigint,status text default 'confirmed');
    CREATE TABLE locations(id bigint,status text);
    INSERT INTO locations VALUES (1,'active');
    CREATE TABLE appointment_staff(id serial primary key,appointment_id bigint,staff_id bigint,position int);
    CREATE TABLE appointment_services(id serial primary key,appointment_id bigint,service_id bigint,position int);
    INSERT INTO appointments(id,notes) VALUES (7,'Fictional'),(8,'Other'),(9,'New');
    INSERT INTO appointment_staff(appointment_id,staff_id) VALUES(7,1),(8,2);
    INSERT INTO appointment_services(appointment_id,service_id) VALUES(7,5),(8,5);
    UPDATE appointments SET client_id=id+100;
    CREATE TABLE crm_audit_events(actor_admin_id bigint,action text,entity_type text,entity_id bigint,metadata jsonb);
    UPDATE staff SET scheduling_type='regular';
    ALTER TABLE appointments ADD COLUMN starts_at timestamptz, ADD COLUMN ends_at timestamptz;
    CREATE TABLE public_holidays(holiday_date date,name text,country_code text,observed boolean);
    CREATE TABLE location_hours_exceptions(location_id bigint,exception_date date,exception_type text,starts_local time,ends_local time);
    CREATE TABLE location_working_hours(location_id bigint,day_of_week int,active boolean,starts_local time,ends_local time);
    INSERT INTO location_working_hours VALUES(1,2,true,'09:00','11:00');
    CREATE TABLE staff_working_hours(LIKE location_working_hours,staff_id bigint);
    CREATE TABLE staff_recurring_day_closures(staff_id bigint,location_id bigint,day_of_week int);
    CREATE TABLE staff_schedule_exceptions(LIKE location_hours_exceptions,staff_id bigint);
    CREATE TABLE calendar_blocks(staff_id bigint,starts_at timestamptz,ends_at timestamptz);
    CREATE TABLE appointment_booking_approvals(appointment_id bigint,proposed_staff_ids bigint[],status text,proposal_expires_at timestamptz,proposed_starts_at timestamptz,proposed_ends_at timestamptz);
    BEGIN;
    ${readFileSync(require.resolve('../migrations/210_staff_treatment_booking.sql'),'utf8')}
    COMMIT;
  `);
  const service=createWorkspaceServicesService({db});
  const online=createMyShilohBookingService({db,catalogueProvider:async()=>[{id:5,name:'Example treatment'}],depositPolicy:{loadPolicy:async()=>({rateBasisPoints:1000})}});
  const chat=createWhatsAppBookingChoices({db,service:online,authorizeOwner:async()=>true,continuation:{issue(){},resume(){}}});
  const calendar=createCalendarCreateBookingService({db});
  const notes=createWorkspaceAppointmentNotesService({db});
  const profile=()=>service.bookingPairs({adminId:10,staffId:1});
  const services=()=>service.bookingPairs({adminId:10,serviceId:5});
  const first=await profile();
  assert.equal(first.length,1);
  assert.deepEqual((await services()).map(r=>Number(r.staff_id)),[1,2]);
  const staff=require('../src/services/workspaceStaff').createWorkspaceStaffService({db});
  const env={SHILOH_CALENDAR_READONLY_UX_ENABLED:'true',SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED:'true'};
  const noAccess={resolveAccess:async()=>null,resolveManageAccess:async()=>null};
  const personPage=require('../src/routes/workspaceStaff').createWorkspaceStaffDetailHandler({
    env,service:staff,bookingService:service,accessService:noAccess,clientAccessService:noAccess,
  });
  const servicePage=require('../src/routes/workspaceServices').createWorkspaceServiceDetailHandler({
    env,service,clientAccessService:noAccess,staffAccessService:noAccess,
  });
  async function html(handler,id,adminId=10){
    const res={setHeader(){},type(){return this;},status(n){this.code=n;return this;},send(body){return body;}};
    const output=await handler({params:{id},staffBrowserSession:{adminId}},res);
    assert.equal(res.code,200);
    return output;
  }
  assert.doesNotMatch(await html(personPage,3),/data-treatment-bookings/);
  assert.doesNotMatch(await html(personPage,4),/data-treatment-bookings/);
  assert.doesNotMatch(await html(personPage,1,13),/data-treatment-bookings/);
  const original=await notes.get({adminId:11,appointmentId:7});
  async function verify(enabled) {
    for(const body of [await html(personPage,1),await html(servicePage,5)]){
      assert.ok(body.includes('data-service="5" data-person="1"'));
      assert.ok(body.includes('data-enable="'+String(!enabled)+'"'));
      assert.ok(!body.includes('data-service="6" data-person="1"'));
    }
    assert.equal((await profile())[0].new_bookings,enabled);
    assert.equal((await services())[0].new_bookings,enabled);
    const window=await require('../src/services/availabilityService').listAvailableSlots({
      date:'2030-10-15',staffId:1,serviceId:5,locationId:1,intervalMinutes:15,
    });
    assert.equal(window.status,enabled?'available':'not_eligible');
    assert.equal(window.slots.length,enabled?5:0);
    const choices=await online.practitioners({serviceId:5});
    assert.deepEqual(choices.practitioners.map(p=>p.id).sort(),enabled?[1,2]:[2]);
    const reply=await chat({session:{crmV2ClientId:22},serviceId:5});
    assert.deepEqual(reply.choices.map(p=>p.id).sort(),enabled?[1,2]:[2]);
    const options=await calendar.listBookableOptions(10);
    assert.equal(options.services.find(s=>s.id===5).staffIds.includes(1),enabled);
    const clients=await require('../src/services/staffAdminScope').filterClientsForAdminScope(
      {staff_id:1,calendar_scope:'own_appointments',service_scope:'own_services'},[{id:107},{id:108}]);
    assert.deepEqual(clients,[{id:107}]);
    assert.deepEqual(await notes.get({adminId:11,appointmentId:7}),original);
    for(const adminId of [12,13,14]) await assert.rejects(notes.get({adminId,appointmentId:7}));
    await assert.rejects(notes.get({adminId:11,appointmentId:8}));
  }
  await verify(true);
  const input={adminId:10,staffId:1,serviceId:5,expectedRevision:first[0].booking_revision,enabled:false,requestId:'fixture-01'};
  const save=options=>service.setTreatmentBookings({...input,...options});
  for(const adminId of [11,12,13,14,99]) await assert.rejects(save({adminId}),{httpStatus:403});
  for(const staffId of [3,4,99]) await assert.rejects(save({staffId}),{httpStatus:409});
  await assert.rejects(save({serviceId:6}),{httpStatus:409});
  await pg.exec('ALTER TABLE crm_audit_events ADD CONSTRAINT reject_write CHECK(false)');
  await assert.rejects(save({}),{code:'23514'});
  assert.equal((await profile())[0].new_bookings,true);
  await pg.exec('ALTER TABLE crm_audit_events DROP CONSTRAINT reject_write');
  const paused=await save({});
  await verify(false);
  const pending=await require('../src/services/clientBookingApproval').canonicalWindowAvailable(db,{staffId:1,serviceId:5,locationId:1});
  assert.equal(pending.ok,false);
  await assert.rejects(save({}),{httpStatus:409});
  await assert.rejects(online.slots({serviceId:5,staffId:1}),{code:'BOOKING_PRACTITIONER_CHANGED'});
  await assert.rejects(pg.exec('UPDATE appointment_staff SET staff_id=1 WHERE appointment_id=8'),{code:'23514'});
  await pg.exec('INSERT INTO appointment_services(appointment_id,service_id) VALUES(9,5)');
  await assert.rejects(pg.exec('INSERT INTO appointment_staff(appointment_id,staff_id) VALUES(9,1)'),{code:'23514'});
  await pg.exec('DELETE FROM appointment_services WHERE appointment_id=9; INSERT INTO appointment_staff(appointment_id,staff_id) VALUES(9,1)');
  await assert.rejects(pg.exec('INSERT INTO appointment_services(appointment_id,service_id) VALUES(9,5)'),{code:'23514'});
  await save({enabled:true,expectedRevision:paused.revision,requestId:'fixture-02'});
  await verify(true);
  await pg.exec("INSERT INTO location_hours_exceptions VALUES(1,'2030-10-15','closed',NULL,NULL)");
  const closed=await require('../src/services/availabilityService').listAvailableSlots({
    date:'2030-10-15',staffId:1,serviceId:5,locationId:1,intervalMinutes:15,
  });
  assert.equal(closed.status,'no_slots');
  await pg.exec('DELETE FROM location_hours_exceptions');
  await assert.rejects(save({}),{httpStatus:409});
  await pg.exec('INSERT INTO appointment_services(appointment_id,service_id) VALUES(9,5); UPDATE appointment_staff SET staff_id=2 WHERE appointment_id=7');
  await assert.rejects(notes.get({adminId:11,appointmentId:7}));
  assert.equal((await pg.query('SELECT * FROM crm_audit_events')).rows.length,2);
  const latest=(await profile())[0];
  await pg.exec('DELETE FROM staff_services WHERE staff_id=1 AND service_id=5; INSERT INTO staff_services(staff_id,service_id) VALUES(1,5)');
  await assert.rejects(save({expectedRevision:latest.booking_revision}),{httpStatus:409});
  for (const pair of await services()) {
    await save({staffId:pair.staff_id,expectedRevision:pair.booking_revision,requestId:'last-off-'+pair.staff_id});
  }
  assert.deepEqual(await online.catalogue(),[]);
  await assert.rejects(online.practitioners({serviceId:5}),{code:'BOOKING_SERVICE_NOT_BOOKABLE'});
  assert.equal((await chat({session:{crmV2ClientId:22},serviceId:5})).status,'unavailable');
  await pg.exec('UPDATE staff_admin_accounts SET active=false WHERE id=10');
  assert.deepEqual(await profile(),[]);
  await assert.rejects(save({}),{httpStatus:403});
});

test('treatment endpoint preserves actor, same origin, CSRF and session checks',async t=>{
  const app=require('express')();
  const {createWorkspaceServicesMutationRouter}=require('../src/routes/workspaceServicesMutations');
  let executed=0;
  app.use(require('express').json());
  app.use('/calendar/services',createWorkspaceServicesMutationRouter({
    env:{SHILOH_CALENDAR_READONLY_UX_ENABLED:'true',SHILOH_STAFF_BROWSER_SESSION_CALENDAR_BRIDGE_ENABLED:'true'},
    sessionService:{validateSessionToken:async token=>({ok:token==='example',adminId:10}),validateCsrfToken:(_,token)=>token==='fixture'},
    service:{async setTreatmentBookings(input){executed++;assert.equal(input.adminId,10);return {enabled:false};}},
  }));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const send=async extra=>(await fetch(origin+'/calendar/services/5/practitioners/1/bookings',{
    method:'POST',headers:{origin,'content-type':'application/json',cookie:'shiloh_staff_session=example','x-shiloh-csrf-token':'fixture',...extra},body:'{"adminId":99,"enabled":false}',
  })).status;
  assert.equal(await send({origin:'https://other.invalid'}),403);
  assert.equal(await send({cookie:''}),401);
  assert.equal(await send({'x-shiloh-csrf-token':''}),403);
  assert.equal(await send({}),200);
  assert.equal(executed,1);
});
