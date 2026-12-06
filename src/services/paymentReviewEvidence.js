'use strict';
const RECEIPT_STATES_SQL = "'paid','refunded','partially_refunded'";
const EXCEPTION_ACTIONS_SQL = "'payment.received_after_booking_cancelled','payment.received_after_prior_settlement','payment.received_after_no_charge','payment.received_after_deposit_waived','payment.received_after_collection_changed'";
async function paymentEvidenceRequiresReview(db, accountId) {
  const row = (await db.query(`SELECT
    EXISTS(SELECT 1 FROM payment_requests pr WHERE pr.payment_account_id=$1 AND pr.state IN (${RECEIPT_STATES_SQL})
      AND NOT EXISTS(SELECT 1 FROM payment_ledger_entries e WHERE e.payment_request_id=pr.id AND e.entry_type='payment'))
    OR EXISTS(SELECT 1 FROM crm_audit_events e WHERE e.entity_type='booking_payment_account' AND e.entity_id=$1
      AND e.action IN (${EXCEPTION_ACTIONS_SQL})) AS needs_review`, [accountId])).rows[0];
  if (typeof row?.needs_review !== 'boolean') throw Object.assign(new Error('Payment evidence could not be verified. Review payments before using rewards.'), { code: 'PAYMENT_EVIDENCE_UNAVAILABLE', httpStatus: 503 });
  return row.needs_review;
}
async function readAppointmentDepositEvidence(db, { accountId, appointmentId, sharedBooking }) {
  const { rows: [row] } = await db.query(`
    WITH deposits AS (
      SELECT request.id, request.state, receipt.count, receipt.amount, receipt.transferred
        FROM payment_requests request
        CROSS JOIN LATERAL (
          SELECT COUNT(*) AS count, SUM(entry.amount) AS amount,
                 BOOL_OR(EXISTS(
                   SELECT 1 FROM booking_prior_payment_entries transfer
                    WHERE transfer.source_payment_ledger_entry_id=entry.id
                    GROUP BY transfer.source_payment_ledger_entry_id HAVING SUM(transfer.signed_amount)>0
                 )) AS transferred
            FROM payment_ledger_entries entry
           WHERE entry.payment_account_id=request.payment_account_id AND entry.payment_request_id=request.id
             AND entry.entry_type='payment' AND entry.evidence_kind='verified_provider'
             AND entry.method='ozow' AND entry.provider_transaction_id IS NOT NULL
        ) receipt
       WHERE request.payment_account_id=$1 AND request.purpose='deposit' AND request.provider='ozow'
         AND (request.deposit_member_appointment_id=$2
           OR (NOT $3::boolean AND request.deposit_member_appointment_id IS NULL))
    )
    SELECT COALESCE(SUM(amount) FILTER (WHERE state='paid' AND count=1),0)::numeric(12,2) AS amount,
           COALESCE(BOOL_OR(state='pending' OR (state='paid' AND count=0)),false) AS pending,
           COALESCE(BOOL_OR(state IN ('partially_refunded','refunded') OR count>1 OR transferred
             OR (count=1 AND state<>'paid')),false)
           OR (COALESCE(BOOL_OR(count>0),false) AND EXISTS (
             SELECT 1 FROM payment_ledger_entries refund WHERE refund.payment_account_id=$1 AND refund.entry_type='refund'
           ))
           OR EXISTS (
             SELECT 1 FROM crm_audit_events event JOIN deposits ON event.metadata->>'paymentRequestId'=deposits.id::text
              WHERE event.entity_type='booking_payment_account' AND event.entity_id=$1
                AND event.action IN (${EXCEPTION_ACTIONS_SQL})
           ) AS review
      FROM deposits`, [accountId, appointmentId, sharedBooking]);
  if (row.review) return { state: 'review' };
  if (Number(row.amount) > 0) return { state: 'received', amount: String(row.amount), pending: row.pending };
  return row.pending ? { state: 'pending' } : null;
}

module.exports = { RECEIPT_STATES_SQL, EXCEPTION_ACTIONS_SQL, paymentEvidenceRequiresReview, readAppointmentDepositEvidence };
