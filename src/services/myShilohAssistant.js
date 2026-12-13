'use strict';

const { clearSession } = require('./memory');
const { getClinicLocationReply } = require('../config/heidelbergGuide');
const clientContext = require('./myShilohClientContext');
const { createMyShilohReadTools } = require('./myShilohReadTools');
const { createMyShilohActionTools } = require('./myShilohActionTools');
const logger = require('../lib/logger');
const { requestsLastAppointment, lastVisitReply, guardBookingClaims, PREPARATION_FAILED_REPLY } = require('./myShilohAssistantReplyPolicy');

const MAX_MESSAGE_CHARS = 1000;
const MESSAGE_WINDOW_MS = 60 * 1000;
const MESSAGE_WINDOW_LIMIT = 12;

class MyShilohAssistantError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = 'MyShilohAssistantError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function normalizeMessage(value) {
  if (typeof value !== 'string') {
    throw new MyShilohAssistantError('MY_SHILOH_MESSAGE_INVALID', 'Please type a message for Shiloh.', 422);
  }
  const message = value.replace(/\r\n?/g, '\n').trim();
  if (!message) {
    throw new MyShilohAssistantError('MY_SHILOH_MESSAGE_EMPTY', 'Please type a message for Shiloh.', 422);
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    throw new MyShilohAssistantError(
      'MY_SHILOH_MESSAGE_TOO_LONG',
      'Please shorten your message and try again.',
      422,
    );
  }
  return message;
}

function conversationKey(sessionId) {
  const id = positiveId(sessionId);
  if (!id) throw new MyShilohAssistantError('MY_SHILOH_SESSION_INVALID', 'Your secure session is unavailable.', 401);
  const key = `myshiloh:${id}`;
  if (key.length > 32) throw new MyShilohAssistantError('MY_SHILOH_SESSION_INVALID', 'Your secure session is unavailable.', 401);
  return key;
}

function firstName(value = '') {
  return String(value || '').trim().split(/\s+/)[0] || 'Client';
}

function createMessageLimiter({
  now = () => Date.now(),
  windowMs = MESSAGE_WINDOW_MS,
  limit = MESSAGE_WINDOW_LIMIT,
} = {}) {
  const windows = new Map();

  function allow(key) {
    const timestamp = Number(now());
    const current = windows.get(key);
    if (!current || timestamp - current.startedAt >= windowMs) {
      windows.set(key, { startedAt: timestamp, count: 1 });
      return true;
    }
    if (current.count >= limit) return false;
    current.count += 1;
    return true;
  }

  function clear(key) {
    windows.delete(key);
  }

  return { allow, clear };
}

async function defaultAi(...args) {
  const { generateReply } = require('./ai');
  return generateReply(...args);
}

