'use strict';
const {Pool}=require('pg');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createRecovery,eligible}=require('../src/services/workspaceRecovery');
const {resolveCalendarAuthority}=require('../src/services/calendarAuthorization');
const {renderRecovery,script}=require('../src/presentation/workspaceRecoveryUx');

async function main() {
  const connectionString=process.env.TEST_RECOVERY_DATABASE_URL;
  assert(connectionString,'Isolated synthetic database required');
  const schema='recovery_'+process.pid;
  const root=new Pool({connectionString});
  const db=new Pool({connectionString,options:'-c search_path='+schema});
  await root.query('CREATE SCHEMA '+schema);
  try {
    await db.query(`
    CREATE TABLE staff(id bigint primary key,status text);
    CREATE TABLE staff_admin_accounts(id bigint primary key,staff_id bigint,display_name text,active boolean,
      role text,business_role text,permissions jsonb,calendar_scope text,service_scope text);
    INSERT INTO staff_admin_accounts VALUES(1,null,'Synthetic lead',true,'admin','owner',
      '{"appointment:view":true,"appointment:create":true,"client:lookup":true,"client:manage":true,"payment:view":true,"booking:update":true}',
      'all_business','all_services'),(2,null,'Restricted',true,'staff','tenant_practitioner','{}','own','own_services');
    CREATE TABLE crm_v2_clients(id bigint primary key,name text,status text,normalized_mobile text,mobile_verified_at timestamptz);
    INSERT INTO crm_v2_clients VALUES(4,'Test Client','active',null,null),(5,'Other','active',null,null);
    CREATE TABLE crm_v2_client_relationships(client_id bigint,relationship_type text,owner_staff_id bigint,status text);
    INSERT INTO crm_v2_client_relationships VALUES (4,'clinic',null,'active');
    CREATE TABLE appointments(id bigint primary key,crm_v2_client_id bigint,client_id bigint,status text,
     starts_at timestamptz,created_at timestamptz,title text,currency text,total_price numeric);
    INSERT INTO appointments SELECT i,CASE WHEN i IN (4,6) THEN 5 ELSE 4 END,null,
     CASE WHEN i<3 OR i=4 THEN 'cancelled' WHEN i=3 THEN 'no_show' ELSE 'confirmed' END,
     now()+interval '4 days',now(),'Swedish massage','ZAR',590 FROM generate_series(1,7)i;
    CREATE TABLE appointment_status_history(id bigint primary key,appointment_id bigint,to_status text,from_status text,
     changed_by text,changed_at timestamptz,reason text);
    INSERT INTO appointment_status_history SELECT id,id,status,'scheduled','admin:1',now()-interval '1 hour','Closed for the holidays'
     FROM appointments WHERE id<5;
    CREATE TABLE appointment_booking_approvals(appointment_id bigint,status text,decision_note text);
    INSERT INTO appointment_booking_approvals VALUES(2,'declined','request_cancelled_by_client');
    CREATE TABLE appointment_group_members(appointment_id bigint);
    CREATE TABLE appointment_services(appointment_id bigint, service_id bigint,service_name_snapshot text, position int);
    INSERT INTO appointment_services SELECT id,CASE WHEN id=7 THEN 42 ELSE 10 END,'Swedish massage',1 FROM appointments;
    CREATE TABLE appointment_staff(appointment_id bigint,staff_name_snapshot text,position int);
    INSERT INTO appointment_staff SELECT id,'Synthetic therapist',1 FROM appointments;`);
    await db.query(fs.readFileSync('migrations/207_workspace_recovery_events.sql','utf8'));
    await db.query(fs.readFileSync('migrations/208_workspace_recovery_waived.sql','utf8'));
    await db.query(`INSERT INTO appointments VALUES(8,4,null,'cancelled',now(),now(),'Earlier case','ZAR',500);
      INSERT INTO appointment_status_history VALUES (8,8,'cancelled','scheduled','admin:1','2026-11-30 21:59:59Z','Earlier');
      UPDATE appointment_status_history SET changed_at='2026-11-30 22:00:00Z' WHERE id=1;`);
    const service=createRecovery(db,{getSummary:async({appointmentId})=>({available:true,deposit:String(appointmentId)==='1'?
      {state:'received',amount:'295.00'}:{state:'pending'}})});
    const p=await resolveCalendarAuthority(db,1);
    assert(eligible(p));
    await assert.rejects(service.list(null),{recoveryStatus:403});
    await db.query('CREATE TABLE booking_request_coordination_scopes(admin_id bigint,active boolean,scope_kind text,team_id bigint);CREATE TABLE staff_operational_teams(id bigint,display_name text,active boolean);INSERT INTO booking_request_coordination_scopes VALUES(1,true,\'team\',3)');
    await assert.rejects(service.list({...p,business_role:'business_admin'}),{recoveryStatus:403});
    const list=await service.list(p);
    assert.equal(list.counts.open,3);
    assert(!list.items.some(i=>i.id==='8'));
    await assert.rejects(service.save(1,{history:'8',client:'4',revision:'0',assigned:'',reminder:'',replacement:'',note:'',reopening:false,state:'waived',confirmWaiver:true}),{recoveryStatus:409});
    assert.equal(list.counts.due,1);
    assert.equal(list.items[0].origin,'Clinic');
    assert.equal(list.items.find(i=>i.id==='2').origin,'Client');
    assert.deepEqual(list.items[0].matches.map(m=>m.id),['5']);
    assert.match(renderRecovery(list),/Deposit received/);
    assert.match(renderRecovery(list),/awaiting verification/);
    if(process.env.RECOVERY_SYNTHETIC_DIR){
      fs.writeFileSync(process.env.RECOVERY_SYNTHETIC_DIR+'/index.html',renderRecovery(list));
      fs.writeFileSync(process.env.RECOVERY_SYNTHETIC_DIR+'/recovery.js',script());
    }
    const action={replacement:'',reminder:'',history:'1',client:'4',revision:'0',assigned:'1',state:'waiting',note:'<b>Example</b>',reopening:true};
    await assert.rejects(service.save(2,action),{recoveryStatus:403});
    await assert.rejects(service.save(1,{...action,assigned:'2'}),{recoveryStatus:403});
    await assert.rejects(service.save(1,{...action,client:'5'}),{recoveryStatus:409});
    for(const replacement of ['6','7']) await assert.rejects(service.save(1,{...action,state:'rebooked',replacement}),{recoveryStatus:409});
    const results=await Promise.allSettled([service.save(1,action),service.save(1,action)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.recoveryStatus,409);
    const mine=await service.list(p,'mine');
    assert.equal(mine.items.length,1);
    assert.equal(mine.counts.due,0);
    assert.match(renderRecovery(mine),/&lt;b&gt;/);
    await service.save(1,{...action,revision:mine.items[0].revision,state:'rebooked',replacement:'5'});
    const done=await service.list(p,'history');
    assert.equal(done.items[0].log.length,2);
    assert.equal(done.counts.open,2);
    assert.equal(done.rebooked,1);
    const waiver={...action,history:'2',state:'waived',note:''};
    await assert.rejects(service.save(1,waiver),{recoveryStatus:422});
    await service.save(1,{...waiver,confirmWaiver:true});
    const resolved=await service.list(p,'history');
    assert.equal(resolved.counts.open,1);
    assert.equal(resolved.rebooked,1);
    assert.equal(resolved.counts.history,2);
    assert.equal(resolved.items.find(i=>i.state==='waived').log[0].note,'');
    assert.equal((await db.query('SELECT count(*) FROM appointment_status_history')).rows[0].count,'5');
    if(process.env.RECOVERY_SYNTHETIC_DIR){
      const example=resolved.items.find(i=>i.state==='rebooked');
      Object.assign(example,{replacement_id:779,canWaiveReplacement:true});
      fs.writeFileSync(process.env.RECOVERY_SYNTHETIC_DIR+'/resolved.html',renderRecovery(resolved));
    }
    console.log('Recovery PostgreSQL proof passed');
  }finally{
    await db.end();
    await root.query('DROP SCHEMA '+schema+' CASCADE');
    await root.end();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
