const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SupabaseLeadAgentsStore } = require("../src/lead-agents/store-supabase");
const { evaluateAutonomousWhatsAppPolicy, readWhatsAppAutonomySetting, WHATSAPP_AUTONOMY_SETTING_KEY } = require("../src/lead-agents/whatsapp-autonomy");

// Production (Supabase/PostgREST) store behaviour for the autonomy setting, with a recording fake HTTP client, plus static checks on the shipped Office UI and migration.
(async () => {
  const calls = [];
  const table = new Map();
  const store = new SupabaseLeadAgentsStore({ url: "https://example.supabase.co", serviceRoleKey: "k", requestTimeoutMs: 1000 });
  store.client = {
    get: async (url) => { calls.push(["GET", url]); const m = url.match(/office_runtime_settings\?key=eq\.([^&]+)/); if (m) { const r = table.get(decodeURIComponent(m[1])); return { data: r ? [r] : [] }; } return { data: [] }; },
    post: async (url, body, options) => { calls.push(["POST", url, body, options?.headers?.Prefer]); const row = { ...body }; table.set(body.key, row); return { data: [row] }; },
  };

  // missing row -> default OFF, known (not an error)
  const defaults = await readWhatsAppAutonomySetting(store);
  assert.deepEqual([defaults.known, defaults.enabled, defaults.source], [true, false, "default"]);
  assert.equal((await evaluateAutonomousWhatsAppPolicy(store)).allowed, false);

  // write: upsert on the key, merge-duplicates, returns previous and current
  const change = await store.setRuntimeSetting(WHATSAPP_AUTONOMY_SETTING_KEY, true, "admin@ochiga.local");
  assert.equal(change.previous, null); assert.equal(change.current.value, true); assert.equal(change.current.updated_by, "admin@ochiga.local");
  const post = calls.find((c) => c[0] === "POST");
  assert.match(post[1], /office_runtime_settings\?on_conflict=key/); assert.match(post[3], /merge-duplicates/);
  assert.equal((await evaluateAutonomousWhatsAppPolicy(store)).allowed, true);
  const second = await store.setRuntimeSetting(WHATSAPP_AUTONOMY_SETTING_KEY, false, "admin2@ochiga.local");
  assert.equal(second.previous.value, true, "the previous stored value is reported for the audit record");

  // reads are STRICT: transport errors, missing table (404/400) and malformed payloads are "unknown", never "false by default"
  for (const failure of [() => { const e = new Error("503"); e.response = { status: 503 }; throw e; }, () => { const e = new Error("relation does not exist"); e.response = { status: 404 }; throw e; }, () => { const e = new Error("bad"); e.response = { status: 400 }; throw e; }]) {
    store.client.get = async () => failure();
    const read = await readWhatsAppAutonomySetting(store);
    assert.equal(read.known, false); assert.equal(read.enabled, false);
    assert.equal((await evaluateAutonomousWhatsAppPolicy(store)).reason, "setting_unreadable");
  }
  store.client.get = async () => ({ data: "<html>gateway</html>" });
  assert.equal((await evaluateAutonomousWhatsAppPolicy(store)).allowed, false, "a malformed response never enables autonomy");
  store.client.get = async () => ({ data: [{ key: WHATSAPP_AUTONOMY_SETTING_KEY, value: "true" }] });
  assert.equal((await evaluateAutonomousWhatsAppPolicy(store)).allowed, false, "only the boolean true enables autonomy (a string does not)");
  // unconfirmed write is an error, not a success
  store.client.get = async () => ({ data: [] }); store.client.post = async () => ({ data: [] });
  await assert.rejects(() => store.setRuntimeSetting(WHATSAPP_AUTONOMY_SETTING_KEY, true, "a"), /write_unconfirmed/);
  // duplicate-inbound lookup
  store.client.get = async (url) => ({ data: /external_event_id=eq\.wamid\.1/.test(url) ? [{ id: 1 }] : [] });
  assert.equal(await store.hasInboundEvent({ channel: "whatsapp", eventType: "message", externalEventId: "wamid.1" }), true);
  assert.equal(await store.hasInboundEvent({ channel: "whatsapp", eventType: "message", externalEventId: "wamid.2" }), false);

  // provider-message claim: PostgREST emulation with primary-key + conditional-update semantics
  const claims = new Map();
  store.client = {
    get: async (url) => { const m = url.match(/whatsapp_inbound_claims\?provider_message_id=eq\.([^&]+)/); const r = m && claims.get(decodeURIComponent(m[1])); return { data: r ? [r] : [] }; },
    post: async (url, body, options) => {
      assert.match(url, /whatsapp_inbound_claims\?on_conflict=provider_message_id/); assert.match(options.headers.Prefer, /ignore-duplicates/);
      if (claims.has(body.provider_message_id)) return { data: [] };
      claims.set(body.provider_message_id, { ...body, claimed_at: new Date().toISOString(), reply_sent_at: null }); return { data: [claims.get(body.provider_message_id)] };
    },
    patch: async (url, body) => {
      const id = decodeURIComponent(url.match(/provider_message_id=eq\.([^&]+)/)[1]); const row = claims.get(id); if (!row) return { data: [] };
      const stale = url.match(/claimed_at=lt\.([^&]+)/);
      if (/status=eq\.processing/.test(url) && (row.status !== "processing" || (stale && !(Date.parse(row.claimed_at) < Date.parse(decodeURIComponent(stale[1])))))) return { data: [] };
      Object.assign(row, body); return { data: [row] };
    },
  };
  assert.equal((await store.claimInboundMessage({ providerMessageId: "wamid.c1", requestId: "r1" })).status, "claimed");
  assert.equal((await store.claimInboundMessage({ providerMessageId: "wamid.c1", requestId: "r2" })).status, "duplicate", "a second delivery loses the claim");
  assert.equal((await Promise.all(Array.from({ length: 10 }, () => store.claimInboundMessage({ providerMessageId: "wamid.c2" })))).filter((r) => r.status === "claimed").length, 1, "exactly one concurrent claimant wins");
  claims.get("wamid.c1").claimed_at = new Date(Date.now() - 10 * 60_000).toISOString();
  assert.equal((await store.claimInboundMessage({ providerMessageId: "wamid.c1" })).status, "takeover", "a stale processing claim can be taken over once");
  assert.equal((await store.claimInboundMessage({ providerMessageId: "wamid.c1" })).status, "duplicate", "...and then it is fresh again");
  await store.updateInboundClaim("wamid.c1", { status: "completed", reply_sent_at: new Date().toISOString() });
  claims.get("wamid.c1").claimed_at = new Date(Date.now() - 10 * 60_000).toISOString();
  const done = await store.claimInboundMessage({ providerMessageId: "wamid.c1" });
  assert.equal(done.status, "duplicate"); assert.equal(done.reply_sent, true, "a completed claim is never taken over");
  await assert.rejects(() => store.claimInboundMessage({ providerMessageId: "" }), /provider_message_id/);
  store.client.post = async () => { const e = new Error("db down"); e.response = { status: 503 }; throw e; };
  await assert.rejects(() => store.claimInboundMessage({ providerMessageId: "wamid.c9" }), /db down/);
  store.client.post = async () => ({ data: "<html/>" });
  await assert.rejects(() => store.claimInboundMessage({ providerMessageId: "wamid.c9" }), /malformed/);

  // migration + schema define the table and keep it out of anon access
  const migration = fs.readFileSync(path.join(__dirname, "..", "db", "20261014_office_runtime_settings.sql"), "utf8");
  assert.match(migration, /create table if not exists office_runtime_settings/); assert.match(migration, /enable row level security/);
  assert.doesNotMatch(migration, /inbound_events/, "the settings migration no longer touches inbound_events");
  const claimsSql = fs.readFileSync(path.join(__dirname, "..", "db", "20261015_whatsapp_inbound_claims.sql"), "utf8");
  assert.match(claimsSql, /provider_message_id text primary key/); assert.match(claimsSql, /on conflict \(provider_message_id\) do nothing/); assert.doesNotMatch(claimsSql, /\b(delete|truncate|update)\b\s+(from\s+)?(public\.)?inbound_events/i, "history is never modified");
  assert.match(fs.readFileSync(path.join(__dirname, "..", "db", "lead-agents-schema.sql"), "utf8"), /create table if not exists whatsapp_inbound_claims/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "db", "lead-agents-schema.sql"), "utf8"), /create table if not exists office_runtime_settings/);
  const socialSettingFence = fs.readFileSync(path.join(__dirname, "..", "db", "20261125_social_autonomy_setting_fence.sql"), "utf8");
  assert.match(socialSettingFence, /facebook_messenger_autonomous_responses_enabled/);
  assert.match(socialSettingFence, /instagram_direct_autonomous_responses_enabled/);
  assert.match(socialSettingFence, /for share/);
  assert.match(socialSettingFence, /office_social_autonomy_setting_before_dispatch/);

  // shipped Office UI
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "office", "office.js"), "utf8");
  assert.match(ui, /\/api\/lead-agents\/admin\/settings\/channel-autonomy/, "the unified control reads persisted server state");
  assert.match(ui, /method: "PUT", body: \{ channel, enabled \}/);
  assert.match(ui, /for \(const channel of \["whatsapp", "facebook", "instagram", "email"\]\)/, "four channel cards are rendered independently");
  assert.match(ui, /Account connection/); assert.match(ui, /Manual staff handling/); assert.match(ui, /Inbound/);
  assert.match(ui, /hasPermission\("integrations\.manage"\)/, "only administrators get the control");
  assert.match(ui, /channels = \(await apiGetChannelAutonomy\(\)\)\.channels/, "successful saves are re-read from the backend");
  assert.match(ui, /The control shows the current server value/, "a failed save refreshes and reports the actual persisted setting");
  assert.match(ui, /Could not verify the saved state:[\s\S]*All channels are treated as OFF until verified/, "unreadable post-save state is visibly fail-closed");
  assert.match(ui, /setting_saved_audit_failed/, "audit failure is distinct from a setting-save failure");
  assert.doesNotMatch(ui, /localStorage[^\n]*whatsapp_autonom/i, "the setting is never frontend-only state");
  assert.ok(ui.indexOf("await renderWhatsAppAutonomyPanel(outlet, token)") > ui.indexOf("async function renderSettingsView") && ui.indexOf("await renderWhatsAppAutonomyPanel(outlet, token)") < ui.indexOf("const syncSection", ui.indexOf("async function renderSettingsView")), "rendered inside Settings -> Integrations");
  console.log(JSON.stringify({ status: "PASS", suite: "whatsapp-autonomy-store-ui" }));
})().catch((error) => { console.error(error); process.exit(1); });