function createMyShilohAssistantService({
  ai = defaultAi,
  contextService = clientContext,
  readTools = createMyShilohReadTools({ contextService }),
  actionTools = createMyShilohActionTools(),
  clearConversationSession = clearSession,
  limiter = createMessageLimiter(),
} = {}) {
  if (!contextService || typeof contextService.getContext !== 'function') {
    throw new Error('My Shiloh client context service is required');
  }
  if (typeof ai !== 'function') throw new Error('Shiloh AI service is required');
  if (!readTools || !Array.isArray(readTools.definitions) || typeof readTools.execute !== 'function') {
    throw new Error('My Shiloh read tools are required');
  }
  if (!actionTools || !Array.isArray(actionTools.definitions) || typeof actionTools.execute !== 'function' || typeof actionTools.handles !== 'function') {
    throw new Error('My Shiloh action tools are required');
  }

  async function reply({ sessionId, crmV2ClientId, message } = {}) {
    const key = conversationKey(sessionId);
    const clientId = positiveId(crmV2ClientId);
    if (!clientId) {
      throw new MyShilohAssistantError('MY_SHILOH_CLIENT_INVALID', 'Your secure client profile is unavailable.', 401);
    }
    const cleanMessage = normalizeMessage(message);
    if (!limiter.allow(key)) {
      throw new MyShilohAssistantError(
        'MY_SHILOH_ASSISTANT_RATE_LIMITED',
        'Shiloh is receiving messages a little too quickly. Please try again shortly.',
        429,
      );
    }

    const context = await contextService.getContext({ crmV2ClientId: clientId });
    if (!context?.client) {
      throw new MyShilohAssistantError(
        'MY_SHILOH_CLIENT_UNAVAILABLE',
        'Your secure client profile is temporarily unavailable.',
        404,
      );
    }

    const contextVersion = String(context.version || 'my_shiloh_client_context_v1');
    const locationReply = getClinicLocationReply(cleanMessage);
    if (locationReply) return { reply: locationReply, contextVersion, action: null };

    // Resolve explicit last-visit requests deterministically under the same
    // history authority. Keep the server-derived review in conversation context.
    let repeatVisitReview = null;
    if (requestsLastAppointment(cleanMessage)) {
      try {
        const result = await readTools.execute('get_my_last_completed_visit', {}, { crmV2ClientId: clientId });
        repeatVisitReview = result.ok ? lastVisitReply(result.visit) : 'Your completed visit history is unavailable just now. Which treatment would you like to repeat?';
      } catch (_) {
        repeatVisitReview = 'Your completed visit history is unavailable just now. Which treatment would you like to repeat?';
      }
    }
    let preparedAction = null;
    let preparationFailed = false;
    const replyText = await ai(key, cleanMessage, {
      conversationKey: key,
      profileOverride: { name: firstName(context.client.name) },
      clientContext: repeatVisitReview ? { ...context, repeatVisitReview } : context,
      surface: 'my_shiloh',
      tools: repeatVisitReview ? [] : [...readTools.definitions, ...actionTools.definitions],
      toolExecutor: async (name, args) => {
        if (repeatVisitReview) return { ok: false, error: 'review_last_visit_first' };
        if (actionTools.handles(name)) {
          // A new preparation supersedes the previous one even if it throws,
          // returns no card, or the model later reaches its tool-round limit.
          preparedAction = null;
          preparationFailed = true;
          const result = await actionTools.execute(name, args, {
            sessionId: positiveId(sessionId),
            crmV2ClientId: clientId,
          });
          preparationFailed = result.modelResult?.ok !== true;
          if (!preparationFailed && result.clientAction) {
            preparedAction = result.clientAction;
          }
          return result.modelResult;
        }
        return readTools.execute(name, args, {
          crmV2ClientId: clientId,
        });
      },
      maxToolRounds: 4,
      onIncomplete: () => { preparedAction = null; preparationFailed = true; },
    });

    let safeReply = repeatVisitReview || (preparationFailed ? PREPARATION_FAILED_REPLY : guardBookingClaims(String(replyText || '').trim(), context));
    if (preparedAction?.type === 'cancel_appointment') {
      safeReply = 'I’ve prepared the cancellation for your appointment. Please review the confirmation card below. Nothing has changed yet.';
    }
    if (preparedAction?.type === 'reschedule_appointment') {
      safeReply = 'I’ve prepared that new time for your appointment. Please review the confirmation card below. Your current appointment is still unchanged.';
    }
    if (preparedAction?.type === 'consultation_form') {
      safeReply = 'You have a consultation form waiting. Use the Complete form button below to open it securely inside My Shiloh.';
    }
    if (preparedAction?.type === 'profile_details') {
      safeReply = 'You can update your personal details securely in your Profile. Use the button below to open them.';
    }
    if (preparedAction?.type === 'planning_request') {
      safeReply = 'I can help you start a request for Reception. Open the form below to review and send your plans. Nothing is booked yet.';
    }
    if (preparedAction?.type === 'booking_request') safeReply = 'Your booking is ready to review below. Nothing has been booked or reserved.';
    if (preparedAction?.type === 'visit_checklist') safeReply = 'Here is your visit checklist. Use Bookings for your secure forms and payment options.';
    if (preparedAction?.type === 'payment_options') safeReply = 'Your payment options are ready to review below. Nothing has been submitted or charged.';
    if (!safeReply) {
      throw new MyShilohAssistantError(
        'MY_SHILOH_ASSISTANT_EMPTY',
        'Shiloh could not answer that just now. Please try again.',
        503,
      );
    }

    return {
      reply: safeReply,
      contextVersion,
      action: preparedAction,
    };
  }

  async function clearConversation({ sessionId } = {}) {
    const key = conversationKey(sessionId);
    limiter.clear(key);
    try {
      await clearConversationSession(key);
    } catch (_) {
      // Client sign-out remains authoritative even if conversation cleanup is unavailable.
    }
  }

  return {
    reply,
    clearConversation,
  };
}

const service = createMyShilohAssistantService();

module.exports = {
  MAX_MESSAGE_CHARS,
  MESSAGE_WINDOW_MS,
  MESSAGE_WINDOW_LIMIT,
  MyShilohAssistantError,
  positiveId,
  normalizeMessage,
  conversationKey,
  firstName,
  createMessageLimiter,
  defaultAi,
  createMyShilohAssistantService,
  ...service,
};
