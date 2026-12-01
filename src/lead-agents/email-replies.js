"use strict";

const crypto = require("node:crypto");
const { emailCommunicationsConfigured, emailThreadHeaders, sendResendEmail } = require("./email-communications");

const sha256 = (value) => crypto.createHash("sha256").update(String(value), "utf8").digest("hex");

async function deliverEmailReply({ config, store, lead, actorEmail, clientRequestId, subject, text, inboundMessageId, headers = {}, autonomous = false, audit = async () => {} }) {
  const recipient = String(lead?.email || "").trim().toLowerCase();
  if (!emailCommunicationsConfigured(config) || !recipient || lead.email_opted_out || (autonomous && !inboundMessageId) || !String(text || "").trim()) {
    return { httpStatus: 409, body: { ok: false, error: "email_reply_not_eligible" } };
  }
  const actor = String(actorEmail || "").trim().toLowerCase();
  const requestId = String(clientRequestId || "").trim();
  const cleanSubject = String(subject || "").trim();
  if (!actor || !requestId || requestId.length > 100 || !cleanSubject || cleanSubject.length > 998 || /[\r\n\0]/.test(cleanSubject) || text.length > 100_000) {
    return { httpStatus: 400, body: { ok: false, error: "invalid_email_reply" } };
  }
  const bodyHash = sha256(`${recipient}\n${cleanSubject}\n${text}`);
  let claim;
  try { claim = await store.claimEmailSend({ lead_id: lead.id, actor_email: actor, client_request_id: requestId, recipient, subject: cleanSubject, body: text, body_hash: bodyHash, inbound_message_id: inboundMessageId }); }
  catch {
    await audit("communication.email.manual_reply", "failure", { reason: "email_send_state_unavailable" }).catch(() => null);
    return { httpStatus: 503, body: { ok: false, error: "email_send_state_unavailable" } };
  }
  const attempt = claim?.record;
  if (!claim?.claimed) {
    if (attempt && attempt.body_hash !== bodyHash) return { httpStatus: 409, body: { ok: false, error: "request_id_reused" } };
    return { httpStatus: 409, body: { ok: false, error: "duplicate_request", state: attempt?.status || "unknown", send_id: attempt?.id || null } };
  }
  let authorized;
  try { authorized = await store.authorizeEmailDispatch(attempt.id, actor, autonomous, inboundMessageId); }
  catch { authorized = "email_dispatch_state_unavailable"; }
  if (authorized !== "authorized") {
    await store.settleEmailSend(attempt.id, "not_sent", "", "", authorized).catch(() => null);
    await audit(autonomous ? "communication.email.ai_reply" : "communication.email.manual_reply", "failure", { send_id: attempt.id, reason: authorized }).catch(() => null);
    return { httpStatus: 409, body: { ok: false, error: authorized, state: "not_sent", send_id: attempt.id } };
  }
  let result;
  try {
    result = await sendResendEmail(config, { to: recipient, subject: cleanSubject, text,
      headers: emailThreadHeaders({ inReplyTo: headers["In-Reply-To"], references: [headers.References] }),
      idempotencyKey: `office-email-${attempt.id}` });
  } catch (error) {
    // Once HTTP dispatch has begun, a timeout or server failure is uncertain.
    // Never retry this send automatically, even if the provider may support idempotency.
    const status = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500 ? "provider_rejected" : "outcome_unknown";
    await store.settleEmailSend(attempt.id, status, "", "", status === "outcome_unknown" ? "provider_outcome_unknown" : `provider_http_${error.statusCode}`).catch(() => null);
    await audit(autonomous ? "communication.email.ai_reply" : "communication.email.manual_reply", "failure", { send_id: attempt.id, state: status }).catch(() => null);
    return { httpStatus: status === "outcome_unknown" ? 202 : 502, body: { ok: false, error: status, state: status, send_id: attempt.id } };
  }
  if (!result.id) {
    await store.settleEmailSend(attempt.id, "outcome_unknown", "", "", "provider_response_missing_id").catch(() => null);
    return { httpStatus: 202, body: { ok: false, error: "outcome_unknown", state: "outcome_unknown", send_id: attempt.id } };
  }
  const settled = await store.settleEmailSend(attempt.id, "provider_accepted", result.id, result.message_id, "").catch(() => false);
  if (!settled) return { httpStatus: 202, body: { ok: false, error: "outcome_unknown", state: "outcome_unknown", send_id: attempt.id } };
  let recorded = false;
  try {
    await store.appendConversation({ lead_id: lead.id, agent_name: actor, message_role: "assistant", channel: "email",
      external_message_id: result.message_id || null, parent_external_message_id: inboundMessageId, content: text, correlation_id: attempt.id });
    recorded = true;
    await store.upsertLeadChannelState(lead.id, "email", { last_outbound_at: new Date().toISOString(), last_external_message_id: result.message_id || undefined });
  } catch { /* The ledger is durable and reconciliation can project the accepted message later. */ }
  await audit(autonomous ? "communication.email.ai_reply" : "communication.email.manual_reply", "success", { send_id: attempt.id, provider_email_id: result.id, rfc_message_id_present: Boolean(result.message_id), recorded }).catch(() => null);
  return { httpStatus: 200, body: { ok: true, accepted: true, recorded, state: "provider_accepted", send_id: attempt.id } };
}

module.exports = { deliverEmailReply };
