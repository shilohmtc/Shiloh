'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createWhatsAppBookingPilotAdmission } = require('../src/services/whatsAppBookingPilotAdmission');
const { prepareConfiguredBookingPilot } = require('../src/services/whatsAppBookingPilot');
const { runControlledReleaseMigration } = require('../src/services/controlledReleaseMigration');
const migrations = require('../src/services/migrations');

const releaseFile = '205_whatsapp_booking_staff_pilot_attempt_ceiling.sql';
const mobile = '27820001001';
const other = '27820001002';
const now = Date.parse('2026-12-07T08:00:00Z');
const key = Buffer.alloc(32, 9);
const secret = 'synthetic signed webhook';
const digest = number => createHmac('sha256', key).update('booking-pilot:' + number).digest('hex');
const readMigration = name => readFileSync(path.join(__dirname, '../migrations', name), 'utf8');

function inbound(from) {
  const raw = Buffer.from(JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: '123' },
      messages: [{ from, timestamp: String(now / 1000), type: 'text', text: { body: 'Hi' } }],
    } }] }],
  }));
  return [raw, 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
    { providerSecret: secret, phoneNumberId: '123' }];
}

function admission(db, maximumAttempts, recipient = mobile) {
  return createWhatsAppBookingPilotAdmission({ db, recipient, key, maximumAttempts, clock: () => now });
}

test('the constraint upgrade preserves the occupied slot and concurrent requests stop at 23', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readMigration('203_whatsapp_booking_deliveries.sql'));
  await pg.exec('CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ DEFAULT NOW())');
  const db = { async query(sql, args) {
    const result = await pg.query(sql, args);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  } };
  const inventory = await migrations.getMigrationStatus({ db });
  assert.ok(inventory.some(row => row.filename === releaseFile));
  for (const { filename, checksum } of inventory) {
    if (filename !== releaseFile) await db.query('INSERT INTO schema_migrations(filename,checksum) VALUES ($1,$2)', [filename, checksum]);
  }
  const row = () => db.query('SELECT * FROM whatsapp_booking_pilot_admission').then(result => result.rows[0]);
  await db.query('INSERT INTO whatsapp_booking_pilot_admission VALUES (1,$1,$2,13)', [digest(mobile), new Date(now - 1000)]);
  const previous = await row();
  await assert.rejects(db.query('UPDATE whatsapp_booking_pilot_admission SET reserved_attempts=21'), { code: '23514' });
  await assert.rejects(migrations.verifyMigrationState({ db }), { code: 'MIGRATION_PENDING' });

  const controlled = () => runControlledReleaseMigration({ requestedFilename: releaseFile, migrationService: {
    verifyMigrationState: () => migrations.verifyMigrationState({ db }),
    getMigrationStatus: () => migrations.getMigrationStatus({ db }),
    applyMigrationFile: name => migrations.applyMigrationFile(name, { db }),
  } });
  assert.equal((await controlled()).action, 'applied');
  assert.deepEqual(await row(), previous);
  assert.equal((await migrations.verifyMigrationState({ db })).ledgerRows, inventory.length);

  const staff = admission(db, 23);
  assert.equal(await staff.recordInbound(...inbound(other)), false);
  assert.deepEqual(await staff.authorizeDelivery({ recipient: other }), { allowed: false });
  assert.deepEqual(await staff.authorizeDelivery({ recipient: mobile }), { allowed: false });
  const replacement = admission(db, 23, other);
  assert.equal(await replacement.recordInbound(...inbound(other)), false);
  assert.equal((await row()).reserved_attempts, 13);

  assert.equal(await staff.recordInbound(...inbound(mobile)), true);
  assert.equal((await row()).reserved_attempts, 13);
  const results = await Promise.all(Array.from({ length: 18 }, () => staff.authorizeDelivery({ recipient: mobile })));
  assert.equal(results.filter(result => result.allowed).length, 10);
  assert.equal((await row()).reserved_attempts, 23);
  assert.equal(await staff.recordInbound(...inbound(mobile)), true);
  assert.equal((await row()).reserved_attempts, 23);

  for (const value of [-1, 24]) {
    await assert.rejects(db.query('UPDATE whatsapp_booking_pilot_admission SET reserved_attempts=$1',[value]), { code: '23514' });
  }
  const current = await row();
  assert.deepEqual(await admission(db, 14).authorizeDelivery({ recipient: mobile }), { allowed: false });
  assert.equal((await controlled()).action, 'already_applied');
  assert.deepEqual(await row(), current);
});

