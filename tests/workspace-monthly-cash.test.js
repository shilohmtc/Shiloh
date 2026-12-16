const test = require('node:test');
const assert = require('node:assert/strict');
const { estimate, monthlyCash } = require('../src/presentation/workspaceMonthlyCash');
const { resolvePeriod } = require('../src/services/workspaceReports');
const { summarizeFinancials } = require('../src/domain/workspaceFinancialReports');
const { summarizeExpenses } = require('../src/domain/workspaceFinancialRecords');
test('Unknown costs and invalid rates prevent estimates. Negative receipts increase the gap', () => {
  for (const v of ['', '100.01', '-1', '1e2', 'NaN'])
    assert.equal(estimate(0, ['10', '5', '50', v, '1']), null);
  assert.equal(estimate(0, ['', '5', '50', '10', '']), null);
  assert.deepEqual(estimate(-100, ['10', '5', '50,05', '10', '1']), {
    cost: 2101,
    commission: 501,
    gap: 2201,
  });
});
test('Closed month retains ledger evidence from SAST midnight with no trading forecast', () => {
  const period = resolvePeriod({ preset: 'month', now: new Date('2026-02-01T00:15Z') });
  const row = {
    created_at: '2026-01-31T22:00Z',
    entry_type: 'payment',
    method: 'cash',
    amount: 100,
  };
  const f = summarizeFinancials({
    period,
    receipts: [
      { ...row, created_at: '2026-01-31T21:59Z' },
      row,
      { ...row, entry_type: 'refund', amount: 130 },
    ],
    balances: [
      {
        appointment_id: 1,
        starts_at: row.created_at,
        amount_due: 300,
        credits: 40,
        prior_paid: 50,
        net_paid: 100,
      },
    ],
  });
  f.records = summarizeExpenses([{ amount: 1 }, { amount: 10, voided_at: '2026-02-01' }]);
  assert.equal(f.outstanding, 110);
  assert.equal(f.current.netReceived, -30);
  assert.match(monthlyCash({ period, financial: f }), /R-31[.,]00 after recorded expenses/);
  assert.equal(monthlyCash({ period }), '');
  assert.equal(monthlyCash({ period, financial: { ...f, records: null } }), '');
  assert.equal(monthlyCash({ period: { preset: 'today' }, financial: f }), '');
});
const { monthlyOpenVisits } = require('../src/services/monthlyOpenVisits');
test('Only complete saved openings count. Closed days, weekly assumptions and partial today stay out', async () => {
  const period = resolvePeriod({ preset: 'month', now: new Date('2026-03-03T22:15Z') });
  const days = ['open', 'closed', 'open'].map((state, i) => ({
    state,
    source: i === 2 ? 'current_schedule' : 'saved_date',
    date: '2026-03-0' + (i + 1),
  }));
  const db = {
    query: async (sql, params) => {
      assert.match(sql, /completed.*no_charge/);
      assert.deepEqual(params, [
        '2026-02-28T22:00:00.000Z',
        '2026-03-04T00:00:00+02:00',
        ['2026-03-01'],
      ]);
      return { rows: [{ visits: '3' }] };
    },
  };
  const opening = async () => ({ available: true, days });
  assert.deepEqual(await monthlyOpenVisits(db, period, opening), {
    days: 1,
    closed: 1,
    unknown: 1,
    visits: 3,
  });
  days[0].state = 'closed';
  assert.deepEqual(await monthlyOpenVisits(null, period, opening), {
    days: 0,
    closed: 2,
    unknown: 1,
    visits: 0,
  });
  assert.equal(await monthlyOpenVisits(null, period, async () => ({ available: false })), null);
});

test('PostgreSQL and clinic hours isolate documented open dates in SAST', async (t) => {
  const db = new (require('@electric-sql/pglite').PGlite)();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE locations(id bigint,status text,timezone text);
    CREATE TABLE location_working_hours(location_id bigint,day_of_week int,starts_local time,ends_local time,active boolean);
    CREATE TABLE location_hours_exceptions(location_id bigint,exception_date date,exception_type text,starts_local time,ends_local time);
    CREATE TABLE public_holidays(holiday_date date,name text,country_code text,observed boolean);
    INSERT INTO locations VALUES(1,'active','Africa/Johannesburg');
    INSERT INTO location_working_hours SELECT 1,n,'08:00'::time,'17:00'::time,true FROM generate_series(1,6) n;
    INSERT INTO public_holidays VALUES('2026-01-01','Synthetic holiday','ZA',false);
    INSERT INTO location_hours_exceptions VALUES(1,'2026-11-04','open','08:00','12:00'),(1,'2026-10-02','closed',NULL,NULL);
 CREATE TABLE appointments(status text, starts_at timestamptz);
 INSERT INTO appointments VALUES ('completed','2026-11-03T22:00Z'),('no_charge','2026-11-04T08:00Z'),
 ('cancelled','2026-11-04T09:00Z'),('completed','2026-11-04T22:00Z');
 `);
  const period = resolvePeriod({ preset: 'month', now: new Date('2026-11-06T09:00Z') });
  assert.deepEqual(await monthlyOpenVisits(db, period), {
    days: 1,
    visits: 2,
    unknown: 4,
    closed: 0,
  });
});
