"use strict";

const { normalizeAddress, verifyResendWebhook, fetchReceivedEmail, normalizeReceivedEmail, isEmailOptOut } = require("./email-communications");

const statusFromEvent = (type) => ({ "email.delivered": "delivered", "email.bounced": "bounced", "email.complained": "complained" })[type] || "";

async function resolveLeadForEmail(store, message) {
  const refs = [...new Set([message.in_reply_to, ...message.references].filter(Boolean))].reverse();
  let matched = null;
  for (const reference of refs) {
    const row = await store.findEmailConversationByMessageId(reference);
    if (!row) continue;
    if (row.ambiguous) return { error: "email_thread_ambiguous" };
    const lead = await store.getLead(row.lead_id);
    if (!lead || normalizeAddress(lead.email) !== message.from) return { error: "email_thread_sender_mismatch" };
    if (matched && matched.id !== lead.id) return { error: "email_thread_ambiguous" };
    matched = lead;
  }
  if (matched) return { lead: matched, matched_by: "rfc_thread_headers" };
  const leads = await store.listLeads();
  const exact = leads.filter((lead) => normalizeAddress(lead.email) === message.from);
  if (exact.length === 1) return { lead: exact[0], matched_by: "unique_sender_address" };
  if (exact.length > 1) return { error: "email_sender_matches_multiple_leads" };
  return { lead: await store.createLead({ name: message.from.split("@")[0], email: message.from, primary_channel: "email",
    source_channel: "email", source: "email", status: "new", owner: "office_triage", contactability_status: "unknown", contactability_channels: [] }), matched_by: "new_email_lead" };
}