test('23 cannot claim a new slot, normal caps work, and invalid or disabled configurations cannot admit', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(readMigration('203_whatsapp_booking_deliveries.sql'));
  await pg.exec(readMigration(releaseFile));
  for (const invalid of [0, 21, 22, 24, 14.5, NaN, '23']) {
    assert.throws(() => admission(pg, invalid), TypeError);
  }
  assert.equal(prepareConfiguredBookingPilot({ env: { SHILOH_WHATSAPP_BOOKING_PILOT_ENABLED: 'false' } }), null);
  assert.equal(await admission(pg, 23).recordInbound(...inbound(mobile)), false);
  assert.equal((await pg.query('SELECT * FROM whatsapp_booking_pilot_admission')).rows.length, 0);

  const fallback = admission(pg, 20);
  assert.equal(await fallback.recordInbound(...inbound(mobile)), true);
  await pg.query('UPDATE whatsapp_booking_pilot_admission SET reserved_attempts=19');
  assert.equal((await fallback.authorizeDelivery({ recipient: mobile })).allowed, true);
  assert.equal((await fallback.authorizeDelivery({ recipient: mobile })).allowed, false);
  assert.equal((await pg.query('SELECT reserved_attempts FROM whatsapp_booking_pilot_admission')).rows[0].reserved_attempts, 20);
});

const proofUrl = process.env.TEST_STAFF_REPLY_CAP_DATABASE_URL;

test('206 preserves the occupied slot and historical ledger across the 23 to 90 cutover', { skip: !proofUrl }, async t => {
  const url = new URL(proofUrl);
  assert.equal(url.hostname, 'localhost');
  assert.equal(url.pathname, '/staff_reply_cap_proof');
  const { Pool } = require('pg');
  const db = new Pool({ connectionString: proofUrl, max: 8 });
  t.after(() => db.end());

  const nextFile = '206_whatsapp_booking_existing_staff_slot_ceiling.sql';
  await db.query(readMigration('203_whatsapp_booking_deliveries.sql'));
  await db.query(readMigration(releaseFile));
  await db.query('CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ DEFAULT NOW())');
  const inventory = await migrations.getMigrationStatus({ db });
  for (const { filename, checksum } of inventory) {
    if (filename !== nextFile) {
      await db.query('INSERT INTO schema_migrations(filename,checksum) VALUES ($1,$2)', [filename, checksum]);
    }
  }
  const priorLedger = () => db.query('SELECT * FROM schema_migrations WHERE filename <> $1 ORDER BY filename', [nextFile]);
  const historical = (await priorLedger()).rows;
  const staff = admission(db, 90);
  assert.equal(await staff.recordInbound(...inbound(mobile)), false);
  for (const invalid of [24, 89, 91, '90', 90.5]) assert.throws(() => admission(db, invalid), TypeError);
  await db.query('INSERT INTO whatsapp_booking_pilot_admission VALUES (1,$1,$2,19)', [digest(mobile), new Date(now - 1000)]);
  const slot = async () => (await db.query('SELECT * FROM whatsapp_booking_pilot_admission')).rows[0];
  const before = await slot();
  const controlled = () => runControlledReleaseMigration({ requestedFilename: nextFile, migrationService: {
    verifyMigrationState: () => migrations.verifyMigrationState({ db }),
    getMigrationStatus: () => migrations.getMigrationStatus({ db }),
    applyMigrationFile: name => migrations.applyMigrationFile(name, { db }),
  } });
  assert.equal((await controlled()).action, 'applied');
  assert.deepEqual(await slot(), before);
  assert.deepEqual((await priorLedger()).rows, historical);
  assert.deepEqual(await staff.authorizeDelivery({ recipient: mobile }), { allowed: false });
  assert.equal(await admission(db, 90, other).recordInbound(...inbound(other)), false);
  assert.equal(await staff.recordInbound(...inbound(other)), false);
  assert.deepEqual(await staff.authorizeDelivery({ recipient: other }), { allowed: false });
  assert.deepEqual(await slot(), before);

  const previousCap = admission(db, 23);
  assert.equal(await previousCap.recordInbound(...inbound(mobile)), true);
  const reserve = (pilot, count) => Promise.all(Array.from({ length: count }, () =>
    pilot.authorizeDelivery({ recipient: mobile })));
  assert.equal((await reserve(previousCap, 8)).filter(reply => reply.allowed).length, 4);
  assert.equal((await slot()).reserved_attempts, 23);
  assert.equal((await reserve(staff, 80)).filter(reply => reply.allowed).length, 67);
  const exhausted = await slot();
  assert.equal(exhausted.reserved_attempts, 90);
  assert.equal(exhausted.recipient_hash, before.recipient_hash);
  await assert.rejects(db.query('UPDATE whatsapp_booking_pilot_admission SET reserved_attempts=91'), { code: '23514' });

  // Returning to cap 23 on the same ledger leaves cumulative reservations intact.
  assert.deepEqual(await previousCap.authorizeDelivery({ recipient: mobile }), { allowed: false });
  assert.equal((await controlled()).action, 'already_applied');
  assert.equal((await migrations.verifyMigrationState({ db })).ledgerRows, inventory.length);
  assert.deepEqual(await slot(), exhausted);
  assert.deepEqual((await priorLedger()).rows, historical);
});
