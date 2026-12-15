'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const {
  validEndpoint,
  isUnsafeNetworkAddress,
  boundedPushTimeoutMs,
  resolveSafePushEndpoint,
  createPinnedLookup,
  parseVapid,
  vapidAuthorization,
  createMyShilohPushService,
} = require('../src/services/myShilohPush');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function vapidFixture() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.alloc(32, 7));
  return {
    MY_SHILOH_VAPID_PUBLIC_KEY: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'),
    MY_SHILOH_VAPID_PRIVATE_KEY: ecdh.getPrivateKey().toString('base64url'),
    MY_SHILOH_VAPID_SUBJECT: 'mailto:notifications@example.test',
  };
}

test('My Shiloh VAPID authorization is bounded to the push-service origin', () => {
  const env = vapidFixture();
  const vapid = parseVapid(env);
  assert.equal(vapid.publicKey, env.MY_SHILOH_VAPID_PUBLIC_KEY);
  const authorization = vapidAuthorization(
    'https://push.example.test/send/device-id',
    vapid,
    () => new Date('2026-09-23T06:00:00.000Z'),
  );
  assert.match(authorization, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/);
  const token = authorization.match(/^vapid t=([^,]+)/)[1];
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(payload.aud, 'https://push.example.test');
  assert.equal(payload.sub, 'mailto:notifications@example.test');
});

test('push endpoints reject local, literal-IP, credentialed and non-standard-port destinations', () => {
  assert.equal(validEndpoint('https://push.example.test/send/device-id'), 'https://push.example.test/send/device-id');
  assert.equal(validEndpoint('http://push.example.test/send/device-id'), null);
  assert.equal(validEndpoint('https://localhost/send/device-id'), null);
  assert.equal(validEndpoint('https://127.0.0.1/send/device-id'), null);
  assert.equal(validEndpoint('https://user:pass@push.example.test/send/device-id'), null);
  assert.equal(validEndpoint('https://push.example.test:8443/send/device-id'), null);
});

test('push endpoint resolution rejects private or mixed network destinations before any request', async () => {
  await assert.rejects(
    resolveSafePushEndpoint('https://push.example.test/send/device-id', async () => [{ address: '10.0.0.8', family: 4 }]),
    error => error.code === 'PUSH_ENDPOINT_UNSAFE',
  );
  await assert.rejects(
    resolveSafePushEndpoint('https://push.example.test/send/device-id', async () => [
      { address: '142.250.74.78', family: 4 },
      { address: '192.168.1.8', family: 4 },
    ]),
    error => error.code === 'PUSH_ENDPOINT_UNSAFE',
  );
  const resolved = await resolveSafePushEndpoint(
    'https://push.example.test/send/device-id',
    async () => [{ address: '142.250.74.78', family: 4 }],
  );
  assert.equal(resolved.address, '142.250.74.78');
  assert.equal(resolved.family, 4);
});

test('pinned push lookup supports Node 24 single-address and all-address lookup shapes', async () => {
  const lookup = createPinnedLookup('142.250.74.78', 4);
  await new Promise((resolve, reject) => {
    lookup('push.example.test', { all: true }, (error, addresses) => {
      if (error) return reject(error);
      assert.deepEqual(addresses, [{ address: '142.250.74.78', family: 4 }]);
      resolve();
    });
  });
  await new Promise((resolve, reject) => {
    lookup('push.example.test', { all: false }, (error, address, family) => {
      if (error) return reject(error);
      assert.equal(address, '142.250.74.78');
      assert.equal(family, 4);
      resolve();
    });
  });
});

