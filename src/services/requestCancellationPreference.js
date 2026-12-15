'use strict';

// Server-only SQL. Tie a choice to this verified mobile and verification epoch.
// No phone number, message or bearer credential is stored in the audit event.
const binding = `encode(sha256(convert_to(concat_ws(':',c.id,c.normalized_mobile,
  extract(epoch from c.mobile_verified_at)), 'UTF8')),'hex')`;
const latest = `SELECT e.id,e.metadata
  FROM crm_audit_events e WHERE e.entity_type='crm_v2_client' AND e.entity_id=c.id
    AND e.action='my_shiloh.request_cancellation_whatsapp_v1'
  ORDER BY e.id DESC LIMIT 1`;
const optedIn = `COALESCE((SELECT choice.metadata->'enabled'='true'::jsonb
  AND choice.metadata->>'binding'=${binding} FROM (${latest}) choice),false)`;
const latestId = `COALESCE((SELECT choice.id FROM (${latest}) choice),0)`;
const version = (value,id) => require('node:crypto').createHash('sha256')
  .update(value + ':' + id).digest('hex');

async function preference(db, session, { enabled, available, revision } = {}) {
  const write = enabled !== undefined;
  if (write && (typeof enabled !== 'boolean' || (enabled && !available))) return null;
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const args = [session.sessionId, session.crmV2ClientId];
    const locked = await tx.query(`SELECT c.id FROM client_browser_sessions s
      JOIN crm_v2_clients c ON c.id=s.crm_v2_client_id
      WHERE s.id=$1 AND c.id=$2 AND s.revoked_at IS NULL AND s.expires_at>NOW()
        AND c.status='active' AND c.mobile_verified_at IS NOT NULL
        AND c.profile_status='registered' AND c.normalized_mobile ~ '^27[678][0-9]{8}$'
      ${write ? 'FOR UPDATE OF c' : ''}`, args);
    if (!locked.rows.length) { await tx.query('ROLLBACK'); return null; }
    const {rows:[state]} = await tx.query(`SELECT ${optedIn} AS enabled,
      ${binding} AS binding,${latestId} AS event_id FROM crm_v2_clients c WHERE c.id=$1`, [args[1]]);
    let eventId = state.event_id;
    if (write && revision !== version(state.binding,eventId)) { await tx.query('ROLLBACK'); return null; }
    if (write && state.enabled !== enabled) {
      const saved = await tx.query(`INSERT INTO crm_audit_events(action,entity_type,entity_id,metadata)
        VALUES ('my_shiloh.request_cancellation_whatsapp_v1','crm_v2_client',$1,$2::jsonb) RETURNING id`,
      [args[1], JSON.stringify({ enabled, binding: state.binding })]);
      eventId = saved.rows[0].id;
    }
    await tx.query('COMMIT');
    const current = write ? enabled : state.enabled;
    return { enabled: current, revision: version(state.binding,eventId) };
  } catch (e) {
    await tx.query('ROLLBACK');
    throw e;
  } finally { tx.release(); }
}

module.exports = { preference, optedIn, latestId };