async function handleResendWebhook({ req, res, config, store, ctx, log = () => {}, audit = async () => {}, continueAI = async () => {} }) {
  const { readRawBodyBuffer, json, methodNotAllowed } = require("./http");
  if (req.method !== "POST") { methodNotAllowed(res, "POST"); return true; }
  if (!config.officeEmailCrmEnabled || !config.resendApiKey || !config.resendWebhookSigningSecret ||
      !Array.isArray(config.officeEmailInboundAddresses) || !config.officeEmailInboundAddresses.some(normalizeAddress)) {
    json(res, 503, { error: "email_webhook_not_configured" }, { "x-request-id": ctx.requestId });
    return true;
  }
  let raw;
  try { raw = await readRawBodyBuffer(req, 1024 * 1024); }
  catch (error) { json(res, error.statusCode || 413, { error: "webhook_body_invalid" }); return true; }
  const verified = verifyResendWebhook(raw, req.headers, config.resendWebhookSigningSecret);
  if (!verified.ok) {
    log("warn", "resend_email_webhook.signature_rejected", { request_id: ctx.requestId, reason: verified.reason, body_bytes: raw.length });
    json(res, 401, { error: "invalid_signature" }, { "x-request-id": ctx.requestId });
    return true;
  }
  let event;
  try { event = JSON.parse(raw.toString("utf8")); }
  catch { json(res, 400, { error: "invalid_json" }, { "x-request-id": ctx.requestId }); return true; }
  const eventType = String(event?.type || "");
  const data = event?.data || {};
  if (eventType === "email.received") {
    const providerId = String(data.email_id || "");
    if (!providerId) { json(res, 400, { error: "provider_email_id_required" }); return true; }
    let claim;
    try { claim = await store.claimEmailInbound(providerId); }
    catch { json(res, 503, { error: "email_claim_unavailable" }, { "x-request-id": ctx.requestId }); return true; }
    if (claim === "duplicate") { json(res, 200, { ok: true, duplicate: true }); return true; }
    if (claim !== "claimed") { json(res, 503, { error: "email_event_in_progress" }, { "x-request-id": ctx.requestId }); return true; }
    let fetched;
    try { fetched = await fetchReceivedEmail(config, providerId); }
    catch (error) {
      await store.settleEmailInbound(providerId, "retryable").catch(() => false);
      log("warn", "resend_email_webhook.fetch_failed", { request_id: ctx.requestId, provider_status: error.statusCode || null });
      json(res, 503, { error: "received_email_unavailable" }, { "x-request-id": ctx.requestId });
      return true;
    }
    const message = normalizeReceivedEmail(fetched, event);
    if (!message) { await store.settleEmailInbound(providerId, "completed").catch(() => false); json(res, 422, { error: "received_email_invalid" }, { "x-request-id": ctx.requestId }); return true; }
    const configuredAddresses = config.officeEmailInboundAddresses.map(normalizeAddress).filter(Boolean);
    if (!configuredAddresses.length || !message.to.split(",").some((address) => configuredAddresses.includes(address))) {
      await audit(null, "communication.email.inbound_rejected", "failure", { reason: "recipient_address_not_configured", provider_email_id: providerId });
      await store.settleEmailInbound(providerId, "completed").catch(() => false);
      json(res, 202, { ok: false, error: "recipient_not_configured" }, { "x-request-id": ctx.requestId });
      return true;
    }
    const resolution = await resolveLeadForEmail(store, message);
    if (!resolution.lead) {
      await store.appendInboundEvent({ channel: "email", provider: "resend", event_type: "unmatched_email", external_event_id: providerId,
        payload: { sender: message.from, recipient: message.to, subject: message.subject, reason: resolution.error } }).catch(() => null);
      await audit(null, "communication.email.inbound_unmatched", "failure", { reason: resolution.error, provider_email_id: providerId });
      await store.settleEmailInbound(providerId, "completed").catch(() => false);
      json(res, 202, { ok: false, error: resolution.error }, { "x-request-id": ctx.requestId });
      return true;
    }
    const lead = resolution.lead;
    const optedOut = isEmailOptOut(message.text, fetched.headers || {});
    try {
      await store.appendConversation({ lead_id: lead.id, agent_name: message.from, message_role: "user", channel: "email",
        external_message_id: message.message_id, parent_external_message_id: message.in_reply_to || null,
        content: message.safe_text, correlation_id: `resend-in:${providerId}`, created_at: message.created_at });
      await store.appendInboundEvent({ channel: "email", provider: "resend", event_type: "message", lead_id: lead.id, external_event_id: providerId,
        payload: { sender: message.from, recipient: message.to, message_id: message.message_id, in_reply_to: message.in_reply_to,
          references: message.references, subject: message.subject, text: message.safe_text, created_at: message.created_at, opted_out: optedOut,
          attachment_count: message.attachments.length, attachments: message.attachments } });
      await store.upsertLeadChannelState(lead.id, "email", { last_inbound_at: message.created_at, last_external_message_id: message.message_id });
      if (optedOut) await store.updateLead(lead.id, { email_opted_out: true });
      await store.settleEmailInbound(providerId, "completed", lead.id);
    } catch (error) {
      // Resend retries on 5xx. The conversation correlation key and provider
      // event unique index make a retry safe after partial persistence.
      log("error", "resend_email_webhook.persist_failed", { request_id: ctx.requestId, lead_id: lead.id, error: String(error?.message || error).slice(0, 100) });
      await store.settleEmailInbound(providerId, "retryable", lead.id).catch(() => false);
      json(res, 503, { error: "email_persistence_failed" }, { "x-request-id": ctx.requestId });
      return true;
    }
    await store.appendTimelineEvent({ lead_id: lead.id, event_type: optedOut ? "email_opt_out" : "email_received", actor: "customer",
      title: optedOut ? "Customer email opt-out recorded" : "Customer email received", metadata: { provider_email_id: providerId, matched_by: resolution.matched_by } }).catch(() => null);
    await audit(lead.id, "communication.email.inbound_received", "success", { provider_email_id: providerId, matched_by: resolution.matched_by, opted_out: optedOut });
    if (!optedOut) await continueAI({ lead, message: { ...message, text: message.safe_text } }).catch(() => null);
    json(res, 200, { ok: true, lead_id: lead.id }, { "x-request-id": ctx.requestId });
    return true;
  }
  const deliveryStatus = statusFromEvent(eventType);
  if (deliveryStatus) {
    const providerId = String(data.email_id || "");
    if (!providerId) { json(res, 400, { error: "provider_email_id_required" }); return true; }
    await store.updateEmailDelivery(providerId, deliveryStatus).catch(() => false);
    await store.appendInboundEvent({ channel: "email", provider: "resend", event_type: `delivery:${deliveryStatus}`, external_event_id: String(event.id || providerId),
      payload: { provider_email_id: providerId, delivery_status: deliveryStatus } }).catch(() => null);
    json(res, 200, { ok: true });
    return true;
  }
  json(res, 200, { ok: true, ignored: true });
  return true;
}

module.exports = { handleResendWebhook, resolveLeadForEmail };
