"use strict";

const crypto = require("node:crypto");
const { buildPublicIntelligenceSession } = require("./public-intelligence");
const { buildOyiCoreCorporateConversationRequest, callOyiCoreCorporateConversation } = require("./oyi-core-gateway");
const { evaluateChannelAutonomy } = require("./channel-autonomy");
const { emailCommunicationsConfigured, verifiedEmailHistory } = require("./email-communications");
const { deliverEmailReply } = require("./email-replies");

async function continueEmailConversation({ config, store, lead, inbound, audit, generate = callOyiCoreCorporateConversation }) {
  const refuse = async (reason) => { await audit(lead.id, "communication.email.ai_suppressed", "suppressed", { reason, event_id: inbound.message_id }); };
  const configured = emailCommunicationsConfigured(config);
  const policy = await evaluateChannelAutonomy(store, "email", { configured });
  if (!policy.allowed || lead.email_opted_out || lead.contactability_status !== "allowed" ||
      !Array.isArray(lead.contactability_channels) || !lead.contactability_channels.includes("email") ||
      String(lead.primary_channel || "").toLowerCase() !== "email") return refuse(policy.allowed ? "email_consent_or_preference_required" : policy.reason);
  const state = await store.getLeadChannelState(lead.id, "email").catch(() => null);
  if (!state || state.ai_paused || state.human_status !== "auto" || state.resume_mode !== "email_ai") return refuse("email_human_or_pause_state");
  let rows;
  let previousThread;
  try {
    rows = (await store.listConversationsForLead(lead.id, 500)).filter((row) => row.channel === "email").slice(-201);
    previousThread = await store.getEmailCoreThread(lead.id);
  } catch { return refuse("email_context_unavailable"); }
  const history = verifiedEmailHistory(rows, { currentMessageId: inbound.message_id, currentText: inbound.text, currentAt: inbound.created_at });
  if (!history) return refuse("email_context_invalid");
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify(history)).digest("hex");
  const eventKey = `email-${crypto.createHash("sha256").update(inbound.message_id).digest("hex").slice(0, 48)}`;
  const session = buildPublicIntelligenceSession({ source_site: lead.source || "email", source_channel: "email", channel: "email", lead_id: lead.id, message: inbound.text });
  let result;
  try {
    result = await generate(config, buildOyiCoreCorporateConversationRequest({ session, lead, message: inbound.text, requestId: eventKey,
      body: { source: "email", source_channel: "email", conversation_thread_id: previousThread || null,
        verified_conversation_context: { version: 1, source: "office_crm", channel: "email", lead_ref: lead.id,
          conversation_thread_id: previousThread || null, complete: true, current_event_id: inbound.message_id, messages: history } } }));
  } catch { return refuse("oyi_core_unavailable"); }
  const [freshLead, freshState, freshPolicy, freshRows, freshThread] = await Promise.all([
    store.getLead(lead.id).catch(() => null), store.getLeadChannelState(lead.id, "email").catch(() => null),
    evaluateChannelAutonomy(store, "email", { configured }), store.listConversationsForLead(lead.id, 201).catch(() => null),
    store.getEmailCoreThread(lead.id).catch(() => null),
  ]);
  const freshHistory = freshRows && verifiedEmailHistory(freshRows, { currentMessageId: inbound.message_id, currentText: inbound.text, currentAt: inbound.created_at });
  if (!freshLead || freshLead.email_opted_out || !freshPolicy.allowed || !freshState || freshState.ai_paused ||
      freshState.human_status !== "auto" || freshState.resume_mode !== "email_ai" ||
      Number(freshState.email_ownership_revision || 0) !== Number(state.email_ownership_revision || 0) ||
      !freshHistory || crypto.createHash("sha256").update(JSON.stringify(freshHistory)).digest("hex") !== fingerprint || freshThread !== previousThread) {
    return refuse("email_context_or_policy_changed");
  }
  const answer = result?.ok && typeof result.response?.answer === "string" ? result.response.answer.trim() : "";
  const returnedThread = String(result?.response?.conversation_thread_id || "");
  if (!answer || answer.length > 4000 || result.response?.handoff_recommended || !returnedThread || (previousThread && returnedThread !== previousThread)) return refuse("email_core_answer_invalid");
  const delivery = await deliverEmailReply({ config, store, lead: freshLead, actorEmail: "oyi_email_autonomy", clientRequestId: `email-ai-${eventKey.slice(-48)}`,
    subject: inbound.subject ? (/^re:/i.test(inbound.subject) ? inbound.subject : `Re: ${inbound.subject}`).slice(0, 998) : "Re: your enquiry",
    text: answer, inboundMessageId: inbound.message_id, headers: { "In-Reply-To": inbound.message_id, References: inbound.message_id },
    autonomous: true, audit: (action, status, metadata) => audit(lead.id, action, status, metadata) });
  if (delivery.httpStatus === 200 && delivery.body?.accepted) await store.setEmailCoreThread(lead.id, returnedThread).catch(() => null);
}

module.exports = { continueEmailConversation };
