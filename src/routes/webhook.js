'use strict';

const express = require('express');
const {
  createWhatsAppStatusWebhookController,
  processWhatsAppStatusWebhook,
} = require('../controllers/whatsappStatusWebhookController');
const logger = require('../lib/logger');
const { createWhatsAppBookingIntake } = require('../services/whatsAppBookingIntake');

const { bookingEntryReplies, RECEPTION_TEXT } = require('../services/whatsAppBookingEntry');

function createWebhookRouter({
  booking = null,
  receiveBooking = createWhatsAppBookingIntake(),
  deliverAcknowledgement,
  deliverUnconfirmedBooking,
  deliverBookingLink,
  deliverGreeting,
  bookingChat,
  deliverBookingMenu,
  receiveNativeReview,
  registration,
  deliverRegistration,
  admission,
  bookingReady = () => true,
  deliverReceptionPrompt,
  persistStatuses,
} = {}) {
  if (
    admission &&
    (!booking || typeof admission.recordInbound !== 'function' || !admission.allowedSender)
  ) {
    throw new TypeError('Booking pilot requires an inbound admission service and staff number');
  }
  const configuration = admission
    ? { ...booking, allowedSender: admission.allowedSender }
    : booking;
  const router = express.Router();
  if (
    bookingChat &&
    (!booking ||
      typeof deliverBookingMenu !== 'function' ||
      typeof deliverBookingLink !== 'function')
  ) {
    throw new TypeError('WhatsApp chat booking requires its menu and link senders');
  }
  if (
    booking &&
    (!booking.providerSecret ||
      !booking.actionSecret ||
      !booking.phoneNumberId ||
      typeof deliverAcknowledgement !== 'function')
  ) {
    throw new TypeError(
      'WhatsApp booking requires provider authentication and an acknowledgement sender',
    );
  }
  if (!booking) {
    router.post(
      '/webhook',
      express.json({ limit: '2mb' }),
      persistStatuses
        ? createWhatsAppStatusWebhookController({ persistStatuses })
        : processWhatsAppStatusWebhook,
      (_req, res) => res.sendStatus(200),
    );
    return router;
  }

  const parseJson = express.json({
    limit: '2mb',
    verify(req, _res, bytes) {
      req.whatsAppRawBody = bytes;
    },
  });
  const recordStatus = createWhatsAppStatusWebhookController({
    persistStatuses,
    continueAfterStatuses: true,
  });
  router.post('/webhook', parseJson, recordStatus, async (req, res) => {
    try {
      if (
        !bookingReady() ||
        (admission &&
          !(await admission.recordInbound(
            req.whatsAppRawBody,
            req.get('X-Hub-Signature-256'),
            configuration,
          )))
      )
        return res.sendStatus(200);
      const senders = {
        link: deliverBookingLink,
        greeting: deliverGreeting,
        reception: deliverReceptionPrompt,
      };
      if (deliverBookingLink || deliverGreeting || deliverReceptionPrompt) {
        for (const { kind, ...reply } of bookingEntryReplies(
          req.whatsAppRawBody,
          req.get('X-Hub-Signature-256'),
          configuration,
          bookingChat,
          Boolean(registration),
        )) {
          if (registration && kind === 'link') {
            await registration.start(reply, {
              deliverBookingMenu,
              deliverRegistration,
              deliverReceptionPrompt: (input) =>
                deliverReceptionPrompt({ ...input, text: RECEPTION_TEXT }),
            });
          } else {
            await senders[kind]?.(reply);
          }
        }
      }
      if (bookingChat) {
        await bookingChat.receive(
          req.whatsAppRawBody,
          req.get('X-Hub-Signature-256'),
          configuration,
          deliverBookingMenu,
        );
      }
      await registration?.receive(
        req.whatsAppRawBody,
        req.get('X-Hub-Signature-256'),
        configuration,
        deliverBookingMenu,
      );
      await receiveNativeReview?.(
        req.whatsAppRawBody,
        req.get('X-Hub-Signature-256'),
        configuration,
      );
      const replies = await receiveBooking(
        req.whatsAppRawBody,
        req.get('X-Hub-Signature-256'),
        configuration,
      );
      for (const reply of replies) {
        if (reply.status === 'request_unconfirmed') {
          await deliverUnconfirmedBooking?.({
            recipient: reply.senderMobile,
            deduplicationKey: 'booking-unconfirmed:' + reply.acceptanceId,
          });
          continue;
        }
        // The delivery service must persist this key across process and provider retries.
        await deliverAcknowledgement({
          recipient: reply.senderMobile,
          text: reply.reply,
          deduplicationKey: 'booking-pending:' + reply.appointmentId,
        });
      }
      return res.sendStatus(200);
    } catch {
      (req.log || logger).warn('WhatsApp booking intake or acknowledgement failed safely');
      return res.sendStatus(503);
    }
  });
  return router;
}

module.exports = createWebhookRouter();
module.exports.createWebhookRouter = createWebhookRouter;
