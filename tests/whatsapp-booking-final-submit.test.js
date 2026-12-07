'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const { createFixture } = require('./helpers/calendarCouplesCreationFixture');
const { createWebhookRouter } = require('../src/routes/webhook');
const { createWhatsAppBookingIntake } = require('../src/services/whatsAppBookingIntake');
const { createWhatsAppBookingNativeReview } = require('../src/services/whatsAppBookingNativeReview');
const { createWhatsAppBookingSubmission } = require('../src/services/whatsAppBookingSubmission');
const { createWhatsAppBookingSender } = require('../src/services/whatsAppBookingSender');
const { createWhatsAppBookingPilotAdmission } = require('../src/services/whatsAppBookingPilotAdmission');
const { dispatchBookingRequestAlerts } = require('../src/services/bookingRequestStaffAlerts');
const { PENDING_REPLY } = require('../src/services/whatsAppBookingRequestReceipt');

const mobile = '27820000001';
const acceptedAt = '2026-12-06T14:41:01.123456Z';
const now = Date.parse('2026-12-06T14:41:02Z');
const startsAt = '2099-10-26T06:30:00.000Z';
const endsAt = '2099-10-26T08:00:00.000Z';
const policy = { enabled:true, effectiveFrom:'2026-01-01T00:00:00Z', policyVersion:'fixture', rateBasisPoints:5000 };

async function prepareDb(f, { nativePostgres = false } = {}) {
  const read = (file) => readFileSync(path.join(__dirname, '../migrations', file), 'utf8');
  const migration = read('108_workspace_booking_request_resolution.sql');
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION create_client_booking_approval_hold()');
  const marker = 'FOR EACH ROW EXECUTE FUNCTION create_client_booking_approval_hold();';
  const end = migration.indexOf(marker, start);
  assert.ok(start >= 0 && end > start);
  await f.sql.exec(
    "ALTER TABLE locations ADD COLUMN name text; UPDATE locations SET name='Synthetic clinic';" +
    "ALTER TABLE appointments ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT NOW();" +
    "ALTER TABLE appointment_staff ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY;" +
    "ALTER TABLE appointment_services ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY;" +
    "ALTER TABLE booking_policy_acceptances ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY, ADD COLUMN IF NOT EXISTS service_text text, ADD COLUMN IF NOT EXISTS therapist_text text, ADD COLUMN IF NOT EXISTS preferred_date text, ADD COLUMN IF NOT EXISTS preferred_time text;" +
    "ALTER TABLE appointment_booking_approvals ADD COLUMN IF NOT EXISTS approver_staff_id bigint, ADD COLUMN IF NOT EXISTS approval_mode text, ADD COLUMN IF NOT EXISTS requested_client_id bigint, ADD COLUMN IF NOT EXISTS requested_crm_v2_client_id bigint, ADD COLUMN IF NOT EXISTS requested_client_phone text, ADD COLUMN IF NOT EXISTS requested_location_id bigint, ADD COLUMN IF NOT EXISTS requested_staff_id bigint, ADD COLUMN IF NOT EXISTS requested_staff_ids bigint[], ADD COLUMN IF NOT EXISTS requested_service_id bigint, ADD COLUMN IF NOT EXISTS requested_service_ids bigint[], ADD COLUMN IF NOT EXISTS requested_starts_at timestamptz, ADD COLUMN IF NOT EXISTS requested_ends_at timestamptz, ADD COLUMN IF NOT EXISTS requested_revision timestamptz;" +
    "CREATE TABLE booking_intents(phone text PRIMARY KEY,service_text text,therapist_text text,preferred_date text,preferred_time text,service_verified boolean,status text,policy_version text,policy_accepted_at timestamptz,policy_channel text,created_at timestamptz DEFAULT NOW(),updated_at timestamptz DEFAULT NOW());" +
    "ALTER TABLE client_contacts ADD COLUMN id bigint, ADD COLUMN is_primary boolean;" +
    (nativePostgres ? '' : "CREATE FUNCTION pg_advisory_xact_lock(integer, integer) RETURNS void LANGUAGE SQL AS 'SELECT NULL::void';") +
    "CREATE TABLE staff_operational_team_members(staff_id bigint,team_id bigint,active boolean);" +
    "CREATE TABLE staff_operational_teams(id bigint,display_name text,active boolean);" +
    "CREATE TABLE booking_request_coordination_scopes(admin_id bigint,scope_kind text,team_id bigint,receive_alerts boolean,active boolean);" +
    "ALTER TABLE staff_admin_accounts ADD COLUMN display_name text; UPDATE staff_admin_accounts SET display_name='Synthetic coordinator',business_role='owner',calendar_scope='all_business',permissions='{}' WHERE id=7;" +
    "INSERT INTO staff_admin_accounts(id,display_name,active,business_role,calendar_scope,permissions) VALUES(8,'Synthetic scoped staff',true,'booking_operator','own_staff','{}');"
  );
  await f.sql.exec(migration.slice(start, end + marker.length));
  await f.sql.exec(read('203_whatsapp_booking_deliveries.sql'));
  await f.db.query(
    "INSERT INTO crm_v2_clients(id,name,normalized_mobile,date_of_birth,gender,profile_status,mobile_verified_at,source) VALUES(55,'Synthetic client',$1,'1990-01-01','female','registered',NOW(),'fixture')",
    [mobile],
  );
}

