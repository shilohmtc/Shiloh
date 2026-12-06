const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { readAppointmentDepositEvidence } = require('../src/services/paymentReviewEvidence');
const { createCalendarAppointmentDetailsService } = require('../src/services/calendarAppointmentDetails');

test('linked deposit uses verified funds, excludes other visits and flags uncertain or reversed receipts', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE payment_requests(id bigint, payment_account_id bigint, state text, purpose text, provider text, deposit_member_appointment_id bigint);
    CREATE TABLE payment_ledger_entries(id bigint, payment_account_id bigint, payment_request_id bigint, entry_type text, evidence_kind text, method text,
      provider_transaction_id text, amount numeric, UNIQUE(method,provider_transaction_id,entry_type));
    CREATE TABLE booking_prior_payment_entries(source_payment_ledger_entry_id bigint, signed_amount numeric);
    CREATE TABLE crm_audit_events(entity_type text, entity_id bigint, action text, metadata jsonb);
    INSERT INTO payment_requests VALUES
      (1,10,'pending','deposit','ozow',21), (2,10,'paid','deposit','ozow',22), (3,10,'paid','balance','ozow',21),
      (4,10,'paid','deposit','ozow',NULL), (5,90,'paid','deposit','ozow',50);
    INSERT INTO payment_ledger_entries VALUES
      (1,10,2,'payment','verified_provider','ozow','other-visit',420),
      (2,10,3,'payment','verified_provider','ozow','other-purpose',310),
      (3,10,4,'payment','verified_provider','ozow','whole-booking',150),
      (4,90,5,'payment','verified_provider','ozow','other-account',600);
  `);
  const read = (appointmentId = 21, sharedBooking = true) => readAppointmentDepositEvidence(db, { accountId: 10, appointmentId, sharedBooking });
  assert.equal(await read(99), null);
  assert.deepEqual(await read(), { state: 'pending' });

  await db.exec("UPDATE payment_requests SET state='paid' WHERE id=1");
  assert.deepEqual(await read(), { state: 'pending' });
  await db.exec(`
    INSERT INTO payment_ledger_entries VALUES
      (5,10,1,'payment','verified_provider','ozow','app-deposit',295),
      (6,10,1,'payment','verified_provider','ozow','app-deposit',295) ON CONFLICT DO NOTHING;
  `);
  assert.deepEqual(await read(), { state: 'received', amount: '295.00', pending: false });
  await db.exec("INSERT INTO payment_ledger_entries VALUES (7,10,1,'payment','verified_provider','ozow','duplicate-receipt',295)");
  assert.deepEqual(await read(), { state: 'review' });
  await db.exec("DELETE FROM payment_ledger_entries WHERE id=7");
  await db.exec("INSERT INTO booking_prior_payment_entries VALUES (5,295)");
  assert.deepEqual(await read(), { state: 'review' });
  await db.exec("INSERT INTO booking_prior_payment_entries VALUES (5,-295)");
  assert.deepEqual(await read(), { state: 'received', amount: '295.00', pending: false });
  await db.exec("INSERT INTO payment_ledger_entries VALUES (8,10,1,'refund','authorized_manual','manual_eft',NULL,295)");
  assert.deepEqual(await read(), { state: 'review' });
  await db.exec("DELETE FROM payment_ledger_entries WHERE id=8");
  await db.exec(`INSERT INTO crm_audit_events VALUES('booking_payment_account',10,'payment.received_after_collection_changed','{"paymentRequestId":1}')`);
  assert.deepEqual(await read(), { state: 'review' });

  assert.deepEqual(await read(99, false), { state: 'received', amount: '150.00', pending: false });
});

test('the existing scoped appointment details own the display and hide deposits without payment permission', async () => {
  const revision = '2026-12-06T10:00:00.000Z';
  let hasAppointmentScope = true;
  let hasPaymentScope = false;
  let paymentReads = 0;
  const service = createCalendarAppointmentDetailsService({
    db: { async query() { return { rows: [{ crm_v2_client_id: null, updated_at: revision }] }; } },
    buildModel: async () => ({ authorizedTimeline: { appointments: hasAppointmentScope ? [{ id: 21, revision }] : [] } }),
    payments: { async getSummary(input, options) {
      assert.deepEqual(input, { adminId: 4, appointmentId: 21 });
      assert.deepEqual(options, { includeDeposit: true });
      paymentReads++;
      if (!hasPaymentScope) throw Object.assign(new Error('forbidden'), { httpStatus: 403 });
      return { available: true, state: 'known', outstanding: '295.00', deposit: { state: 'received', amount: '295.00' } };
    } },
    notes: { async get() { return { notes: '' }; } },
  });
  const input = { adminId: 4, appointmentId: 21 };
  assert.equal((await service.get(input)).payment.depositLabel, undefined);
  hasPaymentScope = true;
  assert.match((await service.get(input)).payment.depositLabel, /Deposit received: R\s?295[,.]00/);
  hasAppointmentScope = false;
  await assert.rejects(service.get(input), { code: 'CALENDAR_DETAILS_NOT_FOUND' });
  assert.equal(paymentReads, 2);
});
