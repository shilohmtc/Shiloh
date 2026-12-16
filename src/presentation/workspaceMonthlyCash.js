'use strict';
const { formatRand } = require('./currency');
const { escapeHtml } = require('./workspaceShell');

// Shared by the local calculator and its unit tests. Values stay in cents.
function estimate(net, inputs) {
  const amounts = inputs.map((value) =>
    /^\d{1,8}([.,]\d{1,2})?$/.test(value)
      ? Math.round(Number(value.replace(',', '.')) * 100)
      : null,
  );
  const [rent, other, base, rate, pay] = amounts;
  if (!Number.isSafeInteger(net) || amounts.includes(null) || rate > 10000) return null;
  const commission = Math.round((base * rate) / 10000);
  const cost = rent + other + commission + pay;
  return { cost, commission, gap: cost - net };
}
function bindPlan(estimate) {
  const root = document.querySelector('[data-month-plan]');
  if (!root) return;
  const fields = Array.from(root.querySelectorAll('input'));
  const result = root.querySelector('output');
  const rand = (cents) =>
    'R' +
    (cents / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function update() {
    const plan = estimate(
      Number(root.dataset.monthPlan),
      fields.map((input) => input.value.trim()),
    );
    result.textContent = plan
      ? 'Estimated commission ' +
        rand(plan.commission) +
        ' · Planned costs ' +
        rand(plan.cost) +
        ' · ' +
        rand(Math.abs(plan.gap)) +
        (plan.gap > 0 ? ' still to cover' : plan.gap === 0 ? ' remaining' : ' above plan')
      : 'Plan incomplete. Enter all five amounts. Use up to two decimals and a rate from 0 to 100%.';
  }
  root.addEventListener('input', update);
  root.querySelector('button').addEventListener('click', () => {
    fields.forEach((input) => (input.value = ''));
    update();
    fields[0].focus();
  });
  update();
}
function trend(f, period) {
  const previousDays = Math.round(
    (Date.parse(period.previousTo) - Date.parse(period.previousFrom)) / 86400000,
  );
  const other = f.previous.netReceived;
  const net = f.current.netReceived;
  const max = Math.max(1, Math.abs(net), Math.abs(other));
  const bar = (label, value) =>
    `<div><span>${escapeHtml(label)}</span> <strong>${formatRand(value)}</strong><br><progress aria-hidden="true" style="width:100%;accent-color:${value < 0 ? '#934635' : '#255646'}" value="${Math.abs(value)}" max="${max}"></progress></div>`;
  const v = f.openVisits;
  const visitCopy = !v
    ? 'Opening evidence unavailable.'
    : (v.days
        ? `${(v.visits / v.days).toFixed(1)} visits per documented open day · ${v.visits} completed or no-charge visits over ${v.days} days.`
        : 'No completed days documented as open. Average unavailable.') +
      ` ${v.closed} saved closed · ${v.unknown} without a saved decision. Today is excluded.`;
  return `<section class="target-card" aria-label="Monthly net receipts">
 <h3>Net receipts by month</h3>
 ${bar(period.previousStartKey.slice(0, 7) + ' · first ' + previousDays + ' days', other)}
 ${bar(period.startKey.slice(0, 7) + ' · through today (partial)', net)}
 <p>${previousDays === period.dayCount ? 'Today is incomplete.' : 'Different calendar lengths. No growth comparison.'} Bars show size. Negative amounts mean refunds exceeded receipts.</p>
 <p>${visitCopy} Closed days carry no daily target.</p>
 <a href="#financial-daily">Daily breakdown</a></section>`;
}
function monthlyCash(model) {
  const f = model.financial;
  if (
    !f ||
    model.period.preset !== 'month' ||
    !Number.isFinite(f.records?.total) ||
    !Number.isFinite(f.current.netReceived)
  )
    return '';
  const net = Math.round(f.current.netReceived * 100);
  const after = net - Math.round(f.records.total * 100);
  const labels = [
    'Scenario rent (R)',
    'Other monthly costs (R)',
    'Commissionable value to date, excluding couples (R)',
    'Commission rate (%)',
    'Additional planned pay (R)',
  ];
  return `<details class="panel" id="monthly-cash" data-report-section>
 <summary class="panel-heading"><div><h3>Cash and cost plan</h3></div></summary>
 <div class="panel-body"><p>Month to date · Whole clinic · SAST</p>
 <strong>${formatRand(net / 100)} net received · ${formatRand(after / 100)} after recorded expenses</strong>
 ${trend(f, model.period)}
 <h3>Payments</h3>
 <p>${formatRand(f.current.received)} received · ${formatRand(f.current.refunded)} refunded. Net by method below. Deposits count when received. Voucher and package sales count once. Redemptions and credits add no cash.</p>
 <div class="target-values">${f.methods.map((m) => `<div><span>${escapeHtml(m.name)}</span><strong>${formatRand(m.netReceived)}</strong></div>`).join('')}</div>
 <p>Paid expenses ${formatRand(f.records.total)} · <a href="#financial-expenses">Review expenses</a></p>
 <p>Only recorded transactions are included. This report has no verified total for unmatched payments. <a href="#financial-balances">Balances to review</a> are amounts owed on completed bookings.</p>
 <h3>Costs</h3>
 <p>${
   f.records.categories
     .filter((c) => c.amount > 0)
     .map((c) => escapeHtml(c.label) + ' ' + formatRand(c.amount))
     .join(' · ') || 'No paid expenses recorded this month.'
 }</p>
 <section class="target-card" data-month-plan="${net}" aria-label="Monthly cost estimate">
 <h3>Forecast · How much is left to cover?</h3>
 <p>Compare net receipts with full monthly costs and estimated commission so far. Paid expenses are shown separately to avoid deducting costs twice.</p>
 <p>Enter eligible value for one rate only. Leave unknown costs blank. Only enter zero when no cost applies. No trading days or future income are assumed. This estimate stays in this tab until refresh and does not calculate payroll or profit.</p>
 <div class="target-cards">${labels.map((label, i) => `<div class="field"><label for="plan-${i}">${label}</label><input id="plan-${i}" inputmode="decimal" autocomplete="off" maxlength="11"></div>`).join('')}</div>
 <p><strong><output aria-live="polite"></output></strong></p>
 <button type="button" class="button">Clear estimate</button>
 </section></div></details>`;
}
module.exports = {
  monthlyCash,
  estimate,
  planScript: () => `(function(){(${bindPlan})(${estimate});})();`,
};