function loadCommit(db, state) {
  const replacements = [
    ['../src/db/pool', { pool:db }],
    ['../src/services/bookingIntent', {
      getIntent:async (phone)=>(await db.query('SELECT * FROM booking_intents WHERE phone=$1',[phone])).rows[0],
      verifyService:async()=>({verified:true,canonicalName:'Synthetic Swedish'}),
    }],
    ['../src/services/adminAvailability', {
      checkAvailability:async()=>state.conflict?{status:'conflict'}:{status:'available',staff:{id:11},service:{id:81},startsAt,endsAt},
      checkAuthoritativeSchedule:async()=>({covered:true}),
      getConflicts:async()=>[],
    }],
    ['../src/services/clinicHours', { getDefaultActiveLocation:async()=>({id:1}) }],
    ['../src/services/assistantBookingHours', { checkAssistantBookingHours:async()=>({covered:true}) }],
    ['../src/services/bookingDepositPolicy', { loadPolicy:async()=>policy }],
  ];
  const originals = replacements.map(([modulePath, overrides]) => {
    const resolved = require.resolve(modulePath);
    const original = require(resolved);
    require.cache[resolved].exports = { ...original, ...overrides };
    return [resolved, original];
  });
  const resolved = require.resolve('../src/services/clientBookingCommit');
  const cached = require.cache[resolved];
  try {
    delete require.cache[resolved];
    return require(resolved).commitAcceptedClientBooking;
  } finally {
    for (const [modulePath, original] of originals) require.cache[modulePath].exports = original;
    delete require.cache[resolved];
    if (cached) require.cache[resolved] = cached;
  }
}

