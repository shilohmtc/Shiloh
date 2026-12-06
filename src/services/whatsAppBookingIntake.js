'use strict';

const { pool } = require('../db/pool');
const { pendingRequestReceipt } = require('./whatsAppBookingRequestReceipt');
const { commitAcceptedClientBooking } = require('./clientBookingCommit');
const logger = require('../lib/logger');
const { verifiedBookingTaps } = require('./whatsAppBookingActions');

function createWhatsAppBookingIntake({
  db = pool,
  readReceipt = pendingRequestReceipt,
  commitBooking = commitAcceptedClientBooking,
  dispatchStaffAlert,
} = {}) {
  return async function receiveBookingRequests(raw, signature, configuration) {
    const replies = [];
    for (const action of verifiedBookingTaps(raw, signature, configuration)) {
      const existing = await readReceipt(db, action);
      if (existing) {
        replies.push({ senderMobile: action.senderMobile, ...existing });
        continue;
      }

      const committed = await commitBooking(action.senderMobile, {
        crmV2ClientId: action.verifiedClientId,
        whatsappAcceptanceId: action.acceptanceId,
        whatsappReviewHash: action.reviewHash,
        enableMorningOffer: true,
      });
      if (committed.status === 'pending_resolution' && dispatchStaffAlert) {
        // The writer has already committed. Keep staff push independent of the
        // client acknowledgement and do not dispatch when recovering a receipt.
        const appointmentId = committed.appointmentId;
        void Promise.resolve()
          .then(() => dispatchStaffAlert({ db, appointmentId }))
          .catch(() => logger.warn({ appointmentId }, 'WhatsApp booking request saved but Workspace alert failed'));
      }
      // Another executor may have committed after our first read.
      const receipt =
        committed.status === 'pending_resolution' ? committed : await readReceipt(db, action);
      if (receipt) replies.push({ senderMobile: action.senderMobile, ...receipt });
      else replies.push({
        status: 'request_unconfirmed',
        senderMobile: action.senderMobile,
        acceptanceId: action.acceptanceId,
      });
    }
    return replies;
  };
}

module.exports = { createWhatsAppBookingIntake };
