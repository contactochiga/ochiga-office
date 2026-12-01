"use strict";

const { createHmac, timingSafeEqual, createHash } = require("node:crypto");
const { resendRequest, sendCustomerEmail } = require("./email");

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MESSAGE_ID = /^<[^<>\s]{1,250}>$/;

function normalizeAddress(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/<([^<>]+)>\s*$/);
  const address = (match ? match[1] : raw).trim().toLowerCase();
  return EMAIL.test(address) && address.length <= 320 ? address : "";
}

// Preserve a lead's submitted phone separately; this helper only derives an
// E.164 candidate for a Nigerian number and is not proof of WhatsApp registration.
function normalizeNigerianPhoneToE164(value) {
  const raw = String(value || "").trim();
  if (!raw || /[a-z]/i.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  if (/^234[789][01]\d{8}$/.test(digits)) return `+${digits}`;
  if (/^0[789][01]\d{8}$/.test(digits)) return `+234${digits.slice(1)}`;
  if (/^[789][01]\d{8}$/.test(digits)) return `+234${digits}`;
  return null;
}

function verifyResendWebhook(rawBody, headers, secret, { now = Date.now(), toleranceSeconds = 300 } = {}) {
  const id = String(headers?.["svix-id"] || "").trim();
  const timestamp = String(headers?.["svix-timestamp"] || "").trim();
  const signatures = String(headers?.["svix-signature"] || "").trim();
  const signingSecret = String(secret || "").trim();
  if (!id || !/^[\w-]{1,200}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(signingSecret) || !signatures) {
    return { ok: false, reason: "signature_headers_invalid" };
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(now / 1000 - timestampSeconds) > toleranceSeconds) {
    return { ok: false, reason: "signature_timestamp_outside_window" };
  }
  let key;
  try { key = Buffer.from(signingSecret.slice("whsec_".length), "base64"); } catch { return { ok: false, reason: "signing_secret_invalid" }; }
  if (!key.length) return { ok: false, reason: "signing_secret_invalid" };
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(rawBody).digest("base64");
  const valid = signatures.split(/\s+/).some((part) => {
    const match = part.match(/^v1,([A-Za-z0-9+/=]+)$/);
    if (!match) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(match[1]);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  return valid ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  const value = key ? headers[key] : "";
  return Array.isArray(value) ? value.join(" ") : String(value || "");
}

function messageIds(value) {
  return [...new Set(String(value || "").match(/<[^<>\s]{1,250}>/g) || [])].filter((id) => MESSAGE_ID.test(id)).slice(-20);
}

function htmlToPlainText(value) {
  return String(value || "")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#0*39;/gi, "'").replace(/&quot;/gi, '"').replace(/\r/g, "").replace(/[\t ]+\n/g, "\n").trim();
}

function normalizeReceivedEmail(email, webhook) {
  const data = webhook?.data || {};
  const headers = email?.headers || {};
  const providerEmailId = String(data.email_id || email?.id || "").trim();
  const from = normalizeAddress(email?.from || data.from);
  const toValues = Array.isArray(email?.to) ? email.to : Array.isArray(data.to) ? data.to : typeof email?.to === "string" ? [email.to] : [];
  const to = [...new Set(toValues.map(normalizeAddress).filter(Boolean))].join(",");
  const messageId = String(email?.message_id || data.message_id || headerValue(headers, "Message-ID")).trim();
  const inReplyTo = messageIds(email?.in_reply_to || headerValue(headers, "In-Reply-To"))[0] || "";
  const references = messageIds(email?.references || headerValue(headers, "References"));
  const text = typeof email?.text === "string" ? email.text : "";
  const html = typeof email?.html === "string" ? email.html : "";
  const subject = String(email?.subject || data.subject || "").slice(0, 998);
  const createdAt = String(email?.created_at || data.created_at || webhook?.created_at || "");
  if (!/^[0-9a-f-]{36}$/i.test(providerEmailId) || !from || !to || !MESSAGE_ID.test(messageId) ||
      (!text.trim() && !html.trim()) || text.length > 100_000 || html.length > 200_000 || subject.includes("\0") ||
      !Number.isFinite(Date.parse(createdAt))) return null;
  return {
    provider_email_id: providerEmailId, from, to, message_id: messageId, in_reply_to: inReplyTo,
    references, subject, text: text.slice(0, 100_000), safe_text: (text.trim() ? text : htmlToPlainText(html)).slice(0, 100_000), html: html.slice(0, 200_000),
    created_at: new Date(createdAt).toISOString(),
    event_id: String(webhook?.id || "").slice(0, 200),
    body_hash: createHash("sha256").update(text || html, "utf8").digest("hex"),
    attachments: Array.isArray(email?.attachments) ? email.attachments.slice(0, 20).map((item) => ({
      id: String(item?.id || "").slice(0, 160), filename: String(item?.filename || "").slice(0, 255),
      content_type: String(item?.content_type || "application/octet-stream").slice(0, 160),
    })) : [],
  };
}

function isEmailOptOut(text, headers = {}) {
  // A sender's List-Unsubscribe header is about the sender's own list and is
  // not evidence that this customer opted out of Office email.
  const normalized = String(text || "").trim().replace(/[.!\s]+$/g, "");
  return /^(?:(?:please\s+)?unsubscribe(?: me)?|(?:please\s+)?stop(?: emailing me| sending me emails)?|(?:please\s+)?(?:do not|don't|do not want to) (?:email me|send me emails|send me any more emails)|(?:please\s+)?(?:remove|take) me off (?:your )?(?:email )?list|remove me from (?:your )?(?:email )?list|i (?:do not|don't|no longer) want to receive (?:any )?emails)$/i.test(normalized);
}

function selectContactChannel(lead, methods, preferred = lead?.primary_channel) {
  const allowed = new Set((methods || []).filter((item) => item?.available && item?.eligible).map((item) => item.channel));
  const requested = String(preferred || "").trim().toLowerCase();
  return allowed.has(requested) ? requested : null;
}

function emailCommunicationsConfigured(config) {
  return Boolean(config?.officeEmailCrmEnabled && config?.officeEmailProvider === "resend" &&
    config?.resendApiKey && normalizeAddress(config?.officeEmailFrom) &&
    crmReplyAddress(config) &&
    config?.resendWebhookSigningSecret);
}

function crmReplyAddress(config) {
  const addresses = config?.officeEmailInboundAddresses;
  return Array.isArray(addresses) ? addresses.map(normalizeAddress).find(Boolean) : undefined;
}

function verifiedEmailHistory(rows, { currentMessageId, currentText, currentAt } = {}) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 200) return null;
  const byId = new Map();
  for (const row of rows) {
    if (!row || row.channel !== "email" || !["user", "assistant"].includes(row.message_role)) return null;
    const id = String(row.external_message_id || row.correlation_id || row.id || "").trim();
    const text = String(row.content || "");
    const at = Date.parse(row.created_at || "");
    if (!id || !text.trim() || text.length > 100_000 || !Number.isFinite(at)) return null;
    const entry = { message_id: id, role: row.message_role === "user" ? "customer" : row.agent_name === "oyi_email_autonomy" ? "assistant" : "staff",
      text, created_at: new Date(at).toISOString() };
    const prior = byId.get(id);
    if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) return null;
    byId.set(id, entry);
  }
  const history = [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.message_id.localeCompare(b.message_id));
  const index = history.findIndex((item) => item.message_id === currentMessageId);
  if (index < 0) return null;
  const [current] = history.splice(index, 1);
  if (current.role !== "customer" || current.text !== currentText || Date.parse(current.created_at) !== Date.parse(currentAt) ||
      history.some((item) => item.created_at > current.created_at)) return null;
  history.push(current);
  return history;
}