test('push network safeguards cover private IPv4 and IPv6 ranges and bound request time', () => {
  for (const address of ['10.0.0.1', '127.0.0.1', '169.254.1.1', '172.16.0.1', '192.168.1.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isUnsafeNetworkAddress(address), true, address);
  }
  assert.equal(isUnsafeNetworkAddress('142.250.74.78'), false);
  assert.equal(isUnsafeNetworkAddress('2607:f8b0:4006:81a::200e'), false);
  assert.equal(boundedPushTimeoutMs({ MY_SHILOH_PUSH_TIMEOUT_MS: '100' }), 1000);
  assert.equal(boundedPushTimeoutMs({ MY_SHILOH_PUSH_TIMEOUT_MS: '5000' }), 5000);
  assert.equal(boundedPushTimeoutMs({ MY_SHILOH_PUSH_TIMEOUT_MS: '60000' }), 15000);
  assert.equal(boundedPushTimeoutMs({ MY_SHILOH_PUSH_TIMEOUT_MS: 'not-a-number' }), 5000);
});

test('push schema is client-bound delivery state, not a second business authority', () => {
  const migration = read('migrations/149_my_shiloh_push_notifications.sql');
  assert.match(migration, /REFERENCES crm_v2_clients\(id\) ON DELETE RESTRICT/);
  assert.match(migration, /my_shiloh_push_subscriptions/);
  assert.match(migration, /my_shiloh_push_notifications/);
  assert.match(migration, /category IN \('appointment','forms','payment','voucher','rewards','system'\)/);
  assert.doesNotMatch(migration, /marketing|promotional|client_name|mobile_number|appointment_status|payment_state/i);
});

test('push delivery takes the newest unread events and advances the cursor past older events', async () => {
  const calls = [];
  const service = createMyShilohPushService({ db: { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.includes('FROM my_shiloh_push_subscriptions')) return { rows: [{ id: 4, last_notification_id: 10 }] };
    if (sql.includes('FROM my_shiloh_push_notifications')) return { rowCount: 2, rows: [
      { id: 30, category: 'appointment', title: 'Latest', body: 'Latest booking update', created_at: '2026-09-27T14:40:00Z', target_path: '/my-shiloh/#bookings' },
      { id: 29, category: 'appointment', title: 'Earlier', body: 'Earlier booking update', created_at: '2026-09-27T14:39:00Z', target_path: '/my-shiloh/#bookings' },
    ] };
    return { rowCount: 1, rows: [] };
  } } });
  const result = await service.pending({ crmV2ClientId: 7, endpoint: 'https://push.example.test/device' });
  assert.deepEqual(result.notifications.map(item => item.id), [29, 30]);
  assert.match(calls[1].sql, /ORDER BY id DESC\s+LIMIT/);
  assert.deepEqual(calls[2].params.slice(0, 2), [4, 30]);
});

test('new push subscriptions start after existing notification history', () => {
  const push = read('src/services/myShilohPush.js');
  assert.match(push, /SELECT MAX\(id\) FROM my_shiloh_push_notifications WHERE crm_v2_client_id=\$1/);
});

test('old or multiple queued events show one safe alert instead of contradictory appointment alerts', async () => {
  const handlers = {};
  const shown = [];
  let notices = [];
  const context = {
    self: {
      addEventListener: (type, handler) => { handlers[type] = handler; },
      registration: {
        pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example.test/device' }) },
        showNotification: async (title, options) => { shown.push({ title, ...options }); },
      },
      navigator: {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ notifications: notices }) }),
    indexedDB: { open: () => { throw new Error('Badge storage unavailable in test'); } },
    URL,
    Date,
  };
  vm.runInNewContext(read('public/my-shiloh/sw.js'), context);
  const wake = async () => {
    let pending;
    handlers.push({ waitUntil: (promise) => { pending = promise; } });
    await pending;
  };
  const fresh = { id: 30, title: 'Appointment confirmed', body: 'Confirmed', targetPath: '/my-shiloh/#bookings', createdAt: new Date().toISOString() };
  notices = [{ ...fresh, id: 29, title: 'Appointment cancelled' }, fresh];
  await wake();
  assert.deepEqual(shown.map(item => item.title), ['My Shiloh updates']);
  assert.match(shown[0].body, /latest booking details/);
  shown.length = 0;
  notices = [{ ...fresh, createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() }];
  await wake();
  assert.deepEqual(shown.map(item => item.title), ['My Shiloh updates']);
  shown.length = 0;
  notices = [fresh];
  await wake();
  assert.deepEqual(shown.map(item => item.title), ['Appointment confirmed']);
});