async function proveFinalSubmission(t, alertFails, nativeUrl = null) {
  const f = await createFixture({nativeUrl,morningOffer:true});
  let db = f.db;
  let connections;
  t.after(async () => {
    try { if (connections) await connections.end(); }
    finally { await f.close(); }
  });
  await prepareDb(f, { nativePostgres: Boolean(nativeUrl) });
  if (nativeUrl) {
    const schema = (await f.db.query('SELECT current_schema() AS name')).rows[0].name;
    assert.match(schema, /^calendar_couples_creation_\d+_\d+$/);
    const { Pool } = require('pg');
    connections = new Pool({connectionString:nativeUrl, options:'-c search_path=' + schema, max:6});
    db = connections;
    const { BOOKING_POLICY_VERSION } = require('../src/config/bookingPolicyAuthority');
    const priorAt = '2026-12-05T14:41:01.654321Z';
    const prior = [mobile, BOOKING_POLICY_VERSION, priorAt];
    await db.query(`
      INSERT INTO booking_intents(phone,service_text,therapist_text,preferred_date,preferred_time,
        service_verified,status,policy_version,policy_accepted_at,policy_channel,created_at,updated_at)
      VALUES ($1,'Synthetic Swedish','Synthetic practitioner A','2099-10-26','08:30',
        TRUE,'policy_accepted',$2,$3,'whatsapp',$3,$3)
    `, prior);
    const olderAcceptance = (await db.query(`
      INSERT INTO booking_policy_acceptances(phone,crm_v2_client_id,service_text,therapist_text,
        preferred_date,preferred_time,policy_version,accepted_at,policy_text_snapshot,channel)
      VALUES ($1,55,'Synthetic Swedish','Synthetic practitioner A','2099-10-26','08:30',
        $2,$3,'Original synthetic consent snapshot','whatsapp') RETURNING id
    `, prior)).rows[0];
    await db.query(`
      INSERT INTO whatsapp_booking_deliveries(delivery_key,fingerprint,state,provider_message_id)
      VALUES ('booking-request-button:' || $1,'${'0'.repeat(64)}','accepted','wamid.originalSynthetic')
    `, [olderAcceptance.id]);
    await db.query(`
      INSERT INTO crm_audit_events(action,entity_type,entity_id,metadata)
      VALUES ('synthetic.prior_acceptance','booking_policy_acceptance',$1,'{"record":"original"}')
    `, [olderAcceptance.id]);
  }
  const originalAcceptances = (await db.query('SELECT to_jsonb(p) AS snapshot FROM booking_policy_acceptances p ORDER BY p.id')).rows;
  const originalAudit = (await db.query("SELECT to_jsonb(a) AS snapshot FROM crm_audit_events a WHERE action='synthetic.prior_acceptance'")).rows;
  const state = {};
  const commitBooking = loadCommit(db,state);
  const errors = [];
  const queuedStaffAlerts = [];
  let staffDispatch;
  const dispatchStaffAlert = (input) => {
    staffDispatch = dispatchBookingRequestAlerts({ ...input, queueAlert:async (...args) => {
      queuedStaffAlerts.push(args);
      if (alertFails) throw new Error('synthetic Workspace provider failure');
      return { queued:1, accepted:1, failed:0 };
    }});
    return staffDispatch;
  };
  const { createMorningWelcomeOfferService, pricingHash } = require('../src/services/morningWelcomeOffer');
  const { quoteWhatsAppBooking } = require('../src/services/whatsAppBookingQuote');
  const pricing = await createMorningWelcomeOfferService({db}).quoteItems([
    {clientId:55,serviceId:81,staffId:11,startsAt,name:'Synthetic Swedish',category:'Massage',price:'590.00'},
  ]);
  const quote = quoteWhatsAppBooking({serviceId:81,staffId:11,startsAt,total:pricing.items[0].total,pricingHash:pricingHash(pricing),policy,now:new Date(now)});
  const review = { ...quote, status:'review',service:{name:'Synthetic Swedish'},practitioner:{name:'Synthetic practitioner A'},startsAt };
  const continuation = {
    issue:()=> 'isolated-review',
    resume:async()=>review,
    selectedMobile:()=>mobile,
  };
  const preciseClockDb = {
    async connect() {
      const client = await db.connect();
      return {
        release:client.release,
        query(sql,values) {
          // Replace only the staging clock, retaining the production INSERT and exact link.
          if (sql.includes('INSERT INTO booking_intents')) {
            assert.match(sql,/NOW\(\)/);
            sql = sql.replaceAll('NOW()', "TIMESTAMPTZ '" + acceptedAt + "'");
          } else if (nativeUrl && sql.includes('FOR UPDATE OF i,p')) {
            sql = sql.replaceAll('NOW()', "TIMESTAMPTZ '" + acceptedAt + "'");
          }
          return client.query(sql,values);
        },
      };
    },
  };
  const provider = {phoneNumberId:'12345',apiVersion:'v26.0',accessToken:'fixture'};
  const booking = {providerSecret:'synthetic provider',actionSecret:'synthetic action',phoneNumberId:provider.phoneNumberId,now};
  const admission = createWhatsAppBookingPilotAdmission({db,recipient:mobile,maximumAttempts:5,key:Buffer.alloc(32,1),clock:()=>now});
  const submit = createWhatsAppBookingSubmission({db:preciseClockDb,continuation,actionSecret:booking.actionSecret});
  const native = createWhatsAppBookingNativeReview({key:Buffer.alloc(32,2),continuation,submit,clock:()=>now});
  const messages = [];
  const sender = createWhatsAppBookingSender({db,provider,fingerprintKey:Buffer.alloc(32,3),enabled:true,
    authorizeDelivery:admission.authorizeDelivery,clock:()=>now,
    chat:{},
    fetchImpl:async(_url,request)=>{
      messages.push(JSON.parse(request.body));
      return Response.json({messages:[{id:'wamid.synthetic'+messages.length}]});
    },
  });
  const app = express();
  app.use((req,_res,next)=>{req.log={info(){},warn(){}};next();});
  app.use(createWebhookRouter({
    booking,admission,
    receiveBooking:createWhatsAppBookingIntake({db,dispatchStaffAlert,commitBooking:async(...args)=>{
      try { return await commitBooking(...args); }
      catch (error) { errors.push(error); throw error; }
    }}),
    receiveNativeReview:(raw,signature,configuration)=>native.receive(raw,signature,configuration,sender.deliverRequestButton,sender.deliverBookingMenu),
    ...sender,
  }));
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const tap = async (eventId,buttonId) => {
    const raw = JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
      messaging_product:'whatsapp',metadata:{phone_number_id:provider.phoneNumberId},
      messages:[{id:eventId,from:mobile,timestamp:String(now/1000),type:'interactive',
        interactive:{type:'button_reply',button_reply:{id:buttonId}}}],
    }}]}]});
    const signature = 'sha256='+createHmac('sha256',booking.providerSecret).update(raw).digest('hex');
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/webhook',{
      method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':signature},body:raw,
    });
    await response.text();
    return response.status;
  };

  const terms = native.issue({recipient:mobile,crmV2ClientId:55,serviceId:81,staffId:11,startsAt,
    reviewHash:quote.reviewHash,inboundAt:now/1000,expires:now/1000+900});
  assert.ok(terms);
  if (nativeUrl) {
    // Use separate pooled connections for overlapping provider retries. A send
    // racing the existing claimed delivery may return 503 until its receipt is saved.
    const statuses = await Promise.all([tap('wamid.terms',terms),tap('wamid.terms',terms)]);
    assert.ok(statuses.includes(200) && statuses.every(status => status===200 || status===503), errors.at(-1)?.message);
    assert.equal(await tap('wamid.terms',terms),200,errors.at(-1)?.message);
  } else {
    assert.equal(await tap('wamid.terms',terms),200,errors.at(-1)?.message);
  }
  const termsRow = (await db.query('SELECT accepted_at::text,appointment_id FROM booking_policy_acceptances ORDER BY id DESC LIMIT 1')).rows[0];
  assert.match(termsRow.accepted_at,/\.123456/);
  assert.equal(termsRow.appointment_id,null);
  assert.equal((await db.query('SELECT id FROM appointments')).rows.length,0);
  assert.equal(messages.length,1);
  assert.equal(staffDispatch,undefined);
  const request = messages[0].interactive.action.buttons[0].reply;
  assert.equal(request.title,'Request appointment');
  if (nativeUrl) {
    const statuses = await Promise.all([tap('wamid.request',request.id),tap('wamid.request',request.id)]);
    assert.ok(statuses.includes(200) && statuses.every(status => status===200 || status===503), errors.at(-1)?.message);
  } else {
    assert.equal(await tap('wamid.request',request.id),200,errors.at(-1)?.message);
  }
  assert.ok(staffDispatch);
  if (alertFails) await assert.rejects(staffDispatch,/synthetic Workspace provider failure/);
  else assert.equal((await staffDispatch).recipients,1);
  assert.equal(await tap('wamid.request',request.id),200,errors.at(-1)?.message);
  assert.deepEqual(errors, []);
  assert.equal(messages.length,2);
  assert.equal(messages[1].text.body,PENDING_REPLY);
  assert.doesNotMatch(messages[1].text.body,/deposit|payment|https?:\/\/|confirmed/i);
  const { rows } = await db.query(
    'SELECT a.id,r.status,r.requested_revision=a.updated_at AS current_revision FROM appointments a JOIN appointment_booking_approvals r ON r.appointment_id=a.id JOIN booking_policy_acceptances p ON p.appointment_id=a.id',
  );
  assert.equal(rows.length,1);
  assert.equal(rows[0].status,'pending');
  assert.equal(rows[0].current_revision,true);
  assert.equal((await db.query('SELECT id FROM appointments')).rows.length,1);
  assert.equal((await db.query("SELECT delivery_key FROM whatsapp_booking_deliveries WHERE state='accepted' AND delivery_key LIKE 'booking-pending:%'")).rows.length,1);

  assert.deepEqual(queuedStaffAlerts,[['booking_request:'+rows[0].id,{adminIds:[7]}]]);
  if (nativeUrl) {
    const acceptanceHistory = (await db.query('SELECT to_jsonb(p) AS snapshot FROM booking_policy_acceptances p ORDER BY p.id')).rows;
    assert.equal(acceptanceHistory.length,2);
    assert.deepEqual(acceptanceHistory.slice(0,1),originalAcceptances);
    assert.deepEqual((await db.query("SELECT to_jsonb(a) AS snapshot FROM crm_audit_events a WHERE action='synthetic.prior_acceptance'")).rows,originalAudit);
  }
}

for (const alertFails of [false, true]) {
  test('a signed request keeps one durable hold and acknowledgement when staff delivery ' + (alertFails ? 'fails' : 'succeeds'),
    (t) => proveFinalSubmission(t, alertFails));
}

const nativeUrl = process.env.TEST_CALENDAR_COUPLES_DATABASE_URL;
test('expired verified WhatsApp review recovers once under concurrent callbacks in native PostgreSQL',
  { skip: !nativeUrl }, t => proveFinalSubmission(t, false, nativeUrl));