function emailThreadHeaders({ inReplyTo = "", references = [] } = {}) {
  const replyTo = messageIds(inReplyTo)[0] || "";
  const refs = [...new Set([...references.flatMap(messageIds), ...messageIds(inReplyTo)])].slice(-20);
  return replyTo ? { "In-Reply-To": replyTo, References: refs.join(" ") } : {};
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

async function fetchReceivedEmail(config, emailId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(emailId || ""))) throw new Error("invalid_provider_email_id");
  return resendRequest(config, `/emails/receiving/${encodeURIComponent(emailId)}`);
}

async function sendResendEmail(config, message) {
  const recipient = normalizeAddress(message.to);
  const replyTo = crmReplyAddress(config);
  const subject = String(message.subject || "").trim();
  const text = String(message.text || "");
  if (!recipient || !replyTo || !subject || subject.length > 998 || /[\r\n\0]/.test(subject) || !text.trim() || text.length > 100_000) {
    throw new Error("invalid_email_message");
  }
  return sendCustomerEmail(config, { to: recipient, subject, text, html: `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`,
    replyTo, headers: message.headers, idempotencyKey: String(message.idempotencyKey || "") });
}

module.exports = { normalizeAddress, normalizeNigerianPhoneToE164, verifyResendWebhook, normalizeReceivedEmail, isEmailOptOut,
  selectContactChannel, emailCommunicationsConfigured, verifiedEmailHistory, emailThreadHeaders, htmlToPlainText, fetchReceivedEmail, sendResendEmail };