test('push subscription routes stay behind the verified My Shiloh session and CSRF boundary', () => {
  const route = read('src/routes/myShiloh.js');
  assert.match(route, /router\.get\('\/my-shiloh\/api\/push\/config', requireSession/);
  assert.match(route, /router\.post\('\/my-shiloh\/api\/push\/subscribe', sameOrigin, requireSession, requireCsrf/);
  assert.match(route, /router\.post\('\/my-shiloh\/api\/push\/unsubscribe', sameOrigin, requireSession, requireCsrf/);
  assert.match(route, /router\.post\('\/my-shiloh\/api\/push\/pending', requireSession/);
  assert.doesNotMatch(route, /req\.(?:body|query).*crmV2ClientId/);
});

test('My Shiloh keeps the notification centre but removes the duplicate in-app red dot', () => {
  const route = read('src/routes/myShiloh.js');
  const push = read('src/services/myShilohPush.js');
  const presentation = read('src/presentation/myShilohPwa.js');
  const app = read('public/my-shiloh/assets/app.js');
  const styles = read('public/my-shiloh/assets/app.css');
  assert.match(route, /router\.get\('\/my-shiloh\/api\/notifications', requireSession/);
  assert.match(route, /pushService\.listForClient\([\s\S]*crmV2ClientId: req\.myShilohClientSession\.crmV2ClientId/);
  assert.match(push, /async function listForClient\(/);
  assert.match(push, /FROM my_shiloh_push_notifications/);
  assert.match(presentation, /data-client-notification-centre/);
  assert.doesNotMatch(presentation, /data-notification-badge|nav-icon--badged/);
  assert.doesNotMatch(styles, /nav-icon--badged/);
  assert.match(app, /\/my-shiloh\/api\/notifications/);
  assert.match(app, /renderClientNotifications/);
  assert.doesNotMatch(app, /NOTIFICATION_SEEN_KEY|notificationBadge/);
});

test('notification permission is requested only after the client taps the notification control', () => {
  const app = read('public/my-shiloh/assets/app.js');
  const presentation = read('src/presentation/myShilohPwa.js');
  assert.match(presentation, /data-push-toggle/);
  assert.match(presentation, /Operational updates only/);
  assert.match(app, /pushToggle\?\.addEventListener\('click'/);
  assert.match(app, /async function enablePushNotifications\(\)[\s\S]*Notification\.requestPermission\(\)/);
  assert.equal((app.match(/Notification\.requestPermission\(\)/g) || []).length, 1);
  assert.doesNotMatch(presentation, /marketing notifications|promotional notifications/i);
});

test('service worker waits for client approval before applying an update', () => {
  const worker = read('public/my-shiloh/sw.js');
  const app = read('public/my-shiloh/assets/app.js');
  const presentation = read('src/presentation/myShilohPwa.js');
  assert.match(worker, /message[\s\S]*SKIP_WAITING[\s\S]*self\.skipWaiting\(\)/);
  const installBlock = worker.match(/self\.addEventListener\('install',[\s\S]*?\n\}\);/)?.[0] || '';
  assert.match(installBlock, /cache\.addAll\(SHELL\)/);
  assert.doesNotMatch(installBlock, /skipWaiting/);
  assert.match(app, /registration\.waiting\.postMessage\(\{ type: 'SKIP_WAITING' \}\)/);
  assert.match(app, /controllerchange[\s\S]*window\.location\.reload\(\)/);
  assert.match(presentation, /A new My Shiloh update is ready/);
  assert.match(presentation, /data-app-update-action>Update now/);
});

test('installed My Shiloh uses the operating-system app icon badge for new pushes', () => {
  const worker = read('public/my-shiloh/sw.js');
  const app = read('public/my-shiloh/assets/app.js');
  assert.match(worker, /BADGE_DB_NAME = 'my-shiloh-badge-v1'/);
  assert.match(worker, /self\.navigator\.setAppBadge\(value\)/);
  assert.match(worker, /self\.navigator\.clearAppBadge\(\)/);
  assert.match(worker, /incrementHomeScreenBadge\(notifications\.length\)/);
  assert.match(worker, /CLEAR_APP_BADGE/);
  assert.match(app, /async function clearHomeScreenAppBadge\(\)/);
  assert.match(app, /navigator\.clearAppBadge\(\)/);
  assert.match(app, /postMessage\(\{ type: 'CLEAR_APP_BADGE' \}\)/);
  assert.match(app, /addEventListener\('focus', clearHomeScreenAppBadge\)/);
});

test('service worker handles push privately and opens only My Shiloh notification targets', () => {
  const worker = read('public/my-shiloh/sw.js');
  assert.match(worker, /addEventListener\('push'/);
  assert.match(worker, /\/my-shiloh\/api\/push\/pending/);
  assert.match(worker, /registration\.showNotification/);
  assert.match(worker, /addEventListener\('notificationclick'/);
  assert.match(worker, /clients\.openWindow\(target\)/);
  assert.doesNotMatch(worker, /pushEvent\.data|event\.data\.json|event\.data\.text/);
});

test('canonical Shiloh events fan out to push without replacing their existing authority', () => {
  const appointment = read('src/services/appointmentLifecycle.js');
  const forms = read('src/services/consultationFormDelivery.js');
  const payments = read('src/services/bookingPayments.js');
  const rewards = read('src/services/shilohRewards.js');
  assert.match(appointment, /Customer appointment reminder sent/);
  assert.match(appointment, /category: 'appointment'/);
  assert.match(forms, /consultation_form\.sent/);
  assert.match(forms, /category: 'forms'/);
  assert.match(payments, /receipt_notice_channel='my_shiloh'/);
  assert.match(payments, /category: 'payment'/);
  assert.match(payments, /category: 'voucher'/);
  assert.match(rewards, /loyalty_wallet_entries/);
  assert.match(rewards, /category:'rewards'/);
});


test('explicit delivery retry reuses only an unexpired event owned by the same client', async () => {
  const queries = [];
  let existing = true;
  const service = createMyShilohPushService({ env: {}, now: () => new Date('2026-10-01T08:00:00Z'), db: {
    async query(sql, values) {
      queries.push({ sql, values });
      if (sql.includes('INSERT INTO my_shiloh_push_notifications')) return { rowCount: 0, rows: [] };
      assert.match(sql, /event_key=\$1 AND crm_v2_client_id=\$2 AND expires_at>\$3/);
      return { rowCount: existing ? 1 : 0, rows: existing ? [{ id: 92 }] : [] };
    },
  } });
  const notification = { crmV2ClientId: 31, eventKey: 'appointment-confirmation:42:current', category: 'appointment', title: 'Confirmed', body: 'Open My Shiloh' };
  assert.deepEqual(await service.queueNotification(notification), { queued: false, duplicate: true });
  const retry = await service.queueNotification({ ...notification, retryExisting: true });
  assert.equal(retry.queued, true);
  assert.equal(retry.notificationId, 92);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.accepted, 0);
  assert.equal(retry.configured, false);
  assert.deepEqual(queries[2].values.slice(0, 2), [notification.eventKey, 31]);
  existing = false;
  assert.deepEqual(await service.queueNotification({ ...notification, retryExisting: true }), { queued: false, reason: 'existing_notification_unavailable' });
});

test('a duplicate appointment retry actually attempts the same client phone alert', async () => {
  let alerts = 0;
  let marked = false;
  let existing = true;
  const service = createMyShilohPushService({ env: vapidFixture(), now: () => new Date('2026-10-01T08:00:00Z'),
    fetchImpl: async (endpoint) => { assert.equal(endpoint, 'https://push.example.test/device'); alerts += 1; return { ok: true, status: 201 }; },
    db: { async query(sql, values) {
      if (sql.includes('INSERT INTO my_shiloh_push_notifications')) return { rowCount: 0, rows: [] };
      if (sql.startsWith('SELECT id FROM my_shiloh_push_notifications')) return { rows: existing ? [{ id: 92 }] : [] };
      if (sql.includes('SELECT id,endpoint')) { assert.deepEqual(values, [31]); return { rowCount: 1, rows: [{ id: 12, endpoint: 'https://push.example.test/device' }] }; }
      if (sql.includes('UPDATE my_shiloh_push_subscriptions')) { marked = true; assert.equal(values[2], 'accepted_201'); return { rowCount: 1, rows: [] }; }
      throw new Error('Unexpected push query');
    } },
  });
  const notification = { crmV2ClientId: 31, eventKey: 'appointment-confirmation:42:current', category: 'appointment', title: 'Confirmed', body: 'Open My Shiloh', retryExisting: true };
  const result = await service.queueNotification(notification);
  assert.equal(result.notificationId, 92);
  assert.equal(result.accepted, 1);
  assert.equal(alerts, 1);
  assert.equal(marked, true);
  existing = false;
  await service.queueNotification(notification);
  assert.equal(alerts, 1);
});

test('in-app history keeps expired push events with bounded client isolation', async () => {
  const queries = [];
  const service = createMyShilohPushService({ db: { query: async (sql, params) => {
    queries.push({sql, params});
    return { rows:[{id:91, category:'system', title:'Your problem report is resolved', body:'Fixed.', target_path:'/my-shiloh/#profile-reports', created_at:'2026-09-01T00:00:00Z'}] };
  } } });
  const result = await service.listForClient({crmV2ClientId:501, limit:1000});
  assert.equal(result.notifications[0].id,91);
  assert.deepEqual(queries[0].params,[501,100]);
  assert.match(queries[0].sql,/WHERE crm_v2_client_id=\$1/);
  assert.doesNotMatch(queries[0].sql,/expires_at/);
  assert.deepEqual(await service.listForClient({crmV2ClientId:0}),{notifications:[]});
  assert.equal(queries.length,1);
});

test('only canonical material appointment changes are flagged for focused Home attention',async()=>{
  const keys=['appointment-cancellation:55:1','appointment-time:55:2','appointment-service:55:3','appointment-practitioner:55:4','appointment-price:55:5','appointment-reminder:55','appointment-confirmation:55','problem-report:1',null];
  const service=createMyShilohPushService({db:{query:async()=>({rows:keys.map((event_key,i)=>({id:i+1,event_key,title:'Update',body:'Message',target_path:'/my-shiloh/#bookings'}))})}});
  const {notifications}=await service.listForClient({crmV2ClientId:501});
  assert.deepEqual(notifications.map(n=>n.requiresAttention),[true,true,true,true,true,false,false,false,false]);
  assert.ok(notifications.every(n=>!Object.hasOwn(n,'event_key')));
});

test('request reason appears in signed-in updates only',async()=>{
  const service=require('../src/services/myShilohPush').createMyShilohPushService({db:{async query(sql){
    if(sql.includes('FROM my_shiloh_push_subscriptions'))return {rows:[{id:4,last_notification_id:10}]};
    if(sql.includes('FROM my_shiloh_push_notifications'))return {rowCount:1,rows:[{id:11,event_key:'appointment-cancellation:592:request',target_path:'/my-shiloh/#bookings',body:'Reason: clinic closed',category:'appointment'}]};
    return {rows:[]};
  }}});
  const preview=await service.pending({crmV2ClientId:81,endpoint:'https://push.example.test/device'});
  assert.equal(preview.notifications[0].body,'Open My Shiloh to see the reason.');
  assert.equal((await service.listForClient({crmV2ClientId:81})).notifications[0].body,'Reason: clinic closed');
});
