'use strict';
const { readInsightOpeningDays } = require('./clientInsightOpeningDays');

// Called only after whole-clinic financial authorization. Current weekly
// settings are not historical evidence of trading during a closure.
async function monthlyOpenVisits(db, period, openingDays = readInsightOpeningDays) {
  const range = { startDate: period.startKey, endDate: period.endInclusiveKey };
  if (period.dayCount === 1) return { days: 0, visits: 0, closed: 0, unknown: 0 };
  const opening = await openingDays(db, range);
  if (!opening?.available || opening.days.length !== period.dayCount - 1) return null;
  const open = [];
  let closed = 0;
  for (const [index, day] of opening.days.entries()) {
    const date = new Date(Date.parse(range.startDate + 'T00:00:00Z') + index * 86400000)
      .toISOString()
      .slice(0, 10);
    if (day.date !== date) return null;
    if (day.source !== 'saved_date') continue;
    if (day.state === 'open') open.push(date);
    if (day.state === 'closed') closed++;
  }
  const visits = open.length
    ? Number(
        (
          await db.query(
            `/* FinancialReports:saved_open_days */
 SELECT COUNT(*) AS visits FROM appointments
 WHERE status IN ('completed','no_charge') AND starts_at >= $1::timestamptz AND starts_at < $2::timestamptz
 AND (starts_at AT TIME ZONE 'Africa/Johannesburg')::date=ANY($3::date[])`,
            [period.from, range.endDate + 'T00:00:00+02:00', open],
          )
        ).rows[0]?.visits,
      )
    : 0;
  if (!Number.isSafeInteger(visits) || visits < 0) return null;
  return { days: open.length, visits, closed, unknown: opening.days.length - closed - open.length };
}
module.exports = { monthlyOpenVisits };
