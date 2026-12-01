const path = require("path");

function numberFromEnv(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Meta social DM channels a switch covers. Fail-closed: a missing or empty value, or any entry other than
// facebook / instagram, enables NO channel (the whole value is rejected rather than partially applied).
const META_SOCIAL_DM_CHANNELS = new Set(["facebook", "instagram"]);
function metaSocialChannelsFromEnv(value) {
  const entries = stringListFromEnv(value).map((item) => item.toLowerCase());
  const valid = entries.length > 0 && entries.every((item) => META_SOCIAL_DM_CHANNELS.has(item));
  return { channels: valid ? [...new Set(entries)] : [], invalid: entries.length > 0 && !valid };
}

function stringListFromEnv(value) {
  return String(value || "")
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// Exact channel/asset/sender bindings for narrowly scoped social outbound pilots.
// Malformed entries are dropped; an absent or empty setting permits nobody.
function metaSocialRecipientBindingsFromEnv(value) {
  return [...new Set(stringListFromEnv(value).flatMap((item) => {
    const match = item.match(/^(facebook|instagram):([0-9]{1,32}):([0-9]{1,32})$/i);
    return match ? [`${match[1].toLowerCase()}:${match[2]}:${match[3]}`] : [];
  }))];
}

function metaSocialRecipientPolicyFromEnv(value) {
  return value === "verified_inbound_support" ? value : "pilot_allowlist";
}

// intake.submit: website enquiries (POST /api/office/intake). catalogue.public.read: the read-only public catalogue projection
// (GET /api/public/catalogue/*, Phase 2 stage 4). A website gets a separate key per scope; neither is ever a privileged key.
const KNOWN_API_KEY_SCOPES = new Set(["intake.submit", "catalogue.public.read"]);

// Malformed entries are dropped (never widened): an entry needs a client name, a 64-hex SHA-256 digest and at least one known scope.
function scopedApiKeysFromEnv(value) {
  if (!value) return [];
  let parsed;
  try { parsed = JSON.parse(value); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((entry) => ({
      client: String(entry && entry.client || "").trim(),
      keySha256: String(entry && entry.key_sha256 || "").trim().toLowerCase(),
      scopes: Array.isArray(entry && entry.scopes) ? entry.scopes.map(String).filter((scope) => KNOWN_API_KEY_SCOPES.has(scope)) : [],
    }))
    .filter((entry) => /^[a-z0-9_-]{1,40}$/.test(entry.client) && /^[0-9a-f]{64}$/.test(entry.keySha256) && entry.scopes.length > 0);
}

function booleanFromEnv(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function createConfig() {
  const cwd = process.cwd();

  return {
    port: numberFromEnv(process.env.LEAD_AGENTS_PORT, 8787),
    host: process.env.LEAD_AGENTS_HOST || "0.0.0.0",
    openaiApiKey: process.env.OPENAI_API_KEY || "",
    openaiBaseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    openaiModel: process.env.OPENAI_MODEL || "gpt-5-mini",
    openaiTranscriptionModel: process.env.OPENAI_TRANSCRIPTION_MODEL || "whisper-1",
    requestTimeoutMs: numberFromEnv(process.env.LEAD_AGENTS_REQUEST_TIMEOUT_MS, 120000),
    maxToolRounds: numberFromEnv(process.env.LEAD_AGENTS_MAX_TOOL_ROUNDS, 8),
    maxConversationMessages: numberFromEnv(
      process.env.LEAD_AGENTS_MAX_CONVERSATION_MESSAGES,
      24
    ),
    storePath:
      process.env.LEAD_AGENTS_STORE_PATH ||
      path.join(cwd, "data", "lead-agents-store.json"),
    founderWebhookUrl: process.env.FOUNDER_ALERT_WEBHOOK_URL || "",
    founderWebhookSecret: process.env.FOUNDER_ALERT_WEBHOOK_SECRET || "",
    demoWebhookUrl: process.env.DEMO_WEBHOOK_URL || "",
    demoWebhookSecret: process.env.DEMO_WEBHOOK_SECRET || "",
    allowedOrigins: stringListFromEnv(process.env.LEAD_AGENTS_ALLOWED_ORIGINS),
    // The one canonical browser origin for every Office identity link.
    // Production must set this explicitly; local development may omit it
    // so links follow the localhost request that started the operation.
    officeAppUrl: String(
      process.env.OFFICE_APP_URL ||
      (process.env.NODE_ENV === "production" ? "https://office.ochiga.com.ng" : "")
    ).replace(/\/$/, ""),
    // The Facility owner-activation email must send the invited owner to
    // the actual facility-oyi Next.js frontend, not any Backend/API
    // host. FACILITY_APP_URL is Backend's own established name for this
    // exact origin (already referenced in Ochiga-backend's CORS
    // allowlist, src/config/originPolicy.ts) -- reusing it here rather
    // than inventing a new name. Production incident: the activation
    // link previously used officeFacilityBaseUrl, which is a genuinely
    // different, pre-existing config group (Office -> Backend's own
    // "facility export" API surface, see office-sync.js) that happens to
    // share the word "facility" -- not a frontend URL at all. The
    // fallback below is the real, empirically-confirmed live production
    // domain (facility.oyi.com does not resolve; facility-oyi.vercel.app
    // 404s on real routes; facility.getoyi.com serves /login and
    // /facility-invite with 200), not a guess.
    facilityAppUrl: String(
      process.env.FACILITY_APP_URL ||
      (process.env.NODE_ENV === "production" ? "https://facility.getoyi.com" : "")
    ).replace(/\/$/, ""),
    defaultLeadSource: process.env.LEAD_AGENTS_DEFAULT_SOURCE || "website_chat",
    environment: process.env.NODE_ENV || "development",
    storeDriver: process.env.LEAD_AGENTS_STORE_DRIVER || "file",
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
    authMode: process.env.LEAD_AGENTS_AUTH_MODE || "optional_api_key",
    apiKeys: stringListFromEnv(process.env.LEAD_AGENTS_API_KEYS),
    // Narrow integration credentials (e.g. the GetOyi website). JSON list of { "client", "key_sha256", "scopes" }; only the SHA-256
    // digest of each key is configured here. A scoped key never becomes an admin principal (see auth.js / SCOPED_ROUTES in server.js).
    scopedApiKeys: scopedApiKeysFromEnv(process.env.LEAD_AGENTS_SCOPED_API_KEYS),
    // Public catalogue (Phase 2 stage 4). The signing secret keys preview links (falls back to a domain-separated derivative of the
    // session secret); the revalidation URL/secret let Office tell GetOyi to refresh its Hardware pages after a public change.
    catalogueSigningSecret: process.env.CATALOGUE_SIGNING_SECRET || "",
    getoyiPublicBaseUrl: String(process.env.GETOYI_PUBLIC_BASE_URL || "https://getoyi.com").replace(/\/$/, ""),
    getoyiRevalidateUrl: process.env.GETOYI_REVALIDATE_URL || "",
    getoyiRevalidateSecret: process.env.GETOYI_REVALIDATE_SECRET || "",
    getoyiRevalidateTimeoutMs: numberFromEnv(process.env.GETOYI_REVALIDATE_TIMEOUT_MS, 5000),
    edgeAgentTokens: stringListFromEnv(
      process.env.OYI_EDGE_AGENT_TOKENS || process.env.OYI_EDGE_AGENT_TOKEN
    ),
    adminEmail: process.env.LEAD_AGENTS_ADMIN_EMAIL || "",
    adminPassword: process.env.LEAD_AGENTS_ADMIN_PASSWORD || "",
    adminRole: process.env.LEAD_AGENTS_ADMIN_ROLE || "admin",
    sessionSecret:
      process.env.LEAD_AGENTS_SESSION_SECRET ||
      process.env.LEAD_AGENTS_API_KEYS ||
      "lead-agents-dev-session-secret",
    sessionCookieName:
      process.env.LEAD_AGENTS_SESSION_COOKIE_NAME || "lead_agents_admin",
    sessionTtlMs: numberFromEnv(
      process.env.LEAD_AGENTS_SESSION_TTL_MS,
      7 * 24 * 60 * 60 * 1000
    ),
    rateLimitWindowMs: numberFromEnv(
      process.env.LEAD_AGENTS_RATE_LIMIT_WINDOW_MS,
      60_000
    ),
    rateLimitMaxRequests: numberFromEnv(
      process.env.LEAD_AGENTS_RATE_LIMIT_MAX_REQUESTS,
      60
    ),
    officeRateLimitWindowMs: numberFromEnv(
      process.env.LEAD_AGENTS_OFFICE_RATE_LIMIT_WINDOW_MS,
      numberFromEnv(process.env.LEAD_AGENTS_RATE_LIMIT_WINDOW_MS, 60_000)
    ),
    officeRateLimitMaxRequests: numberFromEnv(
      process.env.LEAD_AGENTS_OFFICE_RATE_LIMIT_MAX_REQUESTS,
      300
    ),
    loginRateLimitWindowMs: numberFromEnv(
      process.env.LEAD_AGENTS_LOGIN_RATE_LIMIT_WINDOW_MS,
      15 * 60 * 1000
    ),
    loginRateLimitMaxAttempts: numberFromEnv(
      process.env.LEAD_AGENTS_LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
      10
    ),
    publicWidgetRateLimitWindowMs: numberFromEnv(
      process.env.PUBLIC_WIDGET_RATE_LIMIT_WINDOW_MS,
      numberFromEnv(process.env.LEAD_AGENTS_RATE_LIMIT_WINDOW_MS, 60_000)
    ),
    publicWidgetRateLimitMaxRequests: numberFromEnv(
      process.env.PUBLIC_WIDGET_RATE_LIMIT_MAX_REQUESTS,
      18
    ),
    publicWidgetMaxMessageChars: numberFromEnv(
      process.env.PUBLIC_WIDGET_MAX_MESSAGE_CHARS,
      1800
    ),
    salesWebhookUrl: process.env.SALES_ALERT_WEBHOOK_URL || "",
    salesWebhookSecret: process.env.SALES_ALERT_WEBHOOK_SECRET || "",
    whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "",
    whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
    whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "",
    whatsappBusinessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "",
    // Shadow envelope observation (whatsapp-envelope-observation.js): an ISO timestamp; observation runs only until then (at most 7 days ahead). Empty = off.
    whatsappEnvelopeObservationUntil: process.env.OFFICE_WHATSAPP_ENVELOPE_OBSERVATION_UNTIL || "",
    whatsappApiVersion: process.env.WHATSAPP_API_VERSION || "v22.0",
    // display only (Settings -> Integrations -> WhatsApp); never used for sending
    whatsappDisplayNumber: process.env.WHATSAPP_DISPLAY_NUMBER || "",
    metaAppId: process.env.META_APP_ID || "",
    metaAppSecret: process.env.META_APP_SECRET || "",
    metaOAuthRedirectUri: process.env.META_OAUTH_REDIRECT_URI || "",
    metaTokenEncryptionKey: process.env.OFFICE_META_TOKEN_ENCRYPTION_KEY || "",
    metaSocialWebhookCallbackUrl: process.env.META_SOCIAL_WEBHOOK_CALLBACK_URL || "",
    whatsappWebhookCallbackUrl: process.env.WHATSAPP_WEBHOOK_CALLBACK_URL || "",
    metaSocialInboundEnabled: process.env.OFFICE_META_SOCIAL_INBOUND_ENABLED === "true",
    // Per-channel DM control (C0): Messenger and Instagram DMs are processed only when the global switch is on AND the channel is listed.
    metaSocialInboundChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_SOCIAL_INBOUND_CHANNELS).channels,
    metaSocialInboundChannelsInvalid: metaSocialChannelsFromEnv(process.env.OFFICE_META_SOCIAL_INBOUND_CHANNELS).invalid,
    metaSocialOutboundEnabled: process.env.OFFICE_META_SOCIAL_OUTBOUND_ENABLED === "true",
    metaSocialOutboundChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_SOCIAL_OUTBOUND_CHANNELS).channels,
    metaSocialAiChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_SOCIAL_AI_CHANNELS).channels,
    metaSocialOutboundRecipientBindings: metaSocialRecipientBindingsFromEnv(process.env.OFFICE_META_SOCIAL_OUTBOUND_RECIPIENTS),
    // The single-recipient pilot remains the default. The broader mode only covers verified inbound customer conversations.
    metaSocialOutboundRecipientPolicy: metaSocialRecipientPolicyFromEnv(process.env.OFFICE_META_SOCIAL_OUTBOUND_RECIPIENT_POLICY),
    // Content → Posts & Comments: public comments on Facebook Page and Instagram posts (ingestion only). Independent of DMs.
    metaSocialCommentsInboundEnabled: process.env.OFFICE_META_COMMENTS_INBOUND_ENABLED === "true",
    // Staff-requested, read-only Graph lookups of Page posts and Instagram media for Content → Posts (C2).
    metaSocialPostsSyncEnabled: process.env.OFFICE_META_POSTS_SYNC_ENABLED === "true",
    // Staff hide/unhide of public comments with read-back confirmation (C3). No deletion, no replies, nothing automatic.
    metaSocialCommentsModerationEnabled: process.env.OFFICE_META_COMMENTS_MODERATION_ENABLED === "true",
    metaSocialPublishingEnabled: process.env.OFFICE_META_PUBLISHING_ENABLED === "true",
    metaSocialPublishingChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_PUBLISHING_CHANNELS).channels,
    metaSocialPublishingSchedulerEnabled: process.env.OFFICE_META_PUBLISHING_SCHEDULER_ENABLED === "true",
    metaSocialPublishingRecoveryThresholdMs: Math.max(60_000, Math.min(numberFromEnv(process.env.OFFICE_META_PUBLISHING_RECOVERY_THRESHOLD_MS, 5 * 60 * 1000), 24 * 60 * 60 * 1000)),
    metaSocialCommentRepliesEnabled: process.env.OFFICE_META_COMMENT_REPLIES_ENABLED === "true",
    metaSocialCommentReplyChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_COMMENT_REPLY_CHANNELS).channels,
    metaSocialAnalyticsEnabled: process.env.OFFICE_META_ANALYTICS_ENABLED === "true",
    metaSocialAnalyticsChannels: metaSocialChannelsFromEnv(process.env.OFFICE_META_ANALYTICS_CHANNELS).channels,
    // Sample Facebook/Instagram posts in Content, clearly marked, only while no Page or Instagram account is connected. Never stored or sent.
    contentSocialDemoEnabled: process.env.OFFICE_CONTENT_SOCIAL_DEMO_ENABLED === "true",
    metaSocialOperatorIds: stringListFromEnv(process.env.OFFICE_META_SOCIAL_OPERATOR_IDS)
      .filter((id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)).map((id) => id.toLowerCase()),
    metaSocialGraphVersion: process.env.META_SOCIAL_GRAPH_VERSION || "",
    metaSocialVerifyToken: process.env.META_SOCIAL_VERIFY_TOKEN || "",
    // "enforce" (default): unsigned / badly signed / unauthenticatable WhatsApp webhooks are refused before anything is parsed or stored. "report" exists ONLY as an
    // explicit, temporary rollout aid (legacy behaviour: failures are logged and counted but processed); it must be set deliberately and is shown in /healthz.
    whatsappWebhookSignatureMode: String(process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE || "enforce").trim().toLowerCase() === "report" ? "report" : "enforce",
    metaAccessToken: process.env.META_ACCESS_TOKEN || "",
    instagramBusinessAccountId: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || "",
    instagramAccessToken: process.env.INSTAGRAM_ACCESS_TOKEN || "",
    facebookPageId: process.env.FACEBOOK_PAGE_ID || "",
    facebookPageAccessToken:
      process.env.FACEBOOK_PAGE_ACCESS_TOKEN ||
      process.env.FACEBOOK_ACCESS_TOKEN ||
      process.env.FACEBOOK_TOKEN ||
      "",
    linkedinClientId: process.env.LINKEDIN_CLIENT_ID || "",
    linkedinClientSecret: process.env.LINKEDIN_CLIENT_SECRET || "",
    linkedinOrganizationId: process.env.LINKEDIN_ORGANIZATION_ID || "",
    linkedinRedirectUri: process.env.LINKEDIN_REDIRECT_URI || "",
    linkedinAccessToken: process.env.LINKEDIN_ACCESS_TOKEN || "",
    googleOAuthClientId: process.env.GOOGLE_OAUTH_CLIENT_ID || "",
    googleOAuthClientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
    googleAdsDeveloperToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "",
    googleAdsCustomerId: process.env.GOOGLE_ADS_CUSTOMER_ID || "",
    googleAnalyticsPropertyId: process.env.GOOGLE_ANALYTICS_PROPERTY_ID || "",
    googleAnalyticsMeasurementId: process.env.GOOGLE_ANALYTICS_MEASUREMENT_ID || "",
    officeFacilityBaseUrl: process.env.OFFICE_FACILITY_BASE_URL || "",
    officeFacilityApiKey: process.env.OFFICE_FACILITY_API_KEY || "",
    officeFacilityBearerToken: process.env.OFFICE_FACILITY_BEARER_TOKEN || "",
    officeFacilityExportPath: process.env.OFFICE_FACILITY_EXPORT_PATH || "",
    officeConsumerBaseUrl: process.env.OFFICE_CONSUMER_BASE_URL || "",
    officeConsumerApiKey: process.env.OFFICE_CONSUMER_API_KEY || "",
    officeConsumerBearerToken: process.env.OFFICE_CONSUMER_BEARER_TOKEN || "",
    officeConsumerExportPath: process.env.OFFICE_CONSUMER_EXPORT_PATH || "",
    // Ochiga Website's own real health endpoint (added alongside its
    // Oyi Cross-Surface Observability Closure work) — replaces trace-
    // inference in System Health with a genuine probe, same pattern as
    // Facility/Consumer above. www. is the real production alias
    // (bare ochiga.com.ng 307-redirects here) — pointing directly at
    // it avoids an unnecessary redirect hop on every probe.
    officeWebsiteBaseUrl: process.env.OFFICE_WEBSITE_BASE_URL || "https://www.ochiga.com.ng",
    officeWebsiteHealthPath: process.env.OFFICE_WEBSITE_HEALTH_PATH || "/api/health",
    // Oyi Cross-Surface Observability Closure — Backend's new safe,
    // cross-surface read endpoint (Consumer/Facility/Website-Oyi-widget
    // conversation, voice, vision and device-execution activity Office's
    // own local traces table has no visibility into).
    officeObservabilityEventsPath:
      process.env.OFFICE_OBSERVABILITY_EVENTS_PATH || "/office/observability/events",
    // Intelligence System Visibility, Slice 1 — Backend's live capability
    // registry introspection + system summary, safe structural metadata
    // only (see Ochiga-backend src/routes/officeExport.ts's own header
    // comment for the exact safety boundary).
    officeIntelligenceCapabilitiesPath:
      process.env.OFFICE_INTELLIGENCE_CAPABILITIES_PATH || "/office/intelligence/capabilities",
    officeIntelligenceSummaryPath:
      process.env.OFFICE_INTELLIGENCE_SUMMARY_PATH || "/office/intelligence/summary",
    // Intelligence System Visibility, Slice 2 — Overview + Attention/
    // Human Intervention. Same safety boundary as the Slice 1 paths
    // above.
    officeIntelligenceOverviewPath:
      process.env.OFFICE_INTELLIGENCE_OVERVIEW_PATH || "/office/intelligence/overview",
    officeIntelligenceInterventionsPath:
      process.env.OFFICE_INTELLIGENCE_INTERVENTIONS_PATH || "/office/intelligence/interventions",
    // Intelligence System Visibility, Slice 3 — Worker Visibility. Same
    // safety boundary as the Slice 1/2 paths above.
    officeIntelligenceWorkersPath:
      process.env.OFFICE_INTELLIGENCE_WORKERS_PATH || "/office/intelligence/workers",
    // Intelligence System Visibility, Slice 4 — Goals & Decisions and
    // Actions & Workflows. Same safety boundary as the Slice 1/2/3 paths
    // above.
    officeIntelligenceGoalsPath:
      process.env.OFFICE_INTELLIGENCE_GOALS_PATH || "/office/intelligence/goals",
    officeIntelligenceDecisionsPath:
      process.env.OFFICE_INTELLIGENCE_DECISIONS_PATH || "/office/intelligence/decisions",
    officeIntelligenceActionsPath:
      process.env.OFFICE_INTELLIGENCE_ACTIONS_PATH || "/office/intelligence/actions",
    // Intelligence System Visibility, Slice 5 — Governed Knowledge. Same
    // safety boundary as the Slice 1-4 paths above.
    officeIntelligenceKnowledgePath:
      process.env.OFFICE_INTELLIGENCE_KNOWLEDGE_PATH || "/office/intelligence/knowledge",
    // Intelligence System Visibility, Slice 6 — Memory & Context and
    // Learning (aggregate/structural, read-only). Same safety boundary.
    officeIntelligenceMemoryContextPath:
      process.env.OFFICE_INTELLIGENCE_MEMORY_CONTEXT_PATH || "/office/intelligence/memory-context",
    officeIntelligenceLearningPath:
      process.env.OFFICE_INTELLIGENCE_LEARNING_PATH || "/office/intelligence/learning",
    // Intelligence System Visibility, Slice 7 — durable canonical traces.
    officeIntelligenceTracesPath:
      process.env.OFFICE_INTELLIGENCE_TRACES_PATH || "/office/intelligence/traces",
    // Oyi Runtime Contract, Domain 3 (Task) — additive projection of the
    // 4 genuine overlapping commercial workflow types into Backend's
    // ochiga_workflows. Default ON, but a single env flag disables the
    // bridge entirely without touching any call site — that IS the
    // rollback mechanism.
    officeWorkflowBridgeEnabled: booleanFromEnv(process.env.OFFICE_WORKFLOW_BRIDGE_ENABLED, true),
    officeWorkflowsPath: process.env.OFFICE_WORKFLOWS_PATH || "/office/workflows",
    // Tasks Domain UI — Office's own additive bridge into the Shared
    // Automation Runtime (Ochiga-backend src/routes/scenes.ts). Unlike
    // the fire-and-forget workflow bridge above, these calls are
    // synchronous, user-initiated CRUD from the Automations page and
    // must surface real errors to the admin, not silently degrade.
    officeAutomationsPath: process.env.OFFICE_AUTOMATIONS_PATH || "/office/automations",
    officeBackendBaseUrl:
      process.env.OFFICE_BACKEND_BASE_URL ||
      process.env.OYI_BACKEND_BASE_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "",
    // Office's own publicly-reachable base URL — distinct from
    // officeBackendBaseUrl above (the separate Oyi/lead-agent backend
    // service). Used to resolve Office-hosted storage URLs (e.g.
    // /api/lead-agents/admin/storage/<file>) into fetchable absolute
    // URLs when uploading an asset onward to Sanity.
    officePublicBaseUrl: process.env.OFFICE_PUBLIC_BASE_URL || "",
    officeBackendApiKey:
      process.env.OFFICE_BACKEND_API_KEY ||
      process.env.OFFICE_SYNC_API_KEY ||
      process.env.OFFICE_EXPORT_API_KEY ||
      "",
    officeBackendBearerToken:
      process.env.OFFICE_BACKEND_BEARER_TOKEN ||
      process.env.OYI_BACKEND_BEARER_TOKEN ||
      "",
    officeBackendEventsEnabled: booleanFromEnv(
      process.env.OFFICE_BACKEND_EVENTS_ENABLED,
      false
    ),
    officeBackendEventPath:
      process.env.OFFICE_BACKEND_EVENT_PATH || "/office/events/material",
    officeBackendConversationPath:
      process.env.OFFICE_BACKEND_CONVERSATION_PATH || "/office/conversation/corporate",
    officeBackendInternalConversationPath:
      process.env.OFFICE_BACKEND_INTERNAL_CONVERSATION_PATH || "/office/conversation/internal",
    officeBackendEventTimeoutMs: numberFromEnv(
      process.env.OFFICE_BACKEND_EVENT_TIMEOUT_MS,
      10_000
    ),
    officeBackendEventMaxAttempts: numberFromEnv(
      process.env.OFFICE_BACKEND_EVENT_MAX_ATTEMPTS,
      2
    ),
    officeDigitalTwinBaseUrl: process.env.OFFICE_DIGITAL_TWIN_BASE_URL || "",
    officeDigitalTwinApiKey: process.env.OFFICE_DIGITAL_TWIN_API_KEY || "",
    officeDigitalTwinStatePath: process.env.OFFICE_DIGITAL_TWIN_STATE_PATH || "",
    officeEventWebhookSecret: process.env.OFFICE_EVENT_WEBHOOK_SECRET || "",
    appStoreConnectIssuerId: process.env.APP_STORE_CONNECT_ISSUER_ID || "",
    appStoreConnectKeyId: process.env.APP_STORE_CONNECT_KEY_ID || "",
    appStoreConnectPrivateKey: process.env.APP_STORE_CONNECT_PRIVATE_KEY || "",
    appStoreAppId: process.env.APP_STORE_APP_ID || "",
    oyiHomeAppStoreUrl: process.env.OYI_HOME_APP_STORE_URL || "",
    oyiHomeBundleId: process.env.OYI_HOME_BUNDLE_ID || process.env.APNS_BUNDLE_ID || "",
    officeEmailProvider: process.env.OFFICE_EMAIL_PROVIDER || "",
    officeEmailFrom: process.env.OFFICE_EMAIL_FROM || "Ochiga Office <office@getoyi.com>",
    resendApiKey: process.env.RESEND_API_KEY || "",
    officeEmailCrmEnabled: process.env.OFFICE_EMAIL_CRM_ENABLED === "true",
    officeEmailInboundAddresses: String(process.env.OFFICE_EMAIL_INBOUND_ADDRESSES || "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean),
    resendWebhookSigningSecret: process.env.RESEND_WEBHOOK_SIGNING_SECRET || "",
    mapProvider: process.env.OFFICE_MAP_PROVIDER || "static",
    mapboxPublicToken: process.env.MAPBOX_PUBLIC_TOKEN || process.env.NEXT_PUBLIC_MAPBOX_TOKEN || "",
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "",
    officeDocumentBrandName: process.env.OFFICE_DOCUMENT_BRAND_NAME || "OCHIGA OFFICE",
    // Defaults to whatever the DB driver already is: Render's local disk
    // does not survive a redeploy, so if we're already committed to
    // Supabase for the database, media persistence should follow the
    // same commitment rather than silently staying on ephemeral local
    // disk until someone remembers to set a second env var. Explicit
    // OFFICE_STORAGE_DRIVER always wins when set.
    officeStorageDriver:
      process.env.OFFICE_STORAGE_DRIVER ||
      (process.env.LEAD_AGENTS_STORE_DRIVER === "supabase" ? "supabase" : "local"),
    officeStorageBucket: process.env.OFFICE_STORAGE_BUCKET || "office-media",
    officeStorageDir:
      process.env.OFFICE_STORAGE_DIR || path.join(cwd, "data", "office-storage"),
  };
}

module.exports = {
  createConfig,
  metaSocialRecipientBindingsFromEnv,
  metaSocialRecipientPolicyFromEnv,
};
