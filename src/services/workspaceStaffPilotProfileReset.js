'use strict';

const { createHmac } = require('node:crypto');
const { WorkspaceClientMutationError } = require('./workspaceClientMutationError');

function pilotIdentity(env) {
  const mobile = env.SHILOH_WHATSAPP_BOOKING_PILOT_RECIPIENT;
  const key = env.SHILOH_WHATSAPP_BOOKING_PILOT_KEY;
  if (
    env.SHILOH_WHATSAPP_BOOKING_PILOT_ENABLED !== 'true'
    || !/^27[678]\d{8}$/.test(mobile || '')
    || !/^[a-f0-9]{64}$/i.test(key || '')
  ) return null;

  const derive = purpose => createHmac('sha256', Buffer.from(key, 'hex')).update('booking-pilot:' + purpose).digest();
  return {
    mobile,
    slotDigest: createHmac('sha256', derive('admission')).update('booking-pilot:' + mobile).digest('hex'),
    registrationDigest: createHmac('sha256', derive('registration')).update('sender:' + mobile).digest('hex'),
  };
}

function configuredStaffPilotReset(env) {
  const identity = pilotIdentity(env);
  const clientId = Number(env.SHILOH_WHATSAPP_BOOKING_PILOT_RESET_CLIENT_ID);
  if (!identity || !Number.isSafeInteger(clientId) || clientId < 1
      || env.SHILOH_WHATSAPP_BOOKING_PILOT_RESET_ENABLED !== 'true') return null;
  return { ...identity, clientId };
}

async function requireCleanStaffPilotProfile(client, target, current, { locking = true } = {}) {
  const conflict = () => new WorkspaceClientMutationError(
    'WORKSPACE_STAFF_PILOT_RESET_LINKED',
    'The staff pilot profile or its booking history cannot be cleared safely. No records were deleted.',
    409,
  );
  if (current.normalized_mobile !== target.mobile || current.status !== 'active'
    || current.profile_status !== 'registered' || !current.mobile_verified_at) throw conflict();

  const slot = await client.query(
    `SELECT recipient_hash=$1 AS matches FROM public.whatsapp_booking_pilot_admission WHERE slot=1${locking ? ' FOR SHARE' : ''}`,
    [target.slotDigest],
  );
  if (slot.rows.length !== 1 || slot.rows[0].matches !== true) throw conflict();

  // These links can exist independently of the CRM row's foreign keys.
  // Short lock and statement timeouts keep this optional operation fail-closed under contention.
  if (locking) await client.query(`LOCK TABLE public.appointment_change_intents, public.appointment_lifecycle, public.booking_intents,
    public.booking_policy_acceptances, public.client_contacts, public.client_onboarding_sessions,
    public.client_sms_auth_challenges, public.conversation_sessions, public.payment_requests,
    public.user_profiles, public.whatsapp_booking_registration_grants
    IN SHARE MODE`);
  const phoneForms = [target.mobile, '0' + target.mobile.slice(2)];
  const { rows: [history] } = await client.query(`SELECT
    EXISTS(SELECT 1 FROM public.booking_intents WHERE phone=ANY($1::text[])) AS draft,
    EXISTS(SELECT 1 FROM public.booking_policy_acceptances WHERE regexp_replace(phone,'[^0-9]','','g')=ANY($1::text[])) AS terms`, [phoneForms]);
  if (history.draft || history.terms) {
    const reason = [history.draft && 'an unfinished booking draft', history.terms && 'a terms acceptance'].filter(Boolean).join(' and ');
    throw new WorkspaceClientMutationError('WORKSPACE_STAFF_PILOT_RESET_LINKED', 'This test profile has ' + reason + '.', 409);
  }
  const { rows: [evidence] } = await client.query(`SELECT (
    EXISTS (SELECT 1 FROM public.whatsapp_booking_registration_grants
      WHERE recipient_digest=$1 OR completed_client_id=$2)
    OR EXISTS (SELECT 1 FROM public.crm_v2_clients WHERE normalized_mobile=$3 AND id<>$2)
    OR EXISTS (SELECT 1 FROM public.client_contacts WHERE lower(contact_type) IN ('phone','telephone','mobile','whatsapp')
      AND regexp_replace(COALESCE(NULLIF(normalized_value,''),value), '[^0-9]', '', 'g')=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.payment_requests WHERE regexp_replace(payer_mobile,'[^0-9]','','g')=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.appointment_change_intents WHERE phone=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.appointment_lifecycle
      WHERE crm_v2_client_id=$2 OR regexp_replace(phone,'[^0-9]','','g')=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.client_onboarding_sessions WHERE phone=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.client_sms_auth_challenges WHERE normalized_mobile=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.conversation_sessions WHERE phone=ANY($4::text[]))
    OR EXISTS (SELECT 1 FROM public.user_profiles WHERE regexp_replace(phone,'[^0-9]','','g')=ANY($4::text[]))
  ) AS linked`, [target.registrationDigest, target.clientId, target.mobile, phoneForms]);
  if (evidence?.linked !== false) throw conflict();
}

module.exports = { pilotIdentity, configuredStaffPilotReset, requireCleanStaffPilotProfile };
