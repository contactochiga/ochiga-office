"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { rm } = require("node:fs/promises");
const { createConfig } = require("../src/lead-agents/config");
const { buildServer } = require("../src/lead-agents/server");
const { MemoryRateLimiter } = require("../src/lead-agents/rate-limit");
const { ToolExecutor } = require("../src/lead-agents/tools");
const { WebhookDispatcher } = require("../src/lead-agents/webhooks");
const { createTempStore } = require("../src/lead-agents/testing");
const { hashPassword } = require("../src/lead-agents/auth");
const { normalizeOfficeIntakeEnvelope, fileIntakeSubmission } = require("../src/lead-agents/office-intake");

const listen = (server) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server.address().port)); });
const close = (server) => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });

async function main() {
  const { store, tempDir } = await createTempStore();
  const servers = [];
  const priorFetch = global.fetch;
  let providerSends = 0;
  try {
    await store.ensureAdminUser({ email: "operator@example.test", password_hash: hashPassword("fixture-operator-123"), role: "super_admin", status: "active" });
    await store.ensureAdminUser({ email: "viewer@example.test", password_hash: hashPassword("fixture-viewer-123"), role: "resident", status: "active" });
    const config = { ...createConfig(), authMode: "required_api_key", apiKeys: ["email-route-fixture"], allowedOrigins: [],
      officeEmailCrmEnabled: true, officeEmailProvider: "resend", officeEmailFrom: "Oyi Office <office@example.test>",
      officeEmailInboundAddresses: ["reply@example.test"], resendApiKey: "fixture-only", resendWebhookSigningSecret: "whsec_Zml4dHVyZS1vbmx5" };
    const limiter = () => new MemoryRateLimiter({ windowMs: 60_000, maxRequests: 100 });
    const server = buildServer({ config, store, rateLimiter: limiter(), publicRateLimiter: limiter(), officeRateLimiter: limiter(), loginRateLimiter: limiter(),
      whatsappAdapter: { isConfigured: () => true, extractEvents: () => [], verifySignature: () => ({ ok: true }), sendTextMessage: async () => ({ delivered: true }) },
      metaSocialReplyAdapter: {}, openaiClient: {}, toolExecutor: new ToolExecutor({ store, config, log: () => {}, webhooks: new WebhookDispatcher({ config }) }) });
    const port = await listen(server); servers.push(server);
    const base = `http://127.0.0.1:${port}`;
    global.fetch = async (url, options = {}) => {
      if (String(url).startsWith("https://api.resend.com/emails")) {
        providerSends += 1;
        const body = JSON.parse(options.body);
        assert.deepEqual(body.to, ["website@example.test"]);
        assert.equal(body.subject, "Re: Website enquiry");
        return { ok: true, json: async () => ({ id: "resend-fixture-1", message_id: "<office-fixture@example.test>" }) };
      }
      return priorFetch(url, options);
    };
    const login = async (email, password) => {
      const response = await priorFetch(`${base}/api/lead-agents/admin/session/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      assert.equal(response.status, 200);
      return response.headers.get("set-cookie").split(";")[0];
    };
    const operator = await login("operator@example.test", "fixture-operator-123");
    const viewer = await login("viewer@example.test", "fixture-viewer-123");
    const envelope = normalizeOfficeIntakeEnvelope({ request_id: "email-route-intake", idempotency_key: "email-route-intake", source_channel: "website",
      source_site: "ochiga.com.ng", source_form: "website_enquiry", contact: { name: "Synthetic Contact", email: "website@example.test", phone: "08012345678", preferred_channel: "email" },
      consent: { email_contact: true }, payload: { message: "Synthetic website enquiry" } });
    await fileIntakeSubmission(store, envelope, { actor: "website" });
    const lead = (await store.listLeads()).find((row) => row.email === "website@example.test");
    assert.ok(lead);
    assert.equal(lead.whatsapp_phone_status, "unverified");

    const threadUrl = `${base}/api/lead-agents/admin/crm/relationships/${lead.id}?channel=email`;
    let thread = await (await priorFetch(threadUrl, { headers: { cookie: operator } })).json();
    assert.equal(thread.selected_channel, "email");
    assert.equal(thread.source.original_source.kind, "ochiga_website");
    assert.equal(thread.communication.email_reply.available, false, "email reply requires takeover first");
    assert.equal(thread.communication.communication_options.find((item) => item.channel === "whatsapp").eligible, false,
      "website phone number remains visible but is not treated as WhatsApp-verified");
    const ownershipUrl = `${base}/api/lead-agents/admin/leads/${lead.id}/email/takeover`;
    assert.equal((await priorFetch(ownershipUrl, { method: "POST", headers: { cookie: viewer, "content-type": "application/json" }, body: JSON.stringify({ client_request_id: "11111111-1111-4111-8111-111111111111" }) })).status, 403);
    assert.equal((await priorFetch(ownershipUrl, { method: "POST", headers: { cookie: operator, "content-type": "application/json" }, body: JSON.stringify({ client_request_id: "22222222-2222-4222-8222-222222222222" }) })).status, 200);

    const replyUrl = `${base}/api/lead-agents/admin/leads/${lead.id}/email/reply`;
    const replyBody = { subject: "Re: Website enquiry", body: "Thank you for contacting us.", client_request_id: "email-route-request-0001" };
    let reply = await priorFetch(replyUrl, { method: "POST", headers: { cookie: operator, "content-type": "application/json" }, body: JSON.stringify(replyBody) });
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).state, "provider_accepted");
    assert.equal(providerSends, 1);
    reply = await priorFetch(replyUrl, { method: "POST", headers: { cookie: operator, "content-type": "application/json" }, body: JSON.stringify(replyBody) });
    assert.equal(reply.status, 409);
    assert.equal(providerSends, 1, "replayed CRM submit is fenced before a second provider request");

    thread = await (await priorFetch(threadUrl, { headers: { cookie: operator } })).json();
    assert.equal(thread.thread.entries.some((entry) => entry.channel === "email" && entry.text === replyBody.body), true);
    assert.equal(thread.thread.entries.find((entry) => entry.text === replyBody.body).delivery.state, "sent");
    assert.equal(thread.communication.global_autonomous_responses, "off", "manual send does not activate email AI");
    assert.equal((await store.getRuntimeSetting("email_autonomous_responses_enabled")), null, "email autonomy remains absent/default OFF");
    console.log(JSON.stringify({ status: "PASS", suite: "email-conversation-routes", provider_sends: providerSends }));
  } finally {
    global.fetch = priorFetch;
    for (const server of servers) await close(server);
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
