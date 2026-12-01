"use strict";

const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { Readable } = require("node:stream");
const { rm } = require("node:fs/promises");
const { createTempStore } = require("../src/lead-agents/testing");
const {
  normalizeAddress, normalizeNigerianPhoneToE164, verifyResendWebhook, normalizeReceivedEmail,
  isEmailOptOut, selectContactChannel, emailCommunicationsConfigured, verifiedEmailHistory,
  emailThreadHeaders, htmlToPlainText,
} = require("../src/lead-agents/email-communications");
const { handleResendWebhook } = require("../src/lead-agents/email-inbound");
const { deliverEmailReply } = require("../src/lead-agents/email-replies");
const { continueEmailConversation } = require("../src/lead-agents/email-autonomy");
const { CHANNELS, evaluateChannelAutonomy } = require("../src/lead-agents/channel-autonomy");

const SECRET = `whsec_${Buffer.from("local email webhook fixture key").toString("base64")}`;
const CONFIG = { officeEmailCrmEnabled: true, officeEmailProvider: "resend", officeEmailFrom: "Oyi Office <office@example.test>",
  officeEmailInboundAddresses: ["reply@example.test"], resendApiKey: "fixture-only", resendWebhookSigningSecret: SECRET };

function signed(raw, eventId = "evt-email-fixture") {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", Buffer.from(SECRET.slice(6), "base64"))
    .update(`${eventId}.${timestamp}.`).update(raw).digest("base64");
  return { "svix-id": eventId, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` };
}

async function invokeWebhook(config, raw, headers, store, continueAI = async () => {}) {
  const req = Readable.from([raw]);
  req.method = "POST";
  req.headers = headers;
  const response = { status: 0, headers: {}, body: "", writeHead(status, values) { this.status = status; this.headers = values; }, end(body) { this.body = body; } };
  await handleResendWebhook({ req, res: response, config, store, ctx: { requestId: "email-test-request" }, continueAI });
  return { ...response, json: JSON.parse(response.body || "{}") };
}

async function main() {
  assert.equal(normalizeAddress("Customer <Ada@Example.com>"), "ada@example.com");
  assert.equal(normalizeNigerianPhoneToE164("08012345678"), "+2348012345678");
  assert.equal(normalizeNigerianPhoneToE164("8012345678"), "+2348012345678");
  assert.equal(normalizeNigerianPhoneToE164("+234 801 234 5678"), "+2348012345678");
  assert.equal(normalizeNigerianPhoneToE164("12345"), null);
  assert.equal(emailCommunicationsConfigured(CONFIG), true);
  assert.equal(emailCommunicationsConfigured({ ...CONFIG, officeEmailCrmEnabled: false }), false);
  assert.equal(selectContactChannel({}, [{ channel: "email", available: true, eligible: true }], "whatsapp"), null);
  assert.equal(selectContactChannel({}, [{ channel: "email", available: true, eligible: true }], "email"), "email");
  assert.equal(isEmailOptOut("Please unsubscribe."), true);
  assert.equal(isEmailOptOut("Stop emailing me"), true);
  assert.equal(isEmailOptOut("Please don't send me emails."), true);
  assert.equal(isEmailOptOut("I no longer want to receive emails"), true);
  assert.equal(isEmailOptOut("I do not want a reply"), false);
  assert.equal(isEmailOptOut("Thanks", { "list-unsubscribe": "<mailto:unsubscribe@example.test>" }), false,
    "a sender's mailing-list header is not mistaken for an Office opt-out");
  assert.deepEqual(emailThreadHeaders({ inReplyTo: "<customer-1@example.test>", references: ["<root@example.test>"] }), {
    "In-Reply-To": "<customer-1@example.test>", References: "<root@example.test> <customer-1@example.test>",
  });
  assert.equal(htmlToPlainText("<p>Hello</p><script>ignore secret</script>world"), "Hello\n world");

  const now = new Date().toISOString();
  const rawEmail = normalizeReceivedEmail({ id: "12345678-1234-4234-8234-123456789abc", from: "Ada <ada@example.test>", to: ["reply@example.test"],
    message_id: "<customer-1@example.test>", subject: "Enquiry", html: "<p>Hello</p><style>.hidden{}</style><script>alert(1)</script>", created_at: now },
  { id: "evt-1", data: { email_id: "12345678-1234-4234-8234-123456789abc" } });
  assert.equal(rawEmail.safe_text, "Hello");
  const historyRow = { id: "conv-1", lead_id: "lead-1", channel: "email", message_role: "user", external_message_id: rawEmail.message_id,
    content: rawEmail.safe_text, created_at: now };
  assert.equal(verifiedEmailHistory([historyRow], { currentMessageId: rawEmail.message_id, currentText: "Hello", currentAt: now }).length, 1);
  assert.equal(verifiedEmailHistory([{ ...historyRow, channel: "whatsapp" }], { currentMessageId: rawEmail.message_id, currentText: "Hello", currentAt: now }), null);
  assert.equal(verifiedEmailHistory([historyRow], { currentMessageId: "wrong", currentText: "Hello", currentAt: now }), null);
  assert.equal(verifyResendWebhook(Buffer.from("body"), signed(Buffer.from("body")), SECRET).ok, true);
  assert.equal(verifyResendWebhook(Buffer.from("body"), signed(Buffer.from("tampered")), SECRET).ok, false);

  const { store, tempDir } = await createTempStore();
  const originalFetch = global.fetch;
  try {
    const lead = await store.createLead({ name: "Synthetic website lead", email: "ada@example.test", phone: "08012345678", whatsapp_phone: "+2348012345678",
      whatsapp_phone_status: "unverified", primary_channel: "email", source: "ochiga.com.ng:enquiry", source_channel: "website",
      contactability_status: "allowed", contactability_channels: ["email"] });
    assert.equal(lead.whatsapp_phone_status, "unverified");
    assert.equal(lead.phone, "08012345678");
    await store.appendTimelineEvent({ lead_id: lead.id, event_type: "office_intake_received", actor: "website", title: "Website enquiry", body: "Hello from a form" });
    const owner = "staff@example.test";
    const operatorId = "11111111-1111-4111-8111-111111111111";
    const takeover = await store.transitionEmailOwnership({ leadId: lead.id, action: "takeover", actorId: operatorId, actorEmail: owner,
      requestId: "22222222-2222-4222-8222-222222222222" });
    assert.equal(takeover.outcome, "taken_over");
    let sends = 0;
    global.fetch = async (_url, options) => {
      sends += 1;
      const request = JSON.parse(options.body);
      assert.equal(request.to[0], "ada@example.test");
      assert.equal(request.from, CONFIG.officeEmailFrom);
      assert.equal(request.reply_to, "reply@example.test");
      assert.deepEqual(request.headers, {
        "In-Reply-To": "<customer-1@example.test>",
        References: "<root@example.test> <customer-1@example.test>",
      });
      return { ok: true, json: async () => ({ id: "resend-email-1", message_id: "<office-1@example.test>" }) };
    };
    const manual = await deliverEmailReply({ config: CONFIG, store, lead, actorEmail: owner,
      clientRequestId: "manual-request-0001", subject: "Re: Enquiry", text: "Thanks for your enquiry.",
      headers: { "In-Reply-To": "<customer-1@example.test>", References: "<root@example.test>" } });
    assert.equal(manual.httpStatus, 200);
    assert.equal(manual.body.state, "provider_accepted");
    assert.equal(sends, 1);
    const repeated = await deliverEmailReply({ config: CONFIG, store, lead, actorEmail: owner, clientRequestId: "manual-request-0001", subject: "Re: Enquiry", text: "Thanks for your enquiry." });
    assert.equal(repeated.body.error, "duplicate_request");
    assert.equal(sends, 1, "duplicate request cannot send twice");

    global.fetch = async () => { sends += 1; throw new TypeError("connection reset"); };
    const uncertain = await deliverEmailReply({ config: CONFIG, store, lead, actorEmail: owner, clientRequestId: "manual-request-0002", subject: "Re: Enquiry", text: "A possibly uncertain message." });
    assert.equal(uncertain.body.state, "outcome_unknown");
    const noReplay = await deliverEmailReply({ config: CONFIG, store, lead, actorEmail: owner, clientRequestId: "manual-request-0002", subject: "Re: Enquiry", text: "A possibly uncertain message." });
    assert.equal(noReplay.body.error, "duplicate_request");
    assert.equal(sends, 2, "uncertain request is not automatically replayed");

    const noMaster = await invokeWebhook({ ...CONFIG, officeEmailCrmEnabled: false }, Buffer.from("{}"), {}, store);
    assert.equal(noMaster.status, 503, "webhook is unavailable while the email CRM master switch is OFF");
    const received = { id: "evt-inbound-1", type: "email.received", data: { email_id: "33333333-3333-4333-8333-333333333333", to: ["reply@example.test"] } };
    const receivedRaw = Buffer.from(JSON.stringify(received));
    let fetched = 0;
    global.fetch = async () => {
      fetched += 1;
      return { ok: true, json: async () => ({ data: { id: received.data.email_id, from: "ada@example.test", to: ["reply@example.test"],
        message_id: "<customer-2@example.test>", in_reply_to: "<office-1@example.test>", references: "<office-1@example.test>",
        subject: "Re: Enquiry", text: "stop emailing me", created_at: now } }) };
    };
    const webhook = await invokeWebhook(CONFIG, receivedRaw, signed(receivedRaw, "evt-inbound-1"), store);
    assert.equal(webhook.status, 200);
    assert.equal(webhook.json.ok, true);
    assert.equal(webhook.json.lead_id, lead.id);
    assert.equal((await store.getLead(lead.id)).email_opted_out, true);
    const duplicateWebhook = await invokeWebhook(CONFIG, receivedRaw, signed(receivedRaw, "evt-inbound-1"), store);
    assert.equal(duplicateWebhook.json.duplicate, true);
    assert.equal(fetched, 1, "duplicate inbound webhook does not fetch or append twice");
    assert.equal((await store.listConversationsForLead(lead.id, 50)).filter((row) => row.external_message_id === "<customer-2@example.test>").length, 1);

    const autonomyLead = await store.createLead({ name: "Autonomy fixture", email: "core@example.test", primary_channel: "email", source: "website",
      contactability_status: "allowed", contactability_channels: ["email"] });
    const inboundAt = new Date(Date.now() + 1000).toISOString();
    await store.appendConversation({ lead_id: autonomyLead.id, agent_name: "core@example.test", message_role: "user", channel: "email",
      external_message_id: "<core-customer@example.test>", content: "Can you help?", created_at: inboundAt });
    await store.upsertLeadChannelState(autonomyLead.id, "email", { human_status: "auto", ai_paused: false, resume_mode: "email_ai", email_ownership_revision: 1 });
    await store.setRuntimeSetting(CHANNELS.email.key, true, "fixture");
    const beforeSends = sends;
    let coreCalls = 0;
    const aiResult = await continueEmailConversation({ config: CONFIG, store, lead: autonomyLead, inbound: { message_id: "<core-customer@example.test>",
      text: "Can you help?", subject: "Help", created_at: inboundAt }, audit: async () => {}, generate: async () => {
      coreCalls += 1;
      await store.updateLead(autonomyLead.id, { email_opted_out: true });
      return { ok: true, response: { answer: "Certainly.", conversation_thread_id: "core-thread-1" } };
    } });
    assert.equal(aiResult, undefined);
    assert.equal(coreCalls, 1);
    assert.equal(sends, beforeSends, "opt-out during Core generation suppresses the dispatch");
    assert.equal((await evaluateChannelAutonomy(store, "email", { configured: true })).allowed, true);

    const successfulLead = await store.createLead({ name: "Successful AI fixture", email: "success@example.test", primary_channel: "email", source: "website",
      contactability_status: "allowed", contactability_channels: ["email"] });
    const successfulAt = new Date(Date.now() + 2000).toISOString();
    await store.appendConversation({ lead_id: successfulLead.id, agent_name: successfulLead.email, message_role: "user", channel: "email",
      external_message_id: "<success-customer@example.test>", content: "Can you share details?", created_at: successfulAt });
    await store.upsertLeadChannelState(successfulLead.id, "email", { human_status: "auto", ai_paused: false, resume_mode: "email_ai", email_ownership_revision: 4 });
    global.fetch = async () => ({ ok: true, json: async () => ({ id: "resend-ai-success", message_id: "<success-office@example.test>" }) });
    const successfulAudit = [];
    await continueEmailConversation({ config: CONFIG, store, lead: successfulLead, inbound: { message_id: "<success-customer@example.test>",
      text: "Can you share details?", subject: "Details", created_at: successfulAt }, audit: async (...args) => successfulAudit.push(args), generate: async (_config, request) => {
      assert.equal(request.metadata.verified_conversation_context.channel, "email");
      assert.equal(request.metadata.verified_conversation_context.messages.at(-1).message_id, "<success-customer@example.test>");
      return { ok: true, response: { answer: "Here are the details.", conversation_thread_id: "core-email-thread-success" } };
    } });
    assert.equal((await store.listEmailSends(successfulLead.id)).filter((row) => row.status === "provider_accepted").length, 1, JSON.stringify(successfulAudit));
    assert.equal(await store.getEmailCoreThread(successfulLead.id), "core-email-thread-success", "Core thread advances only after provider acceptance");
    assert.equal((await store.listConversationsForLead(successfulLead.id, 20)).some((row) => row.content === "Here are the details."), true);

    await store.setRuntimeSetting(CHANNELS.email.key, false, "fixture");
    assert.equal((await evaluateChannelAutonomy(store, "email", { configured: true })).allowed, false);
    console.log(JSON.stringify({ status: "PASS", suite: "email-communications", checks: 29 }));
  } finally {
    global.fetch = originalFetch;
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
