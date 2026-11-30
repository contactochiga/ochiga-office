const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { normalizeEmail, normalizeLeadInput, normalizeLeadPatch, normalizeText } = require("./normalize-lead");
const { buildDeploymentFromLead, normalizePartner } = require("./commercial-ops");
const { buildOfficeSnapshot, createOfficeSeedData } = require("./office-data");
const { isOptOut } = require("./meta-social-inbound");

const MANUAL_SEND_PATCH_FIELDS = ["status", "provider_message_id", "provider_response_code", "failure_reason", "conversation_id", "conversation_recorded_at", "resolved_by", "resolved_at", "resolution_note"];

class FileLeadAgentsStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.state = {
      leads: [],
      conversations: [],
      demos: [],
      proposals: [],
      notifications: [],
      traces: [],
      lead_memories: [],
      admin_users: [],
      admin_invites: [],
      password_reset_tokens: [],
      audit_events: [],
      timeline_events: [],
      crm_contacts: [],
      crm_organizations: [],
      crm_opportunities: [],
      crm_activities: [],
      crm_tasks: [],
      office_projects: [],
      office_portfolio_entries: [],
      office_support_cases: [],
      office_private_relationships: [],
      office_partnership_relationships: [],
      office_meetings: [],
      lead_channel_states: [],
      meta_social_ownership_requests: [],
      inbound_events: [],
      office_packages: [],
      office_estates: [],
      office_buildings: [],
      office_homes: [],
      office_devices: [],
      office_wallets: [],
      office_analytics: [],
      office_documents: [],
      office_document_folders: [],
      office_letterhead_config: null,
      runtime_settings: {},
      whatsapp_inbound_claims: {},
      whatsapp_manual_sends: [],
      office_email_send_attempts: [],
      office_email_ownership_requests: [],
      office_email_inbound_claims: {},
      meta_social_pending_receipts: {},
      communication_delivery_outbox: [],
      office_support_mappings: [],
      office_handoffs: [],
      office_staff_profiles: [],
      office_staff_capabilities: [],
      office_files: [],
      partners: [],
      deployment_projects: [],
      facility_workspaces: [],
      onboarding_emails: [],
      staff_conversations: [],
      staff_conversation_participants: [],
      staff_messages: [],
      staff_message_reads: [],
      staff_message_attachments: [],
      staff_message_reactions: [],
      office_content_items: [],
        office_social_publish_attempts: [],
        office_social_publish_events: [],
        office_social_comment_replies: [],
        office_social_post_analytics: [],
      office_social_posts: [],
      office_social_comments: [],
      office_social_comment_events: [],
      office_social_comment_actions: [],
      office_reports: [],
      office_development_projects: [],
      // Oyi Runtime Contract, Domain 3 (Task) — durable link between an
      // Office-owned record (lead/proposal/demo/deployment) and the
      // ochiga_workflows row it was projected into on Backend. Office
      // remains the source of truth for the record itself; this is
      // purely a reference so the bridge is idempotent (don't create a
      // second workflow for the same record) and reversible (stop
      // writing here and the bridge is fully disabled, nothing else
      // changes). See src/lead-agents/workflow-bridge.js.
      ochiga_workflow_links: [],
    };
    this.pendingWrite = Promise.resolve();
    this.socialOwnershipLock = Promise.resolve();
    this.emailOwnershipLock = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      this.state = {
        leads: Array.isArray(parsed.leads) ? parsed.leads : [],
        conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        demos: Array.isArray(parsed.demos) ? parsed.demos : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        traces: Array.isArray(parsed.traces) ? parsed.traces : [],
        lead_memories: Array.isArray(parsed.lead_memories) ? parsed.lead_memories : [],
        admin_users: Array.isArray(parsed.admin_users) ? parsed.admin_users : [],
        admin_invites: Array.isArray(parsed.admin_invites) ? parsed.admin_invites : [],
        password_reset_tokens: Array.isArray(parsed.password_reset_tokens)
          ? parsed.password_reset_tokens
          : [],
        audit_events: Array.isArray(parsed.audit_events) ? parsed.audit_events : [],
        timeline_events: Array.isArray(parsed.timeline_events) ? parsed.timeline_events : [],
        crm_contacts: Array.isArray(parsed.crm_contacts) ? parsed.crm_contacts : [],
        crm_organizations: Array.isArray(parsed.crm_organizations) ? parsed.crm_organizations : [],
        crm_opportunities: Array.isArray(parsed.crm_opportunities) ? parsed.crm_opportunities : [],
        crm_activities: Array.isArray(parsed.crm_activities) ? parsed.crm_activities : [],
        crm_tasks: Array.isArray(parsed.crm_tasks) ? parsed.crm_tasks : [],
        office_projects: Array.isArray(parsed.office_projects) ? parsed.office_projects : [],
        office_portfolio_entries: Array.isArray(parsed.office_portfolio_entries) ? parsed.office_portfolio_entries : [],
        office_support_cases: Array.isArray(parsed.office_support_cases) ? parsed.office_support_cases : [],
        office_private_relationships: Array.isArray(parsed.office_private_relationships) ? parsed.office_private_relationships : [],
        office_partnership_relationships: Array.isArray(parsed.office_partnership_relationships) ? parsed.office_partnership_relationships : [],
        office_meetings: Array.isArray(parsed.office_meetings) ? parsed.office_meetings : [],
        lead_channel_states: Array.isArray(parsed.lead_channel_states)
          ? parsed.lead_channel_states
          : [],
        meta_social_ownership_requests: Array.isArray(parsed.meta_social_ownership_requests)
          ? parsed.meta_social_ownership_requests
          : [],
        inbound_events: Array.isArray(parsed.inbound_events) ? parsed.inbound_events : [],
        office_packages: Array.isArray(parsed.office_packages) ? parsed.office_packages : [],
        office_estates: Array.isArray(parsed.office_estates) ? parsed.office_estates : [],
        office_buildings: Array.isArray(parsed.office_buildings) ? parsed.office_buildings : [],
        office_homes: Array.isArray(parsed.office_homes) ? parsed.office_homes : [],
        office_devices: Array.isArray(parsed.office_devices) ? parsed.office_devices : [],
        office_wallets: Array.isArray(parsed.office_wallets) ? parsed.office_wallets : [],
        office_analytics: Array.isArray(parsed.office_analytics) ? parsed.office_analytics : [],
        office_documents: Array.isArray(parsed.office_documents) ? parsed.office_documents : [],
        office_document_folders: Array.isArray(parsed.office_document_folders) ? parsed.office_document_folders : [],
        office_letterhead_config: parsed.office_letterhead_config && typeof parsed.office_letterhead_config === "object" ? parsed.office_letterhead_config : null,
        runtime_settings: parsed.runtime_settings && typeof parsed.runtime_settings === "object" && !Array.isArray(parsed.runtime_settings) ? parsed.runtime_settings : {},
        whatsapp_manual_sends: Array.isArray(parsed.whatsapp_manual_sends) ? parsed.whatsapp_manual_sends : [],
        office_email_send_attempts: Array.isArray(parsed.office_email_send_attempts) ? parsed.office_email_send_attempts : [],
        office_email_ownership_requests: Array.isArray(parsed.office_email_ownership_requests) ? parsed.office_email_ownership_requests : [],
        office_email_inbound_claims: parsed.office_email_inbound_claims && typeof parsed.office_email_inbound_claims === "object" ? parsed.office_email_inbound_claims : {},
        meta_social_pending_receipts: parsed.meta_social_pending_receipts || {},
        communication_delivery_outbox: Array.isArray(parsed.communication_delivery_outbox) ? parsed.communication_delivery_outbox : [],
        whatsapp_inbound_claims: parsed.whatsapp_inbound_claims && typeof parsed.whatsapp_inbound_claims === "object" && !Array.isArray(parsed.whatsapp_inbound_claims) ? parsed.whatsapp_inbound_claims : {},
        // product catalogue (catalogue-store.js FileCatalogueStore) and its supplier registry (CORPORATE_COLLECTIONS.suppliers)
        ...(parsed.catalogue && typeof parsed.catalogue === "object" && !Array.isArray(parsed.catalogue) ? { catalogue: parsed.catalogue } : {}),
        office_suppliers: Array.isArray(parsed.office_suppliers) ? parsed.office_suppliers : [],
        office_support_mappings: Array.isArray(parsed.office_support_mappings)
          ? parsed.office_support_mappings
          : [],
        office_handoffs: Array.isArray(parsed.office_handoffs) ? parsed.office_handoffs : [],
        office_staff_profiles: Array.isArray(parsed.office_staff_profiles) ? parsed.office_staff_profiles : [],
        office_staff_capabilities: Array.isArray(parsed.office_staff_capabilities) ? parsed.office_staff_capabilities : [],
        office_files: Array.isArray(parsed.office_files) ? parsed.office_files : [],
        partners: Array.isArray(parsed.partners) ? parsed.partners : [],
        deployment_projects: Array.isArray(parsed.deployment_projects) ? parsed.deployment_projects : [],
        facility_workspaces: Array.isArray(parsed.facility_workspaces) ? parsed.facility_workspaces : [],
        onboarding_emails: Array.isArray(parsed.onboarding_emails) ? parsed.onboarding_emails : [],
        staff_conversations: Array.isArray(parsed.staff_conversations) ? parsed.staff_conversations : [],
        staff_conversation_participants: Array.isArray(parsed.staff_conversation_participants) ? parsed.staff_conversation_participants : [],
        staff_messages: Array.isArray(parsed.staff_messages) ? parsed.staff_messages : [],
        staff_message_reads: Array.isArray(parsed.staff_message_reads) ? parsed.staff_message_reads : [],
        staff_message_attachments: Array.isArray(parsed.staff_message_attachments) ? parsed.staff_message_attachments : [],
        staff_message_reactions: Array.isArray(parsed.staff_message_reactions) ? parsed.staff_message_reactions : [],
        office_content_items: Array.isArray(parsed.office_content_items) ? parsed.office_content_items : [],
        office_social_publish_attempts: Array.isArray(parsed.office_social_publish_attempts) ? parsed.office_social_publish_attempts : [],
        office_social_publish_events: Array.isArray(parsed.office_social_publish_events) ? parsed.office_social_publish_events : [],
        office_social_comment_replies: Array.isArray(parsed.office_social_comment_replies) ? parsed.office_social_comment_replies : [],
        office_social_post_analytics: Array.isArray(parsed.office_social_post_analytics) ? parsed.office_social_post_analytics : [],
        office_social_posts: Array.isArray(parsed.office_social_posts) ? parsed.office_social_posts : [],
        office_social_comments: Array.isArray(parsed.office_social_comments) ? parsed.office_social_comments : [],
        office_social_comment_events: Array.isArray(parsed.office_social_comment_events) ? parsed.office_social_comment_events : [],
        office_social_comment_actions: Array.isArray(parsed.office_social_comment_actions) ? parsed.office_social_comment_actions : [],
        office_reports: Array.isArray(parsed.office_reports) ? parsed.office_reports : [],
        office_development_projects: Array.isArray(parsed.office_development_projects) ? parsed.office_development_projects : [],
        ochiga_workflow_links: Array.isArray(parsed.ochiga_workflow_links) ? parsed.ochiga_workflow_links : [],
      };
      if (await this.ensureOfficeSeedData()) {
        await this.persist();
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        throw err;
      }
      await this.ensureOfficeSeedData();
      await this.persist();
    }
  }

  persist() {
    this.pendingWrite = this.pendingWrite.then(() =>
      fs.writeFile(this.filePath, JSON.stringify(this.state, null, 2))
    );
    return this.pendingWrite;
  }

  nowIso() {
    return new Date().toISOString();
  }

  withSocialOwnershipLock(work) {
    const result = this.socialOwnershipLock.then(work, work);
    this.socialOwnershipLock = result.then(() => undefined, () => undefined);
    return result;
  }

  async ensureOfficeSeedData() {
    const hasOfficeData =
      this.state.office_packages.length ||
      this.state.office_estates.length ||
      this.state.office_buildings.length ||
      this.state.office_homes.length ||
      this.state.office_devices.length ||
      this.state.office_wallets.length ||
      this.state.office_analytics.length ||
      this.state.office_documents.length ||
      this.state.office_support_mappings.length;
    if (hasOfficeData) {
      return false;
    }
    const seed = createOfficeSeedData(this.nowIso());
    this.state.office_packages = seed.packages;
    this.state.office_estates = seed.estates;
    this.state.office_buildings = seed.buildings;
    this.state.office_homes = seed.homes;
    this.state.office_devices = seed.devices;
    this.state.office_wallets = seed.wallets;
    this.state.office_analytics = seed.analytics;
    this.state.office_documents = seed.documents || [];
    this.state.office_support_mappings = seed.support_mappings;
    return true;
  }

  withDefaults(input) {
    return {
      name: input.name || "",
      company: input.company || "",
      role: input.role || "",
      email: input.email || "",
      phone: input.phone || "",
      whatsapp_phone: input.whatsapp_phone || "",
      whatsapp_phone_status: ["unknown", "unverified", "confirmed", "invalid_recipient", "unavailable"].includes(input.whatsapp_phone_status) ? input.whatsapp_phone_status : "unknown",
      email_opted_out: input.email_opted_out === true,
      primary_channel: input.primary_channel || "",
      channel_last_seen_at: input.channel_last_seen_at || "",
      source: input.source || "",
      source_channel: input.source_channel || input.primary_channel || input.source || "",
      business_unit: input.business_unit || null,
      inquiry_type: input.inquiry_type || null,
      location: input.location || "",
      city: input.city || "",
      country: input.country || "",
      unit_count:
        input.unit_count === undefined || input.unit_count === null || input.unit_count === ""
          ? null
          : Number(input.unit_count),
      project_type: input.project_type || "",
      property_type: input.property_type || input.project_type || "",
      property_size: input.property_size || "",
      number_of_units:
        input.number_of_units === undefined || input.number_of_units === null || input.number_of_units === ""
          ? null
          : Number(input.number_of_units),
      pain_points: input.pain_points || "",
      budget_range: input.budget_range || "",
      timeline: input.timeline || "",
      decision_maker_status: input.decision_maker_status || "",
      interest_package: input.interest_package || "",
      lead_score: Number.isFinite(Number(input.lead_score)) ? Number(input.lead_score) : Number(input.score || 0),
      qualification_status: input.qualification_status || "",
      stage: input.stage || input.commercial_stage || input.status || "new",
      status: input.status || "new",
      owner: input.owner || "marketing_agent",
      commercial_stage: input.commercial_stage || "",
      lost_reason: input.lost_reason || "",
      score: Number.isFinite(Number(input.score)) ? Number(input.score) : 0,
      summary: input.summary || "",
      next_action: input.next_action || "",
      next_action_at: input.next_action_at || null,
      last_contact_at: input.last_contact_at || null,
      notes: input.notes || "",
      // Oyi Communications Convergence, Slice 2.
      contactability_status: input.contactability_status || "unknown",
      contactability_channels: Array.isArray(input.contactability_channels) ? input.contactability_channels : [],
      consent_source: input.consent_source || "",
      consent_recorded_at: input.consent_recorded_at || null,
    };
  }

  async appendTimelineEvent(input) {
    const event = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id,
      event_type: input.event_type,
      actor: input.actor || "",
      title: input.title || "",
      body: input.body || "",
      metadata: input.metadata || {},
      created_at: this.nowIso(),
    };
    this.state.timeline_events.push(event);
    await this.persist();
    return event;
  }

  async createLead(input) {
    const normalized = this.withDefaults(normalizeLeadInput(input, input.source));
    const lead = {
      id: crypto.randomUUID(),
      ...normalized,
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };

    this.state.leads.push(lead);
    await this.appendTimelineEvent({
      lead_id: lead.id,
      event_type: "lead_created",
      actor: lead.owner,
      title: "Lead created",
      body: lead.summary || "New lead record created.",
      metadata: {
        source: lead.source,
        primary_channel: lead.primary_channel,
      },
    });
    await this.persist();
    return lead;
  }

  async updateLead(leadId, patch) {
    const index = this.state.leads.findIndex((lead) => lead.id === leadId);
    if (index === -1) {
      return null;
    }

    const current = this.state.leads[index];
    const normalizedPatch = normalizeLeadPatch(patch);
    const updated = {
      ...current,
      ...Object.fromEntries(
        Object.entries(normalizedPatch).filter(([, value]) => value !== undefined)
      ),
      updated_at: this.nowIso(),
    };

    this.state.leads[index] = updated;
    await this.appendTimelineEvent({
      lead_id: leadId,
      event_type: "lead_updated",
      actor: normalizedPatch.owner || current.owner || "",
      title: "Lead updated",
      body: normalizeText(normalizedPatch.summary) || normalizeText(normalizedPatch.next_action) || "Lead fields updated.",
      metadata: normalizedPatch,
    });
    await this.persist();
    return this.visibleLead(updated);
  }

  async getLead(leadId) {
    const lead = this.state.leads.find((row) => row.id === leadId);
    return lead ? this.visibleLead(lead) : null;
  }

  visibleLead(lead) {
    const { meta_social_asset_id, meta_social_sender_id, meta_social_last_inbound_at, meta_social_opted_out, ...visible } = lead;
    return visible;
  }

  async getMetaSocialReplyLead(id) {
    return this.state.leads.find((row) => row.id === id) || null;
  }

  async findMetaSocialAiLead(senderKey) {
    return this.state.leads.find((row) => row.idempotency_key === senderKey) || null;
  }

  async getSocialAiThread(leadId, channel) {
    return this.state.timeline_events.findLast((row) => row.lead_id === leadId &&
      row.event_type === "oyi_core_social_turn" && row.metadata?.channel === channel)?.metadata?.oyi_thread_id || "";
  }

  async getMetaSocialAiContext(leadId, channel, limit = 201) {
    return this.state.conversations
      .filter((row) => row.lead_id === leadId && row.channel === channel && ["user", "assistant"].includes(row.message_role))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
      .slice(-limit);
  }

  async getWhatsAppAiContext(leadId, limit = 201) {
    const cap = Math.min(Math.max(Number(limit) || 201, 1), 201);
    const chronological = (rows, timeField) => rows
      .sort((a, b) => String(a[timeField] || a.created_at || "").localeCompare(String(b[timeField] || b.created_at || "")) || String(a.id || "").localeCompare(String(b.id || "")))
      .slice(-cap)
      .map((row) => ({ ...row, metadata: row.metadata ? { ...row.metadata } : row.metadata }));
    return {
      inboundEvents: chronological(this.state.inbound_events.filter((row) => row.channel === "whatsapp" && row.event_type === "message" && row.lead_id === leadId), "created_at"),
      activities: chronological(this.state.crm_activities.filter((row) => row.lead_id === leadId && row.activity_type === "whatsapp_message"), "occurred_at"),
      manualSends: chronological(this.state.whatsapp_manual_sends.filter((row) => row.lead_id === leadId && row.channel === "whatsapp"), "created_at"),
      aiTurns: chronological(this.state.timeline_events.filter((row) => row.lead_id === leadId && ["oyi_core_whatsapp_turn", "oyi_core_whatsapp_unavailable"].includes(row.event_type)), "created_at"),
    };
  }

  async findLeadByPhone(phone) {
    const normalized = normalizeText(phone);
    if (!normalized) return null;
    const lead = this.state.leads.find((row) => row.phone === normalized || row.whatsapp_phone === normalized);
    return lead ? this.visibleLead(lead) : null;
  }

  async findLeadByEmail(email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return null;
    const lead = this.state.leads.find((row) => normalizeEmail(row.email) === normalized);
    return lead ? this.visibleLead(lead) : null;
  }

  async listLeads() {
    return this.state.leads.map((lead) => this.visibleLead(lead)).sort((a, b) =>
      String(b.updated_at).localeCompare(String(a.updated_at))
    );
  }

  // Content → Posts & Comments (single-process fixture driver; the deployed driver uses office_record_social_comment_event).
  async recordSocialCommentEvent({ channel, asset, post, comment, parent, verb, eventKey, occurredAt, author, authorLabel, authorIsPage, body }) {
    if (this.state.office_social_comment_events.some((row) => row.event_key === eventKey)) { await this.pendingWrite; return "duplicate"; }
    let postRow = this.state.office_social_posts.find((row) => row.channel === channel && row.asset_id === asset && row.provider_post_id === post);
    if (!postRow) {
      postRow = { id: crypto.randomUUID(), channel, asset_id: asset, provider_post_id: post, content_item_id: null, origin: "external", media_kind: null, first_seen_at: this.nowIso(), last_comment_at: null };
      this.state.office_social_posts.push(postRow);
    }
    let row = this.state.office_social_comments.find((c) => c.channel === channel && c.asset_id === asset && c.provider_comment_id === comment);
    let applied = true;
    if (!row) {
      row = { id: crypto.randomUUID(), post_id: postRow.id, channel, asset_id: asset, provider_comment_id: comment, provider_parent_id: parent || null,
        author_provider_id: author || null, author_label: authorLabel || null, author_is_page: Boolean(authorIsPage),
        body: verb === "remove" ? null : body ?? null, visibility: verb === "hide" ? "hidden" : "visible",
        deleted_at: verb === "remove" ? occurredAt : null, edited_at: verb === "edited" ? occurredAt : null,
        provider_created_at: verb === "add" ? occurredAt : null, first_seen_at: this.nowIso(), last_event_at: occurredAt };
      this.state.office_social_comments.push(row);
    } else if (row.post_id !== postRow.id) {
      throw new Error("social comment post conflict");
    } else if (row.deleted_at || Date.parse(occurredAt) < Date.parse(row.last_event_at)) {
      applied = false;
    } else {
      if (verb === "remove") { row.body = null; row.deleted_at = occurredAt; }
      else if ((verb === "add" || verb === "edited") && body != null) row.body = body;
      if (verb === "hide") row.visibility = "hidden";
      if (verb === "unhide") row.visibility = "visible";
      if (verb === "edited") row.edited_at = occurredAt;
      if (verb === "add" && !row.provider_created_at) row.provider_created_at = occurredAt;
      row.provider_parent_id = row.provider_parent_id || parent || null;
      row.author_provider_id = row.author_provider_id || author || null;
      row.author_label = row.author_label || authorLabel || null;
      row.last_event_at = occurredAt;
    }
    this.state.office_social_comment_events.push({ id: crypto.randomUUID(), comment_id: row.id, event_key: eventKey, verb, provider_time: occurredAt, received_at: this.nowIso(), applied });
    if (!postRow.last_comment_at || Date.parse(occurredAt) > Date.parse(postRow.last_comment_at)) postRow.last_comment_at = occurredAt;
    await this.persist();
    return applied ? "accepted" : "stale";
  }

  async upsertSocialPostSnapshot({ channel, asset, providerPostId, status, error, caption, permalink, mediaType, previewUrl, publishedAt, providerUpdatedAt }) {
    if (channel === "facebook" && !String(providerPostId).startsWith(`${asset}_`)) throw new Error("invalid social post snapshot");
    let row = this.state.office_social_posts.find((p) => p.channel === channel && p.asset_id === asset && p.provider_post_id === providerPostId);
    const created = !row;
    if (!row) {
      row = { id: crypto.randomUUID(), channel, asset_id: asset, provider_post_id: providerPostId, content_item_id: null, origin: "external", media_kind: null,
        first_seen_at: this.nowIso(), last_comment_at: null, sync_status: "not_synced" };
      this.state.office_social_posts.push(row);
    }
    const now = this.nowIso();
    if (status === "synced") {
      const newer = !providerUpdatedAt || !row.provider_updated_at || Date.parse(providerUpdatedAt) >= Date.parse(row.provider_updated_at);
      if (newer) { row.caption = caption ?? null; row.media_preview_url = previewUrl ?? null; }
      row.permalink_url = permalink || row.permalink_url || null;
      row.media_type = mediaType || row.media_type || null;
      row.published_at = row.published_at || publishedAt || null;
      if (providerUpdatedAt && (!row.provider_updated_at || Date.parse(providerUpdatedAt) > Date.parse(row.provider_updated_at))) row.provider_updated_at = providerUpdatedAt;
      Object.assign(row, { sync_status: "synced", sync_error: null, synced_at: now, unavailable_since: null });
    } else {
      Object.assign(row, { sync_status: status, sync_error: error || null, synced_at: now,
        unavailable_since: status === "unavailable" ? row.unavailable_since || now : row.unavailable_since || null });
    }
    await this.persist();
    return created ? "created" : "updated";
  }

  // C3 moderation ledger (single-process fixture driver; the deployed driver uses the office_*_comment_moderation functions).
  async claimCommentModeration({ commentId, action, actorId, actorEmail, requestId, reason }) {
    if (!["hide", "unhide"].includes(action) || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId || "") || String(reason || "").trim().length < 3 || String(reason).trim().length > 500) throw new Error("invalid moderation request");
    const comment = this.state.office_social_comments.find((c) => c.id === commentId);
    if (!comment || comment.deleted_at || comment.author_is_page) return { outcome: "not_actionable" };
    const actions = this.state.office_social_comment_actions;
    const existing = actions.find((a) => a.comment_id === commentId && a.actor_user_id === actorId && a.client_request_id === requestId);
    if (existing) return { outcome: existing.action === action ? "duplicate" : "request_reused", id: existing.id, status: existing.status, action: existing.action, failure_reason: existing.failure_reason };
    if (actions.some((a) => a.comment_id === commentId && ["pending", "dispatched", "unknown"].includes(a.status))) return { outcome: "blocked" };
    const now = this.nowIso();
    const row = { id: crypto.randomUUID(), comment_id: commentId, action, actor_user_id: actorId, actor_email: actorEmail, client_request_id: requestId, reason: String(reason).trim(),
      status: "pending", dispatch_at: null, provider_response_code: null, failure_reason: null, resolved_by: null, observed_visibility: null, created_at: now, updated_at: now, settled_at: null };
    actions.push(row);
    await this.persist();
    return { outcome: "claimed", id: row.id, status: row.status, action };
  }

  async markCommentModerationDispatched(id) {
    const row = this.state.office_social_comment_actions.find((a) => a.id === id && a.status === "pending");
    if (!row) return false;
    Object.assign(row, { status: "dispatched", dispatch_at: this.nowIso(), updated_at: this.nowIso() });
    await this.persist();
    return true;
  }

  async settleCommentModeration({ actionId, status, observed, code, failure, resolvedBy }) {
    const row = this.state.office_social_comment_actions.find((a) => a.id === actionId);
    if (!row) throw new Error("moderation action not found");
    if (!["pending", "dispatched", "unknown"].includes(row.status)) return { outcome: "already_settled", status: row.status };
    const desired = row.action === "hide" ? "hidden" : "visible";
    if (status === "confirmed" && observed !== desired) throw new Error("confirmation requires the requested state to be observed");
    const now = this.nowIso();
    Object.assign(row, { status, provider_response_code: code ?? row.provider_response_code, failure_reason: status === "confirmed" ? null : failure || null,
      resolved_by: resolvedBy || null, observed_visibility: observed || null, updated_at: now, settled_at: status === "unknown" ? null : now });
    if (status === "confirmed") {
      const comment = this.state.office_social_comments.find((c) => c.id === row.comment_id);
      if (comment && !comment.deleted_at) { comment.visibility = observed; if (Date.parse(now) > Date.parse(comment.last_event_at)) comment.last_event_at = now; }
    }
    await this.persist();
    return { outcome: "settled", status };
  }

  async getCommentModerationAction(id) {
    return this.state.office_social_comment_actions.find((a) => a.id === id) || null;
  }

  async listCommentModerationActions(commentIds) {
    const ids = new Set(commentIds);
    return this.state.office_social_comment_actions.filter((a) => ids.has(a.comment_id)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async listSocialPosts({ limit = 50 } = {}) {
    return [...this.state.office_social_posts].sort((a, b) => String(b.last_comment_at || "").localeCompare(String(a.last_comment_at || ""))).slice(0, limit)
      .map((post) => ({ ...post, comments: this.state.office_social_comments.filter((c) => c.post_id === post.id).map(({ visibility, deleted_at }) => ({ visibility, deleted_at })) }));
  }

  async getSocialPost(id) {
    const post = this.state.office_social_posts.find((row) => row.id === id);
    if (!post) return null;
    return { post, comments: this.state.office_social_comments.filter((c) => c.post_id === id) };
  }

  async recordMetaSocialMessage({ channel, senderKey, eventKey, text, occurredAt, asset, sender, optedOut }) {
    let lead = this.state.leads.find((row) => row.idempotency_key === senderKey);
    const existing = this.state.conversations.find((row) => row.correlation_id === eventKey);
    if (existing) {
      if (existing.lead_id !== lead?.id || existing.channel !== channel) throw new Error("social message identity conflict");
      await this.pendingWrite;
      return "duplicate";
    }
    const now = this.nowIso();
    if (!lead) {
      const name = channel === "facebook" ? "Messenger contact" : "Instagram contact";
      lead = { id: crypto.randomUUID(), ...this.withDefaults({ name, source: channel, primary_channel: channel, status: "new" }), idempotency_key: senderKey, created_at: now };
      this.state.leads.push(lead);
    }
    const newest = (current) => Date.parse(current) >= Date.parse(occurredAt) ? current : occurredAt;
    lead.last_contact_at = newest(lead.last_contact_at);
    lead.channel_last_seen_at = newest(lead.channel_last_seen_at);
    if (asset && sender) {
      lead.meta_social_asset_id = asset;
      lead.meta_social_sender_id = sender;
      lead.meta_social_last_inbound_at = newest(lead.meta_social_last_inbound_at);
      lead.meta_social_opted_out = Boolean(lead.meta_social_opted_out || optedOut ||
        (lead.meta_social_opted_out == null && this.state.conversations.some((row) =>
          row.lead_id === lead.id && row.channel === channel && row.message_role === "user" && isOptOut(String(row.content || "").trim()))));
    }
    lead.updated_at = now;
    this.state.conversations.push({
      id: crypto.randomUUID(), lead_id: lead.id, agent_name: "meta_social", message_role: "user",
      channel, content: text, correlation_id: eventKey, created_at: occurredAt,
    });
    const state = this.state.lead_channel_states.find((row) => row.lead_id === lead.id && row.channel === channel);
    if (state) state.last_inbound_at = newest(state.last_inbound_at);
    else this.state.lead_channel_states.push({
      id: crypto.randomUUID(), lead_id: lead.id, channel, ai_paused: true, human_status: "auto",
      resume_mode: "manual_only", last_inbound_at: occurredAt, created_at: now, updated_at: now,
    });
    await this.persist();
    return "accepted";
  }

  async appendConversation(input) {
    if (input.channel === "email" && input.external_message_id) {
      const existingEmail = this.state.conversations.find((item) => item.channel === "email" && item.external_message_id === input.external_message_id);
      if (existingEmail) return existingEmail;
    }
    // correlation_id (the manual-send id) is unique: a repeated persistence attempt returns the existing row instead of creating a second one.
    if (input.correlation_id) {
      const existing = this.state.conversations.find((c) => c.correlation_id === input.correlation_id);
      if (existing) return existing;
    }
    const item = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id,
      agent_name: input.agent_name,
      message_role: input.message_role,
      channel: input.channel || "website",
      external_message_id: input.external_message_id || "",
      parent_external_message_id: input.parent_external_message_id || "",
      content: input.content,
      correlation_id: input.correlation_id || null,
      created_at: input.channel === "email" && input.created_at && Number.isFinite(Date.parse(input.created_at))
        ? new Date(input.created_at).toISOString() : this.nowIso(),
    };

    this.state.conversations.push(item);
    await this.appendTimelineEvent({
      lead_id: input.lead_id,
      event_type: input.message_role === "tool" ? "tool_event" : "conversation",
      actor: input.agent_name,
      title: input.message_role === "tool" ? "Tool activity" : `${input.message_role} message`,
      body: input.content,
      metadata: {
        message_role: input.message_role,
        channel: input.channel || "website",
        external_message_id: input.external_message_id || "",
      },
    });
    await this.persist();
    return item;
  }

  async listConversationsForLead(leadId, limit = 50) {
    return this.state.conversations
      .filter((item) => item.lead_id === leadId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .slice(-limit);
  }

  async findEmailConversationByMessageId(messageId) {
    const rows = this.state.conversations.filter((row) => row.channel === "email" && row.external_message_id === messageId);
    return rows.length === 1 ? rows[0] : rows.length > 1 ? { ambiguous: true } : null;
  }

  async createDemo(input) {
    const demo = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id,
      scheduled_for: input.scheduled_for || null,
      status: input.status || "pending",
      notes: input.notes || "",
      created_at: this.nowIso(),
    };

    this.state.demos.push(demo);
    await this.appendTimelineEvent({
      lead_id: input.lead_id,
      event_type: "building_review_scheduled",
      actor: "system",
      title: "Building review scheduled",
      body: demo.notes || "Building review record created.",
      metadata: demo,
    });
    await this.persist();
    return demo;
  }

  // Oyi Runtime Contract, Domain 3 (Task) — see the ochiga_workflow_links
  // comment in the constructor above.
  async getWorkflowLink(recordType, recordId) {
    return (
      this.state.ochiga_workflow_links.find(
        (link) => link.record_type === recordType && link.record_id === recordId
      ) || null
    );
  }

  async saveWorkflowLink(recordType, recordId, workflowId) {
    const existing = await this.getWorkflowLink(recordType, recordId);
    if (existing) return existing;
    const link = {
      id: crypto.randomUUID(),
      record_type: recordType,
      record_id: recordId,
      workflow_id: workflowId,
      created_at: this.nowIso(),
    };
    this.state.ochiga_workflow_links.push(link);
    await this.persist();
    return link;
  }

  async listDemosForLead(leadId) {
    return this.state.demos
      .filter((item) => item.lead_id === leadId)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async listDemos() {
    return this.state.demos
      .map((demo) => ({
        ...demo,
        lead: this.state.leads.find((lead) => lead.id === demo.lead_id) || null,
      }))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async createProposal(input) {
    const proposal = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id,
      // Wave 8 Slice 4 prerequisite -- see the matching comment in
      // store-supabase.js's own createProposal(): explicit only, never
      // inferred from lead_id.
      opportunity_id: input.opportunity_id || null,
      title: input.title || "Proposal",
      tier_name: input.tier_name || "",
      unit_count:
        input.unit_count === undefined || input.unit_count === null ? null : Number(input.unit_count),
      monthly_price:
        input.monthly_price === undefined || input.monthly_price === null
          ? null
          : Number(input.monthly_price),
      currency: input.currency || "NGN",
      status: input.status || "draft",
      body: input.body || "",
      metadata: input.metadata || {},
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.proposals.push(proposal);
    await this.appendTimelineEvent({
      lead_id: input.lead_id,
      event_type: "proposal_created",
      actor: input.actor || "system",
      title: "Proposal created",
      body: proposal.title,
      metadata: proposal,
    });
    await this.persist();
    return proposal;
  }

  async listProposalsForLead(leadId) {
    return this.state.proposals
      .filter((item) => item.lead_id === leadId)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async listProposals() {
    return this.state.proposals
      .map((proposal) => ({
        ...proposal,
        lead: this.state.leads.find((lead) => lead.id === proposal.lead_id) || null,
      }))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async getProposal(proposalId) {
    return this.state.proposals.find((item) => item.id === proposalId) || null;
  }

  async updateProposal(proposalId, patch) {
    const index = this.state.proposals.findIndex((item) => item.id === proposalId);
    if (index === -1) return null;
    this.state.proposals[index] = {
      ...this.state.proposals[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.proposals[index];
  }

  async qualifyLead(leadId, qualification) {
    const updated = await this.updateLead(leadId, {
      ...qualification.patch,
      summary: qualification.summary,
      next_action: qualification.recommended_next_action,
      owner: qualification.qualification_status === "qualified" ? "sales_agent" : undefined,
    });
    if (!updated) return null;
    await this.appendTimelineEvent({
      lead_id: leadId,
      event_type: "lead_qualified",
      actor: "oma",
      title: "Lead qualified",
      body: qualification.summary,
      metadata: qualification,
    });
    return updated;
  }

  async listPartners() {
    return [...(this.state.partners || [])].sort((a, b) =>
      String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at))
    );
  }

  async createPartner(input) {
    const partner = {
      id: crypto.randomUUID(),
      ...normalizePartner(input),
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.partners.push(partner);
    await this.persist();
    return partner;
  }

  async listDeploymentProjects() {
    return [...(this.state.deployment_projects || [])].sort((a, b) =>
      String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at))
    );
  }

  async createDeploymentProject(input) {
    const lead = input.lead_id ? await this.getLead(input.lead_id) : null;
    const project = {
      id: crypto.randomUUID(),
      ...buildDeploymentFromLead(lead || {}, input),
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.deployment_projects.push(project);
    if (project.lead_id) {
      await this.appendTimelineEvent({
        lead_id: project.lead_id,
        event_type: "deployment_project_created",
        actor: input.actor || "office",
        title: "Deployment project created",
        body: project.property_name || project.customer_name || "Deployment project created.",
        metadata: project,
      });
    }
    await this.persist();
    return project;
  }

  async createFacilityWorkspace(input) {
    const lead = input.lead_id ? await this.getLead(input.lead_id) : null;
    const workspace = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id || null,
      portfolio_id: input.portfolio_id || null,
      customer_organization: input.customer_organization || lead?.company || lead?.name || "",
      estate_name: input.estate_name || input.property_name || lead?.company || "",
      facility_admin_email: input.facility_admin_email || lead?.email || "",
      facility_admin_full_name: input.facility_admin_full_name || "",
      facility_admin_phone: input.facility_admin_phone || "",
      status: "pending_manual_provisioning",
      activation_link: input.activation_link || "",
      checklist: {
        customer_organization: "ready_to_create",
        estate_or_building_record: "ready_to_create",
        facility_admin_invite: input.facility_admin_email || lead?.email ? "ready_to_send" : "needs_email",
        deployment_project: "ready_to_link",
        onboarding_email: "ready_to_send",
      },
      notes: input.notes || "Manual approval required before provisioning live Facility workspace.",
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.facility_workspaces.push(workspace);
    if (workspace.lead_id) {
      await this.updateLead(workspace.lead_id, {
        stage: "commercial_approved",
        commercial_stage: "commercial_approved",
        next_action: "Create or approve Facility workspace",
      });
      await this.appendTimelineEvent({
        lead_id: workspace.lead_id,
        event_type: "facility_workspace_prepared",
        actor: input.actor || "office",
        title: "Facility workspace prepared",
        body: "Manual provisioning checklist created.",
        metadata: workspace,
      });
    }
    await this.persist();
    return workspace;
  }

  async listFacilityWorkspaces() {
    return [...(this.state.facility_workspaces || [])].sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at))
    );
  }

  // Office->Facility provisioning lifecycle -- Portfolio detail needs the
  // linked workspace's status/checklist/activation state alongside the
  // live Backend projection (requirement #14's resend/revoke/status UI).
  async listFacilityWorkspacesByPortfolioIds(portfolioIds) {
    const ids = new Set((portfolioIds || []).map((id) => String(id)));
    return (this.state.facility_workspaces || []).filter((w) => w.portfolio_id && ids.has(String(w.portfolio_id)));
  }

  async updateFacilityWorkspace(workspaceId, patch) {
    const workspace = this.state.facility_workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return null;
    Object.assign(workspace, patch, { updated_at: this.nowIso() });
    await this.persist();
    return workspace;
  }

  // Governed Portfolio delete -- removes Office's own bookkeeping row for
  // an abandoned/failed provisioning attempt. Never called until Backend
  // has already confirmed (or the attempt never reached Backend at all)
  // that no real Facility operational state exists.
  async deleteFacilityWorkspace(workspaceId) {
    const index = this.state.facility_workspaces.findIndex((item) => item.id === workspaceId);
    if (index < 0) return false;
    this.state.facility_workspaces.splice(index, 1);
    await this.persist();
    return true;
  }

  // ---- Manual WhatsApp sends: durable intent / outcome ledger (see db/20261017_whatsapp_manual_sends.sql) ----
  async claimManualSend(input) {
    // Synchronous check-and-insert (single process); the Supabase store gets the same guarantee from the table's unique key.
    const existing = this.state.whatsapp_manual_sends.find((r) => r.lead_id === input.lead_id && r.actor_email === input.actor_email && r.client_request_id === input.client_request_id);
    if (existing) return { claimed: false, record: { ...existing } };
    if (["facebook", "instagram"].includes(input.channel) && this.state.whatsapp_manual_sends.some((row) =>
      row.lead_id === input.lead_id && row.channel === input.channel && ["pending", "outcome_unknown"].includes(row.status))) {
      return { blocked: true };
    }
    const now = this.nowIso();
    const record = {
      id: crypto.randomUUID(), lead_id: input.lead_id, actor_email: input.actor_email, client_request_id: input.client_request_id, channel: input.channel || "whatsapp",
      recipient: input.recipient, body: input.body, body_hash: input.body_hash, status: "pending", provider_message_id: null, provider_response_code: null, failure_reason: null,
      conversation_id: null, conversation_recorded_at: null, resolved_by: null, resolved_at: null, resolution_note: null, created_at: now, updated_at: now,
    };
    this.state.whatsapp_manual_sends.push(record);
    await this.persist();
    return { claimed: true, record: { ...record } };
  }

  async getManualSend(id) {
    const record = this.state.whatsapp_manual_sends.find((r) => r.id === id);
    return record ? { ...record } : null;
  }

  async transitionMetaSocialOwnership({ leadId, channel, action, actorId, actorEmail, requestId }) {
    return this.withSocialOwnershipLock(async () => {
    if (!["facebook", "instagram"].includes(channel) || !["takeover", "release", "resume_ai", "pause_ai"].includes(action) || !actorId || !actorEmail || !requestId) {
      return { outcome: "invalid_request" };
    }
    const prior = this.state.meta_social_ownership_requests.find((r) => r.lead_id === leadId && r.channel === channel && r.request_id === requestId);
    if (prior) {
      if (prior.actor_id !== actorId || prior.action !== action || prior.actor_email.toLowerCase() !== actorEmail.toLowerCase()) {
        return { outcome: "request_identity_conflict" };
      }
      return { ...structuredClone(prior.result), replayed: true };
    }
    const lead = this.state.leads.find((row) => row.id === leadId);
    const hasConversation = this.state.conversations.some((row) => row.lead_id === leadId && row.channel === channel && row.message_role === "user");
    if (!lead?.meta_social_asset_id || !lead?.meta_social_sender_id || !hasConversation) return { outcome: "social_conversation_not_found" };
    const unresolvedDispatch = this.state.whatsapp_manual_sends.some((row) => row.lead_id === leadId && row.channel === channel && row.social_dispatch_at && ["pending", "outcome_unknown"].includes(row.status));
    let state = await this.getLeadChannelState(leadId, channel);
    if (!state) state = await this.upsertLeadChannelState(leadId, channel, { human_status: "auto", resume_mode: "manual_only" });
    let outcome;
    if (unresolvedDispatch && action !== "pause_ai") outcome = "send_outcome_unresolved";
    else if (["resume_ai", "pause_ai"].includes(action)) {
      if (["human_active", "human_review"].includes(state.human_status) && String(state.human_owner || "").toLowerCase() !== actorEmail.toLowerCase()) outcome = "not_owner";
      else if (action === "pause_ai" && state.human_status !== "auto") outcome = "not_in_ai_mode";
      else {
        state = await this.upsertLeadChannelState(leadId, channel, {
          human_status: "auto", human_owner: null, ai_paused: action === "pause_ai",
          takeover_started_at: null, takeover_reason: `social_staff_${action}`,
          resume_mode: action === "resume_ai" ? "social_ai" : "manual_only",
          social_ownership_revision: Number(state.social_ownership_revision || 0) + 1,
        });
        outcome = action === "resume_ai" ? "ai_resumed" : "ai_paused";
      }
    }
    else if (action === "takeover" && ["human_active", "human_review"].includes(state.human_status)) {
      outcome = String(state.human_owner || "").toLowerCase() === actorEmail.toLowerCase() ? "already_owned" : "owned_by_another";
    } else if (action === "takeover") {
      state = await this.upsertLeadChannelState(leadId, channel, {
        human_status: "human_active", human_owner: actorEmail, ai_paused: true,
        takeover_started_at: this.nowIso(), takeover_reason: "social_staff_takeover", resume_mode: "manual_only",
        social_ownership_revision: Number(state.social_ownership_revision || 0) + 1,
      });
      outcome = "taken_over";
    } else if (!["human_active", "human_review"].includes(state.human_status)) outcome = "not_owned";
    else if (String(state.human_owner || "").toLowerCase() !== actorEmail.toLowerCase()) outcome = "not_owner";
    else {
      state = await this.upsertLeadChannelState(leadId, channel, {
        human_status: "auto", human_owner: null, takeover_started_at: null,
        takeover_reason: "social_staff_release", social_ownership_revision: Number(state.social_ownership_revision || 0) + 1,
      });
      outcome = "released";
    }
    const result = { outcome, replayed: false, state: {
      human_status: state.human_status, human_owner: state.human_owner || null, ai_paused: Boolean(state.ai_paused), resume_mode: state.resume_mode,
      takeover_started_at: state.takeover_started_at || null, social_ownership_revision: Number(state.social_ownership_revision || 0),
    } };
    this.state.meta_social_ownership_requests.push({ lead_id: leadId, channel, request_id: requestId, action, actor_id: actorId, actor_email: actorEmail, result });
    await this.persist();
    return structuredClone(result);
    });
  }

  async fenceMetaSocialDispatch(id, channel, senderKey, actorEmail, autonomous) {
    return this.withSocialOwnershipLock(async () => {
    const row = this.state.whatsapp_manual_sends.find((send) => send.id === id && send.channel === channel);
    if (!row || !["facebook", "instagram"].includes(channel) || row.status !== "pending" || row.social_dispatch_at) return "social_dispatch_claim_lost";
    const target = this.state.leads.find((lead) => lead.id === row.lead_id);
    if (!target || target.idempotency_key !== senderKey || !target.meta_social_asset_id || !target.meta_social_sender_id ||
      row.recipient !== `${target.meta_social_asset_id}:${target.meta_social_sender_id}`) return "social_recipient_unverified";
    const ownerState = this.state.lead_channel_states.find((state) => state.lead_id === row.lead_id && state.channel === channel);
    if (row.actor_email?.toLowerCase() !== actorEmail?.toLowerCase()) return "social_dispatch_claim_lost";
    if (!ownerState) return "social_takeover_required";
    if (autonomous) {
      if (actorEmail !== "oyi_social_autonomy" || row.client_request_id !== `social-ai-${autonomous.eventKey.slice(-64)}` ||
        ownerState.human_status !== "auto" || ownerState.human_owner || ownerState.ai_paused !== false ||
        ownerState.resume_mode !== "social_ai" || Number(ownerState.social_ownership_revision) !== autonomous.revision ||
        !this.state.conversations.some((item) => item.lead_id === row.lead_id && item.channel === channel &&
          item.message_role === "user" && item.correlation_id === autonomous.eventKey &&
          Date.parse(item.created_at) === Date.parse(target.meta_social_last_inbound_at))) return "social_ai_state_changed";
      const settingKey = channel === "facebook" ? "facebook_messenger_autonomous_responses_enabled" : "instagram_direct_autonomous_responses_enabled";
      if (this.state.runtime_settings[settingKey]?.value !== true) return "social_ai_state_changed";
    } else {
      if (actorEmail === "oyi_social_autonomy") return "social_dispatch_claim_lost";
      if (!["human_active", "human_review"].includes(ownerState.human_status)) return "social_takeover_required";
      if (String(ownerState.human_owner || "").toLowerCase() !== String(actorEmail || "").toLowerCase()) return "social_takeover_owner_required";
    }
    if (target.meta_social_opted_out !== false || target.contactability_status === "denied") return "social_opted_out";
    const now = Date.now();
    const last = Date.parse(target.meta_social_last_inbound_at);
    if (!Number.isFinite(last) || last > now || last <= now - 86_400_000) return "social_window_closed";
    if (Date.parse(row.created_at) <= now - 120_000) return "social_claim_expired";
    row.social_dispatch_at = this.nowIso();
    await this.persist();
    return "acquired";
    });
  }

  async expireMetaSocialClaim(id, channel, dispatched) {
    const row = this.state.whatsapp_manual_sends.find((send) => send.id === id && send.channel === channel);
    if (!row || row.status !== "pending" || Boolean(row.social_dispatch_at) !== dispatched) return null;
    return this.updateManualSend(id, {
      status: dispatched ? "outcome_unknown" : "not_sent",
      failure_reason: dispatched ? "no_provider_outcome_recorded" : "social_claim_expired",
    }, "pending");
  }

  async recordMetaSocialReceipt({ channel, binding, mid, state }) {
    const row = this.state.whatsapp_manual_sends.find((send) => send.channel === channel && send.recipient === binding &&
      send.provider_message_id === mid && send.status === "provider_accepted");
    if (!row) {
      if (!this.state.whatsapp_manual_sends.some((send) => send.channel === channel && send.recipient === binding &&
        send.social_dispatch_at && ["pending", "outcome_unknown"].includes(send.status))) return true;
      const receipts = this.state.meta_social_pending_receipts;
      const key = JSON.stringify([channel, binding, mid]);
      receipts[key] = receipts[key] === "read" ? "read" : state;
      await this.persist();
      return true;
    }
    if (row.social_delivery_state !== "read") row.social_delivery_state = state;
    await this.persist();
    return true;
  }

  async findMetaSocialSend(leadId, channel, actorEmail, requestId) {
    const row = this.state.whatsapp_manual_sends.find((send) => send.lead_id === leadId && send.channel === channel &&
      send.actor_email === actorEmail && send.client_request_id === requestId);
    return row ? { ...row } : null;
  }

  async acceptMetaSocialSend(send, outcome) {
    const row = this.state.whatsapp_manual_sends.find((item) => item.id === send.id && item.channel === send.channel && item.recipient === send.recipient);
    const mid = outcome.provider_message_id;
    if (!row?.social_dispatch_at || !/^[!-~]{1,512}$/.test(mid || "") ||
        !(row.status === "provider_accepted" ? row.provider_message_id === mid : ["pending", "outcome_unknown"].includes(row.status) && !row.provider_message_id)) return false;
    if (this.state.whatsapp_manual_sends.some((item) => item !== row && item.channel === row.channel && item.recipient === row.recipient && item.provider_message_id === mid)) return false;
    const key = JSON.stringify([row.channel, row.recipient, mid]);
    const receipts = this.state.meta_social_pending_receipts;
    Object.assign(row, outcome, { failure_reason: null, updated_at: this.nowIso(),
      social_delivery_state: row.social_delivery_state === "read" ? "read" : receipts[key] || row.social_delivery_state });
    delete receipts[key];
    await this.persist();
    return true;
  }

  async updateManualSend(id, patch, expectedStatus) {
    const record = this.state.whatsapp_manual_sends.find((r) => r.id === id);
    if (!record || (expectedStatus && record.status !== expectedStatus)) return null;
    for (const field of MANUAL_SEND_PATCH_FIELDS) if (patch[field] !== undefined) record[field] = patch[field];
    record.updated_at = this.nowIso();
    await this.persist();
    return { ...record };
  }

  async listManualSendsForLead(leadId, limit = 200) {
    return this.state.whatsapp_manual_sends.filter((r) => r.lead_id === leadId).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(-limit).map((r) => ({ ...r }));
  }

  async listSocialManualSends(leadId, channel, { unresolved = false, repair = false, limit = 200, offset = 0 } = {}) {
    return this.state.whatsapp_manual_sends.filter((row) => row.lead_id === leadId && row.channel === channel &&
      (unresolved ? ["pending", "outcome_unknown"].includes(row.status) :
        !repair || (row.status === "provider_accepted" && !row.conversation_recorded_at)))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id))
      .slice(offset, offset + limit).map((row) => ({ ...row }));
  }

  // ---- Communication delivery outbox (see db/20261018_communication_delivery_outbox.sql and communication-outbox.js) ----
  async enqueueCommunicationDelivery(input) {
    const existing = this.state.communication_delivery_outbox.find((e) => e.delivery_key === input.delivery_key);
    if (existing) return { created: false, entry: { ...existing } };
    const now = this.nowIso();
    const entry = { id: crypto.randomUUID(), delivery_key: input.delivery_key, channel: input.channel || "whatsapp", event_type: input.event_type, provider_message_id: input.provider_message_id, status_value: input.status_value || null, source_event_id: input.source_event_id || null, lead_id: input.lead_id || null, payload: input.payload, mode: input.mode === "replay" ? "replay" : "live", status: "pending", attempts: 0, next_attempt_at: now, lease_until: null, leased_by: null, last_error: null, last_http_status: null, last_attempt_at: null, delivered_at: null, dead_at: null, created_at: now, updated_at: now };
    this.state.communication_delivery_outbox.push(entry);
    await this.persist();
    return { created: true, entry: { ...entry } };
  }

  async findCommunicationDeliveriesByKeys(keys) {
    const wanted = new Set(keys || []);
    return this.state.communication_delivery_outbox.filter((e) => wanted.has(e.delivery_key)).map((e) => ({ ...e }));
  }

  // Compare-and-set lease: exactly one caller wins an entry that is pending and not currently leased.
  async leaseCommunicationDelivery(id, { workerId, leaseMs, now }) {
    const entry = this.state.communication_delivery_outbox.find((e) => e.id === id);
    const nowIso = new Date(now).toISOString();
    if (!entry || entry.status !== "pending" || (entry.lease_until && entry.lease_until > nowIso)) return null;
    entry.attempts += 1; entry.lease_until = new Date(now + leaseMs).toISOString(); entry.leased_by = workerId; entry.last_attempt_at = nowIso; entry.updated_at = nowIso;
    await this.persist();
    return { ...entry };
  }

  async completeCommunicationDelivery(id, patch) {
    const entry = this.state.communication_delivery_outbox.find((e) => e.id === id);
    if (!entry) return null;
    for (const field of ["status", "next_attempt_at", "lease_until", "leased_by", "last_error", "last_http_status", "delivered_at", "dead_at"]) if (patch[field] !== undefined) entry[field] = patch[field];
    entry.updated_at = this.nowIso();
    await this.persist();
    return { ...entry };
  }

  async listDueCommunicationDeliveries({ now, limit = 5 }) {
    const nowIso = new Date(now).toISOString();
    return this.state.communication_delivery_outbox.filter((e) => e.status === "pending" && e.next_attempt_at <= nowIso && !(e.lease_until && e.lease_until > nowIso)).sort((a, b) => String(a.next_attempt_at).localeCompare(String(b.next_attempt_at))).slice(0, limit).map((e) => ({ ...e }));
  }

  async listCommunicationDeliveries({ statuses = ["pending", "dead"], limit = 50 } = {}) {
    return this.state.communication_delivery_outbox.filter((e) => statuses.includes(e.status)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, limit).map((e) => ({ ...e }));
  }

  async communicationDeliverySummary({ now = Date.now() } = {}) {
    const nowIso = new Date(now).toISOString();
    const all = this.state.communication_delivery_outbox;
    const pending = all.filter((e) => e.status === "pending");
    return { counts: { pending: pending.length, delivered: all.filter((e) => e.status === "delivered").length, dead: all.filter((e) => e.status === "dead").length }, due_now: pending.filter((e) => e.next_attempt_at <= nowIso && !(e.lease_until && e.lease_until > nowIso)).length, in_flight: pending.filter((e) => e.lease_until && e.lease_until > nowIso).length, oldest_pending_at: pending.map((e) => e.created_at).sort()[0] || null };
  }

  async requeueCommunicationDelivery(id, { mode = "replay", now = Date.now() } = {}) {
    const entry = this.state.communication_delivery_outbox.find((e) => e.id === id);
    if (!entry || entry.status === "delivered") return entry ? { ...entry } : null;
    entry.status = "pending"; entry.mode = mode === "live" ? "live" : "replay"; entry.next_attempt_at = new Date(now).toISOString(); entry.lease_until = null; entry.leased_by = null; entry.dead_at = null; entry.updated_at = this.nowIso();
    await this.persist();
    return { ...entry };
  }

  async listInboundEventsForOutbox({ since, limit = 500 }) {
    return this.state.inbound_events.filter((e) => e.channel === "whatsapp" && (e.event_type === "message" || String(e.event_type).startsWith("status:")) && String(e.created_at) >= since).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(-limit).map((e) => ({ ...e }));
  }

  async findInboundEventsByExternalId(externalId) {
    return this.state.inbound_events.filter((e) => e.channel === "whatsapp" && e.external_event_id === externalId).map((e) => ({ ...e }));
  }

  // ---- WhatsApp inbound CRM visibility helpers ----
  async findCrmActivityByProviderMessageId(providerMessageId) {
    const id = String(providerMessageId || "");
    if (!id) return null;
    const found = this.state.crm_activities.find((a) => a.activity_type === "whatsapp_message" && a.metadata && (a.metadata.provider_message_id === id || a.metadata.external_message_id === id));
    return found ? { ...found } : null;
  }

  async mergeCrmActivityMetadata(activityId, patch) {
    const activity = this.state.crm_activities.find((a) => a.id === activityId);
    if (!activity) return null;
    activity.metadata = { ...(activity.metadata || {}), ...patch };
    activity.updated_at = this.nowIso();
    await this.persist();
    return { ...activity };
  }

  async listInboundMessageEvents({ leadId = "", limit = 500 } = {}) {
    return this.state.inbound_events.filter((e) => e.channel === "whatsapp" && e.event_type === "message" && (!leadId || e.lead_id === leadId)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(-limit).map((e) => ({ ...e }));
  }

  async listCrmActivitiesForWhatsApp() {
    return this.state.crm_activities.filter((a) => a.activity_type === "whatsapp_message").map((a) => ({ ...a }));
  }

  // Relationship workspace read helpers (read-only).
  async listLatestConversationsForLeads(leadIds) {
    const wanted = new Set(leadIds || []);
    const latest = {};
    for (const item of this.state.conversations) {
      if (!wanted.has(item.lead_id)) continue;
      if (!latest[item.lead_id] || String(item.created_at) > String(latest[item.lead_id].created_at)) latest[item.lead_id] = item;
    }
    return latest;
  }

  async listLeadChannelStatesForLeads(leadIds, channel = "whatsapp") {
    const wanted = new Set(leadIds || []);
    const channels = new Set(Array.isArray(channel) ? channel : [channel]);
    return this.state.lead_channel_states.filter((item) => wanted.has(item.lead_id) && channels.has(item.channel));
  }

  async listInboundStatusEventsByExternalIds(externalIds) {
    const wanted = new Set((externalIds || []).filter(Boolean));
    return this.state.inbound_events.filter((item) => wanted.has(item.external_event_id) && String(item.event_type).startsWith("status:"));
  }

  async getLeadChannelState(leadId, channel) {
    return (
      this.state.lead_channel_states.find(
        (item) => item.lead_id === leadId && item.channel === channel
      ) || null
    );
  }

  async upsertLeadChannelState(leadId, channel, patch) {
    const index = this.state.lead_channel_states.findIndex(
      (item) => item.lead_id === leadId && item.channel === channel
    );
    const value = {
      id:
        index === -1
          ? crypto.randomUUID()
          : this.state.lead_channel_states[index].id,
      lead_id: leadId,
      channel,
      ai_paused: patch.ai_paused ?? (index === -1 ? false : this.state.lead_channel_states[index].ai_paused),
      human_owner: patch.human_owner !== undefined ? patch.human_owner : (index === -1 ? "" : this.state.lead_channel_states[index].human_owner),
      human_status: patch.human_status || (index === -1 ? "auto" : this.state.lead_channel_states[index].human_status),
      takeover_started_at:
        patch.takeover_started_at !== undefined ? patch.takeover_started_at : (index === -1 ? null : this.state.lead_channel_states[index].takeover_started_at),
      takeover_reason:
        patch.takeover_reason ?? (index === -1 ? "" : this.state.lead_channel_states[index].takeover_reason),
      resume_mode: patch.resume_mode || (index === -1 ? "manual_only" : this.state.lead_channel_states[index].resume_mode),
      customer_service_window_expires_at:
        patch.customer_service_window_expires_at ??
        (index === -1
          ? null
          : this.state.lead_channel_states[index].customer_service_window_expires_at),
      last_external_message_id:
        patch.last_external_message_id ??
        (index === -1 ? "" : this.state.lead_channel_states[index].last_external_message_id),
      last_inbound_at:
        patch.last_inbound_at ?? (index === -1 ? null : this.state.lead_channel_states[index].last_inbound_at),
      last_outbound_at:
        patch.last_outbound_at ?? (index === -1 ? null : this.state.lead_channel_states[index].last_outbound_at),
      social_ownership_revision: patch.social_ownership_revision ?? (index === -1 ? 0 : this.state.lead_channel_states[index].social_ownership_revision || 0),
      email_ownership_revision: patch.email_ownership_revision ?? (index === -1 ? 0 : this.state.lead_channel_states[index].email_ownership_revision || 0),
      email_core_thread_id: patch.email_core_thread_id ?? (index === -1 ? "" : this.state.lead_channel_states[index].email_core_thread_id || ""),
      created_at: index === -1 ? this.nowIso() : this.state.lead_channel_states[index].created_at,
      updated_at: this.nowIso(),
    };
    if (index === -1) {
      this.state.lead_channel_states.push(value);
    } else {
      this.state.lead_channel_states[index] = value;
    }
    await this.persist();
    return value;
  }

  // Durable runtime settings (key -> {key, value, updated_by, updated_at}); a missing key is null, never an invented default.
  async getRuntimeSetting(key) {
    return this.state.runtime_settings[key] || null;
  }

  async getEmailCoreThread(leadId) {
    return String((await this.getLeadChannelState(leadId, "email"))?.email_core_thread_id || "");
  }

  async setEmailCoreThread(leadId, threadId) {
    return this.upsertLeadChannelState(leadId, "email", { email_core_thread_id: String(threadId || "").slice(0, 200) });
  }

  async claimEmailSend(input) {
    const existing = this.state.office_email_send_attempts.find((row) => row.lead_id === input.lead_id && row.actor_email === input.actor_email && row.client_request_id === input.client_request_id);
    if (existing) return { claimed: false, record: existing };
    const record = { id: crypto.randomUUID(), ...input, status: "pending", delivery_status: "pending", provider_email_id: null, rfc_message_id: null, dispatch_at: null, created_at: this.nowIso(), settled_at: null };
    this.state.office_email_send_attempts.push(record);
    await this.persist();
    return { claimed: true, record };
  }

  async claimEmailInbound(providerEmailId) {
    const id = String(providerEmailId || "");
    if (!id || id.length > 200) return "invalid";
    const current = this.state.office_email_inbound_claims[id];
    if (!current) {
      this.state.office_email_inbound_claims[id] = { status: "processing", claimed_at: this.nowIso(), lead_id: null };
      await this.persist();
      return "claimed";
    }
    if (current.status === "completed") return "duplicate";
    if (current.status === "retryable" || Date.now() - Date.parse(current.claimed_at) > 5 * 60 * 1000) {
      Object.assign(current, { status: "processing", claimed_at: this.nowIso() });
      await this.persist();
      return "claimed";
    }
    return "in_progress";
  }

  async settleEmailInbound(providerEmailId, status, leadId = null) {
    const current = this.state.office_email_inbound_claims[String(providerEmailId || "")];
    if (!current || current.status !== "processing" || !["retryable", "completed"].includes(status)) return false;
    Object.assign(current, { status, lead_id: leadId || current.lead_id || null, completed_at: status === "completed" ? this.nowIso() : null });
    await this.persist();
    return true;
  }

  async authorizeEmailDispatch(sendId, actorEmail, autonomous, inboundMessageId) {
    const work = async () => {
    const row = this.state.office_email_send_attempts.find((item) => item.id === sendId);
    if (!row || row.status !== "pending" || row.dispatch_at || row.actor_email.toLowerCase() !== String(actorEmail || "").toLowerCase()) return "email_send_claim_unavailable";
    const lead = this.state.leads.find((item) => item.id === row.lead_id);
    const state = this.state.lead_channel_states.find((item) => item.lead_id === row.lead_id && item.channel === "email");
    if (!lead || String(lead.email || "").toLowerCase() !== row.recipient.toLowerCase() || lead.email_opted_out) return "email_recipient_or_optout_invalid";
    if (!state) return "email_ownership_unavailable";
    const earlierPending = this.state.office_email_send_attempts.some((item) => item.lead_id === row.lead_id && item.id !== row.id &&
      (item.status === "outcome_unknown" || (item.status === "pending" && (item.dispatch_at || item.created_at < row.created_at ||
        (item.created_at === row.created_at && item.id.localeCompare(row.id) < 0)))));
    if (earlierPending) return "unresolved_send";
    if (autonomous) {
      if (this.state.runtime_settings.email_autonomous_responses_enabled?.value !== true) return "email_autonomy_off";
      if (state.human_status !== "auto" || state.ai_paused || state.resume_mode !== "email_ai" || row.actor_email !== "oyi_email_autonomy" || lead.contactability_status !== "allowed" || !lead.contactability_channels?.includes("email")) return "email_ai_policy_blocked";
    } else if (!(["human_active", "human_review"].includes(state.human_status) && state.human_owner?.toLowerCase() === String(actorEmail || "").toLowerCase())) return "email_takeover_required";
    if (inboundMessageId && !this.state.conversations.some((message) => message.lead_id === row.lead_id && message.channel === "email" && message.message_role === "user" && message.external_message_id === inboundMessageId)) return "email_thread_unverified";
    if (!autonomous && !inboundMessageId && !this.state.timeline_events.some((event) => event.lead_id === row.lead_id && event.event_type === "office_intake_received")) return "email_thread_unverified";
    row.dispatch_at = this.nowIso();
    await this.persist();
    return "authorized";
    };
    const result = this.emailOwnershipLock.then(work, work);
    this.emailOwnershipLock = result.then(() => undefined, () => undefined);
    return result;
  }

  async settleEmailSend(sendId, status, providerEmailId = "", rfcMessageId = "", failureReason = "") {
    const row = this.state.office_email_send_attempts.find((item) => item.id === sendId);
    if (!row || row.status !== "pending" || (status === "not_sent" ? Boolean(row.dispatch_at) : !row.dispatch_at)) return false;
    Object.assign(row, { status, delivery_status: status === "provider_accepted" ? "sent" : status === "outcome_unknown" ? "unknown" : status === "provider_rejected" ? "rejected" : status === "not_sent" ? "not_sent" : "pending", provider_email_id: providerEmailId || null, rfc_message_id: rfcMessageId || null, failure_reason: failureReason || null, settled_at: this.nowIso() });
    await this.persist();
    return true;
  }

  async findEmailSendByProviderId(providerEmailId) {
    return this.state.office_email_send_attempts.find((row) => row.provider_email_id === providerEmailId) || null;
  }

  async listEmailSends(leadId) {
    return this.state.office_email_send_attempts.filter((row) => row.lead_id === leadId).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((row) => ({ ...row, channel: "email", provider_message_id: row.rfc_message_id || null }));
  }

  async updateEmailDelivery(providerEmailId, deliveryStatus) {
    const row = this.state.office_email_send_attempts.find((item) => item.provider_email_id === providerEmailId);
    if (!row || !["delivered", "bounced", "complained"].includes(deliveryStatus)) return false;
    row.delivery_status = deliveryStatus;
    await this.persist();
    return true;
  }

  async transitionEmailOwnership({ leadId, action, actorId, actorEmail, requestId }) {
    const work = async () => {
      const prior = this.state.office_email_ownership_requests.find((row) => row.lead_id === leadId && row.request_id === requestId);
      if (prior) return prior.action === action && prior.actor_id === actorId ? { ...prior.result, replayed: true } : { outcome: "email_ownership_request_conflict" };
      if (!this.state.conversations.some((row) => row.lead_id === leadId && row.channel === "email" && row.message_role === "user") &&
          !this.state.timeline_events.some((row) => row.lead_id === leadId && row.event_type === "office_intake_received")) return { outcome: "email_conversation_not_found" };
      let state = await this.getLeadChannelState(leadId, "email") || await this.upsertLeadChannelState(leadId, "email", { human_status: "auto", resume_mode: "manual_only" });
      let outcome;
      const owner = String(state.human_owner || "").toLowerCase();
      if (action === "takeover") {
        if (["human_active", "human_review"].includes(state.human_status)) outcome = owner === actorEmail.toLowerCase() ? "already_owned" : "owned_by_another";
        else { state = await this.upsertLeadChannelState(leadId, "email", { human_status: "human_active", human_owner: actorEmail, ai_paused: true, takeover_started_at: this.nowIso(), takeover_reason: "email_staff_takeover", resume_mode: "manual_only", email_ownership_revision: Number(state.email_ownership_revision || 0) + 1 }); outcome = "taken_over"; }
      } else if (action === "release") {
        if (!["human_active", "human_review"].includes(state.human_status)) outcome = "not_owned";
        else if (owner !== actorEmail.toLowerCase()) outcome = "not_owner";
        else { state = await this.upsertLeadChannelState(leadId, "email", { human_status: "auto", human_owner: null, takeover_started_at: null, takeover_reason: "email_staff_release", email_ownership_revision: Number(state.email_ownership_revision || 0) + 1 }); outcome = "released"; }
      } else if (action === "pause_ai") {
        if (["human_active", "human_review"].includes(state.human_status)) outcome = owner === actorEmail.toLowerCase() ? "not_in_ai_mode" : "not_owner";
        else { state = await this.upsertLeadChannelState(leadId, "email", { ai_paused: true, resume_mode: "manual_only", email_ownership_revision: Number(state.email_ownership_revision || 0) + 1 }); outcome = "ai_paused"; }
      } else if (action === "resume_ai") {
        if (["human_active", "human_review"].includes(state.human_status)) outcome = owner === actorEmail.toLowerCase() ? "human_owns_conversation" : "not_owner";
        else { state = await this.upsertLeadChannelState(leadId, "email", { ai_paused: false, resume_mode: "email_ai", email_ownership_revision: Number(state.email_ownership_revision || 0) + 1 }); outcome = "ai_resumed"; }
      } else outcome = "invalid_action";
      const result = { outcome, replayed: false, state };
      this.state.office_email_ownership_requests.push({ lead_id: leadId, request_id: requestId, action, actor_id: actorId, result, created_at: this.nowIso() });
      await this.persist();
      return result;
    };
    const result = this.emailOwnershipLock.then(work, work);
    this.emailOwnershipLock = result.then(() => undefined, () => undefined);
    return result;
  }

  async setRuntimeSetting(key, value, actor) {
    const previous = this.state.runtime_settings[key] || null;
    const current = { key, value, updated_by: actor || "", updated_at: this.nowIso() };
    this.state.runtime_settings[key] = current;
    await this.persist();
    return { previous, current };
  }

  // Provider-message claim (idempotency for inbound webhooks). Synchronous check-and-set, so concurrent callers in this process cannot both win.
  // -> { status: "claimed" | "duplicate" | "takeover", reply_sent: boolean }; a "processing" claim older than staleAfterMs can be taken over by a retry.
  async claimInboundMessage({ providerMessageId, channel = "whatsapp", requestId = "", staleAfterMs = 5 * 60 * 1000 }) {
    const key = String(providerMessageId || "");
    if (!key) throw new Error("claim_requires_provider_message_id");
    const now = Date.now();
    const existing = this.state.whatsapp_inbound_claims[key];
    if (!existing) {
      this.state.whatsapp_inbound_claims[key] = { provider_message_id: key, channel, status: "processing", lead_id: null, claimed_at: new Date(now).toISOString(), completed_at: null, reply_sent_at: null, request_id: requestId };
      await this.persist();
      return { status: "claimed", reply_sent: false };
    }
    if (existing.status === "processing" && !existing.autonomous_dispatch_at && now - Date.parse(existing.claimed_at) > staleAfterMs) {
      existing.claimed_at = new Date(now).toISOString();
      existing.request_id = requestId;
      await this.persist();
      return { status: "takeover", reply_sent: Boolean(existing.reply_sent_at) };
    }
    return { status: "duplicate", reply_sent: Boolean(existing.reply_sent_at),
      dispatch_state: existing.autonomous_dispatch_state || null, dispatch_in_flight: Boolean(existing.autonomous_dispatch_at) };
  }

  async authorizeWhatsAppAutonomousDispatch({ providerMessageId, leadId, expectedStateUpdatedAt }) {
    const claim = this.state.whatsapp_inbound_claims[String(providerMessageId || "")];
    if (!claim || claim.channel !== "whatsapp" || claim.status !== "processing" || claim.lead_id !== leadId ||
        claim.reply_sent_at || claim.autonomous_dispatch_at) return "whatsapp_dispatch_claim_unavailable";
    const state = this.state.lead_channel_states.find((row) => row.lead_id === leadId && row.channel === "whatsapp");
    if (!state || state.updated_at !== expectedStateUpdatedAt) return "whatsapp_ownership_changed";
    if (state.ai_paused !== false || ["human_active", "human_review"].includes(state.human_status)) return "whatsapp_takeover_active";
    if (this.state.runtime_settings.whatsapp_autonomous_responses_enabled?.value !== true) return "autonomous_whatsapp_disabled";
    claim.autonomous_dispatch_at = this.nowIso();
    claim.autonomous_dispatch_revision = Number(state.social_ownership_revision || 0);
    claim.autonomous_dispatch_state = "authorized";
    await this.persist();
    return "authorized";
  }

  async settleWhatsAppAutonomousDispatch(providerMessageId, state) {
    const claim = this.state.whatsapp_inbound_claims[String(providerMessageId || "")];
    if (!claim || !["accepted", "unknown", "not_sent"].includes(state)) return "dispatch_not_authorized";
    if (claim.autonomous_dispatch_state === state) return "already_settled";
    if (claim.autonomous_dispatch_state !== "authorized") return "dispatch_not_authorized";
    claim.autonomous_dispatch_state = state;
    if (state === "accepted") claim.reply_sent_at = this.nowIso();
    await this.persist();
    return "settled";
  }

  async updateInboundClaim(providerMessageId, patch) {
    const existing = this.state.whatsapp_inbound_claims[String(providerMessageId || "")];
    if (!existing) return null;
    for (const field of ["status", "lead_id", "completed_at", "reply_sent_at"]) if (patch[field] !== undefined) existing[field] = patch[field];
    await this.persist();
    return existing;
  }

  async hasInboundEvent({ channel, eventType, externalEventId }) {
    if (!externalEventId) return false;
    return this.state.inbound_events.some(
      (item) => item.channel === channel && item.event_type === eventType && item.external_event_id === externalEventId
    );
  }

  async appendInboundEvent(input) {
    if (input.channel === "email" && input.external_event_id) {
      const existing = this.state.inbound_events.find((row) => row.channel === "email" && row.event_type === input.event_type && row.external_event_id === input.external_event_id);
      if (existing) return existing;
    }
    const event = {
      id: crypto.randomUUID(),
      channel: input.channel,
      provider: input.provider,
      event_type: input.event_type,
      lead_id: input.lead_id || null,
      external_event_id: input.external_event_id || "",
      payload: input.payload || {},
      created_at: this.nowIso(),
    };
    this.state.inbound_events.push(event);
    await this.persist();
    return event;
  }

  async createNotification(input) {
    const notification = {
      id: crypto.randomUUID(),
      lead_id: input.lead_id || null,
      type: input.type || "internal",
      urgency: input.urgency || "medium",
      reason: input.reason || "",
      summary: input.summary || "",
      delivered: Boolean(input.delivered),
      channel: input.channel || "internal",
      response_code: input.response_code || null,
      status: input.status || "open",
      metadata: input.metadata || {},
      recipient_email: input.recipient_email || null,
      read_at: null,
      related_type: input.related_type || null,
      related_id: input.related_id || null,
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };

    this.state.notifications.push(notification);
    if (notification.lead_id) {
      await this.appendTimelineEvent({
        lead_id: notification.lead_id,
        event_type: "notification",
        actor: notification.channel,
        title: notification.type,
        body: notification.summary || notification.reason,
        metadata: notification.metadata,
      });
    }
    await this.persist();
    return notification;
  }

  async listNotifications(limit = 100, filter = {}) {
    return this.state.notifications
      .filter((item) => {
        if (filter.status && item.status !== filter.status) return false;
        if (filter.type && item.type !== filter.type) return false;
        if (filter.lead_id && item.lead_id !== filter.lead_id) return false;
        // forRecipient: rows targeted at this person, plus every
        // broadcast row (recipient_email null) — never someone else's.
        if (filter.forRecipient && item.recipient_email && item.recipient_email !== filter.forRecipient) return false;
        if (filter.unreadOnly && item.read_at) return false;
        return true;
      })
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit);
  }

  async getNotificationById(notificationId) {
    return this.state.notifications.find((item) => item.id === notificationId) || null;
  }

  async updateNotification(notificationId, patch) {
    const index = this.state.notifications.findIndex((item) => item.id === notificationId);
    if (index === -1) return null;
    const updated = {
      ...this.state.notifications[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    this.state.notifications[index] = updated;
    await this.persist();
    return updated;
  }

  // ---------------------------------------------------------------
  // Staff messaging (Phase 5) — staff-to-staff only, keyed by email
  // like the rest of admin_users/RBAC. Deliberately separate from the
  // CRM `conversations` table (AI agent <-> public lead chat).
  // ---------------------------------------------------------------
  async createStaffConversation({ type, title, createdBy, participantEmails }) {
    const conversation = {
      id: crypto.randomUUID(),
      type: type === "group" ? "group" : "direct",
      title: title || null,
      created_by: createdBy,
      last_message_at: null,
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.staff_conversations.push(conversation);
    const emails = Array.from(new Set([...(participantEmails || []), createdBy].map((e) => normalizeEmail(e)).filter(Boolean)));
    emails.forEach((email) => {
      this.state.staff_conversation_participants.push({
        id: crypto.randomUUID(),
        conversation_id: conversation.id,
        staff_email: email,
        joined_at: this.nowIso(),
      });
    });
    await this.persist();
    return conversation;
  }

  async listStaffConversationParticipants(conversationId) {
    return this.state.staff_conversation_participants.filter((item) => item.conversation_id === conversationId);
  }

  async isStaffConversationParticipant(conversationId, email) {
    const normalized = normalizeEmail(email);
    return this.state.staff_conversation_participants.some((item) => item.conversation_id === conversationId && item.staff_email === normalized);
  }

  async findDirectStaffConversation(emailA, emailB) {
    const a = normalizeEmail(emailA);
    const b = normalizeEmail(emailB);
    const direct = this.state.staff_conversations.filter((item) => item.type === "direct");
    for (const conversation of direct) {
      const participants = this.state.staff_conversation_participants.filter((item) => item.conversation_id === conversation.id).map((item) => item.staff_email);
      if (participants.length === 2 && participants.includes(a) && participants.includes(b)) return conversation;
    }
    return null;
  }

  async listStaffConversationsForStaff(email) {
    const normalized = normalizeEmail(email);
    const conversationIds = new Set(
      this.state.staff_conversation_participants.filter((item) => item.staff_email === normalized).map((item) => item.conversation_id)
    );
    return this.state.staff_conversations
      .filter((item) => conversationIds.has(item.id))
      .sort((a, b) => String(b.last_message_at || b.created_at).localeCompare(String(a.last_message_at || a.created_at)));
  }

  async getStaffConversationById(conversationId) {
    return this.state.staff_conversations.find((item) => item.id === conversationId) || null;
  }

  async createStaffMessage({ conversationId, senderEmail, body, attachments }) {
    const message = {
      id: crypto.randomUUID(),
      conversation_id: conversationId,
      sender_email: normalizeEmail(senderEmail),
      body: body || "",
      created_at: this.nowIso(),
    };
    this.state.staff_messages.push(message);
    const conversation = this.state.staff_conversations.find((item) => item.id === conversationId);
    if (conversation) {
      conversation.last_message_at = message.created_at;
      conversation.updated_at = message.created_at;
    }
    const attachmentRows = (attachments || []).map((att) => ({
      id: crypto.randomUUID(),
      message_id: message.id,
      file_id: att.file_id || null,
      file_url: att.file_url,
      filename: att.filename || null,
      mime_type: att.mime_type || null,
      size_bytes: att.size_bytes || null,
      duration_seconds: att.duration_seconds || null,
      created_at: message.created_at,
    }));
    this.state.staff_message_attachments.push(...attachmentRows);
    // The sender has implicitly seen their own message.
    this.state.staff_message_reads.push({
      id: crypto.randomUUID(),
      message_id: message.id,
      staff_email: message.sender_email,
      read_at: message.created_at,
    });
    await this.persist();
    return { ...message, attachments: attachmentRows };
  }

  async listStaffMessages(conversationId, limit = 200) {
    const messages = this.state.staff_messages
      .filter((item) => item.conversation_id === conversationId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .slice(-limit);
    return messages.map((message) => ({
      ...message,
      attachments: this.state.staff_message_attachments.filter((att) => att.message_id === message.id),
      reactions: this.state.staff_message_reactions.filter((r) => r.message_id === message.id),
      read_by: this.state.staff_message_reads.filter((r) => r.message_id === message.id).map((r) => r.staff_email),
    }));
  }

  async markStaffMessagesRead(conversationId, email) {
    const normalized = normalizeEmail(email);
    const messages = this.state.staff_messages.filter((item) => item.conversation_id === conversationId);
    const now = this.nowIso();
    let created = 0;
    messages.forEach((message) => {
      const alreadyRead = this.state.staff_message_reads.some((r) => r.message_id === message.id && r.staff_email === normalized);
      if (!alreadyRead) {
        this.state.staff_message_reads.push({ id: crypto.randomUUID(), message_id: message.id, staff_email: normalized, read_at: now });
        created += 1;
      }
    });
    if (created) await this.persist();
    return created;
  }

  async countUnreadStaffMessages(conversationId, email) {
    const normalized = normalizeEmail(email);
    const messages = this.state.staff_messages.filter((item) => item.conversation_id === conversationId && item.sender_email !== normalized);
    return messages.filter((message) => !this.state.staff_message_reads.some((r) => r.message_id === message.id && r.staff_email === normalized)).length;
  }

  // ---------------------------------------------------------------
  // Messages workspace additions (additive to Phase 5 staff messaging
  // above) — group management, per-participant archive/mute/pin,
  // reactions, soft-delete, search.
  // ---------------------------------------------------------------
  async updateStaffConversation(conversationId, patch) {
    const conversation = this.state.staff_conversations.find((item) => item.id === conversationId);
    if (!conversation) return null;
    Object.assign(conversation, patch, { updated_at: this.nowIso() });
    await this.persist();
    return conversation;
  }

  async addStaffConversationParticipants(conversationId, emails) {
    const existingEmails = new Set(
      this.state.staff_conversation_participants.filter((p) => p.conversation_id === conversationId).map((p) => p.staff_email)
    );
    const toInsert = Array.from(new Set(emails.map(normalizeEmail).filter(Boolean))).filter((e) => !existingEmails.has(e));
    const rows = toInsert.map((email) => ({ id: crypto.randomUUID(), conversation_id: conversationId, staff_email: email, joined_at: this.nowIso() }));
    this.state.staff_conversation_participants.push(...rows);
    if (rows.length) await this.persist();
    return rows;
  }

  async removeStaffConversationParticipant(conversationId, email) {
    const normalized = normalizeEmail(email);
    const before = this.state.staff_conversation_participants.length;
    this.state.staff_conversation_participants = this.state.staff_conversation_participants.filter(
      (item) => !(item.conversation_id === conversationId && item.staff_email === normalized)
    );
    if (this.state.staff_conversation_participants.length !== before) await this.persist();
    return true;
  }

  async setStaffConversationParticipantState(conversationId, email, patch) {
    const normalized = normalizeEmail(email);
    const participant = this.state.staff_conversation_participants.find(
      (item) => item.conversation_id === conversationId && item.staff_email === normalized
    );
    if (!participant) return null;
    Object.assign(participant, patch);
    await this.persist();
    return participant;
  }

  async toggleStaffMessageReaction(messageId, email, emoji) {
    const normalized = normalizeEmail(email);
    const index = this.state.staff_message_reactions.findIndex(
      (r) => r.message_id === messageId && r.staff_email === normalized && r.emoji === emoji
    );
    if (index !== -1) {
      this.state.staff_message_reactions.splice(index, 1);
      await this.persist();
      return { action: "removed", emoji };
    }
    const reaction = { id: crypto.randomUUID(), message_id: messageId, staff_email: normalized, emoji, created_at: this.nowIso() };
    this.state.staff_message_reactions.push(reaction);
    await this.persist();
    return { action: "added", reaction };
  }

  async listStaffMessageReactions(messageIds) {
    return this.state.staff_message_reactions.filter((r) => messageIds.includes(r.message_id));
  }

  async getStaffMessageById(messageId) {
    return this.state.staff_messages.find((item) => item.id === messageId) || null;
  }

  async softDeleteStaffMessage(messageId, deletedBy) {
    const message = this.state.staff_messages.find((item) => item.id === messageId);
    if (!message) return null;
    message.deleted_at = this.nowIso();
    message.deleted_by = normalizeEmail(deletedBy);
    await this.persist();
    return message;
  }

  async searchStaffMessages(conversationIds, query, limit = 40) {
    const needle = String(query || "").toLowerCase();
    if (!conversationIds.length || !needle) return [];
    return this.state.staff_messages
      .filter((item) => conversationIds.includes(item.conversation_id) && !item.deleted_at && (item.body || "").toLowerCase().includes(needle))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit);
  }

  // ---------------------------------------------------------------
  // Content / Publishing (Phase 8) — Office's local editorial workflow
  // record. Sanity holds the real content; this is workflow/audit
  // metadata plus a text working copy so drafts survive even if Sanity
  // is unreachable when a writer is working.
  // ---------------------------------------------------------------
  async createContentItem(input) {
    const item = {
      id: crypto.randomUUID(),
      title: input.title || "Untitled",
      slug: input.slug || "",
      excerpt: input.excerpt || "",
      category: input.category || "",
      author: input.author || "",
      tags: Array.isArray(input.tags) ? input.tags : [],
      body: input.body || "",
      featured_image_url: input.featured_image_url || "",
      seo_title: input.seo_title || "",
      seo_description: input.seo_description || "",
      social_content: input.social_content && typeof input.social_content === "object" ? input.social_content : {},
      workflow_status: "draft",
      scheduled_publish_at: null,
      sanity_document_id: null,
      sanity_live_url: null,
      created_by: input.created_by || "office",
      reviewed_by: null,
      approved_by: null,
      published_by: null,
      metadata: input.metadata || {},
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.office_content_items.push(item);
    await this.persist();
    return item;
  }

  async listContentItems(filter = {}) {
    return this.state.office_content_items
      .filter((item) => !filter.status || item.workflow_status === filter.status)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  async getContentItemById(id) {
    return this.state.office_content_items.find((item) => item.id === id) || null;
  }

  async updateContentItem(id, patch) {
    const index = this.state.office_content_items.findIndex((item) => item.id === id);
    if (index === -1) return null;
    this.state.office_content_items[index] = {
      ...this.state.office_content_items[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.office_content_items[index];
  }

  async listScheduledContentDue(now) {
    return this.state.office_content_items.filter(
      (item) => item.workflow_status === "scheduled" && item.scheduled_publish_at && new Date(item.scheduled_publish_at).getTime() <= now.getTime()
    );
  }

  async startSocialPublish(input) {
    const prior = this.state.office_social_publish_attempts.find((row) => row.channel === input.channel && row.request_id === input.requestId);
    if (prior) {
      if (prior.content_item_id !== input.contentItemId || prior.asset_id !== input.assetId || prior.content_fingerprint !== input.contentFingerprint) throw new Error("social_publish_request_id_reused");
      return { ...prior, duplicate: true };
    }
    const open = this.state.office_social_publish_attempts.find((row) => row.content_item_id === input.contentItemId && row.channel === input.channel && ["scheduled", "publishing", "published"].includes(row.status) ||
      (row.content_item_id === input.contentItemId && row.channel === input.channel && row.status === "unknown" && !row.recovery_authorized_at));
    if (open) return { ...open, duplicate: true };
    const row = { id: crypto.randomUUID(), content_item_id: input.contentItemId, channel: input.channel, asset_id: input.assetId,
      content_fingerprint: input.contentFingerprint, request_id: input.requestId, actor_id: input.actorId || null, actor_email: input.actorEmail || null,
      status: input.scheduledAt ? "scheduled" : "publishing", scheduled_at: input.scheduledAt || null,
      dispatch_token: input.scheduledAt ? null : crypto.randomUUID(), dispatched_at: input.scheduledAt ? null : this.nowIso(),
      provider_dispatch_started_at: null, recovery_authorized_at: null, recovery_authorized_by: null,
      created_at: this.nowIso(), updated_at: this.nowIso() };
    this.state.office_social_publish_attempts.push(row); await this.persist(); return row;
  }

  async claimDueSocialPublishes(now, limit = 20) {
    const rows = this.state.office_social_publish_attempts.filter((row) => row.status === "scheduled" && row.scheduled_at && new Date(row.scheduled_at) <= now).slice(0, limit);
    for (const row of rows) { row.status = "publishing"; row.dispatch_token = crypto.randomUUID(); row.dispatched_at = this.nowIso(); row.updated_at = this.nowIso(); }
    if (rows.length) await this.persist(); return rows;
  }

  async markSocialPublishDispatch(input) {
    const row = this.state.office_social_publish_attempts.find((item) => item.id === input.id && item.dispatch_token === input.dispatchToken && item.status === "publishing" && !item.provider_dispatch_started_at);
    if (!row) return false;
    row.provider_dispatch_started_at = this.nowIso(); row.updated_at = this.nowIso();
    this.state.office_social_publish_events.push({ id: crypto.randomUUID(), publish_attempt_id: row.id, event_type: "provider_dispatch_started",
      actor_id: input.actorId || null, actor_email: input.actorEmail || null, details: {}, created_at: this.nowIso() });
    await this.persist(); return true;
  }

  async recoverStaleSocialPublishes(before) {
    const cutoff = new Date(before).getTime();
    const recovered = [];
    for (const row of this.state.office_social_publish_attempts) {
      const boundary = row.provider_dispatch_started_at || row.dispatched_at;
      if (row.status !== "publishing" || !boundary || new Date(boundary).getTime() > cutoff) continue;
      const dispatched = Boolean(row.provider_dispatch_started_at);
      row.status = dispatched ? "unknown" : "failed";
      row.failure_code = dispatched ? "stale_dispatch_unknown" : "dispatch_not_started";
      row.updated_at = this.nowIso();
      this.state.office_social_publish_events.push({ id: crypto.randomUUID(), publish_attempt_id: row.id,
        event_type: dispatched ? "stale_dispatch_unknown" : "stale_pre_dispatch_failed", actor_id: null, actor_email: null,
        details: { recovered_at: row.updated_at, provider_dispatch_started: dispatched }, created_at: row.updated_at });
      recovered.push({ ...row });
    }
    if (recovered.length) await this.persist();
    return recovered;
  }

  async authorizeSocialPublishRetry(input) {
    const row = this.state.office_social_publish_attempts.find((item) => item.id === input.id && item.status === "unknown" && !item.recovery_authorized_at);
    if (!row || input.acknowledgeUncertainty !== true) return false;
    row.recovery_authorized_at = this.nowIso(); row.recovery_authorized_by = input.actorId; row.updated_at = row.recovery_authorized_at;
    this.state.office_social_publish_events.push({ id: crypto.randomUUID(), publish_attempt_id: row.id, event_type: "manual_retry_authorized",
      actor_id: input.actorId, actor_email: input.actorEmail, details: { acknowledged_possible_duplicate: true }, created_at: row.updated_at });
    await this.persist(); return true;
  }

  async getSocialPublishAttempt(id, contentItemId) {
    return this.state.office_social_publish_attempts.find((row) => row.id === id && row.content_item_id === contentItemId) || null;
  }

  async listSocialPublishEvents(attemptIds) {
    return this.state.office_social_publish_events.filter((row) => attemptIds.includes(row.publish_attempt_id));
  }

  async settleSocialPublish(input) {
    const row = this.state.office_social_publish_attempts.find((item) => item.id === input.id && item.dispatch_token === input.dispatchToken && item.status === "publishing");
    if (!row) return false;
    Object.assign(row, { status: input.status, provider_post_id: input.providerPostId || null, permalink_url: input.permalink || null,
      provider_media_id: input.providerMediaId || null, failure_code: input.failureCode || null, updated_at: this.nowIso() });
    if (input.status === "published") {
      const item = this.state.office_content_items.find((content) => content.id === row.content_item_id);
      const existing = this.state.office_social_posts.find((post) => post.channel === row.channel && post.asset_id === row.asset_id && post.provider_post_id === input.providerPostId);
      const snapshot = { channel: row.channel, asset_id: row.asset_id, provider_post_id: input.providerPostId, provider_media_id: input.providerMediaId || null, content_item_id: row.content_item_id,
        origin: "office", caption: item?.social_content?.[row.channel]?.caption || null, media_type: item?.social_content?.[row.channel]?.media_type || null,
        permalink_url: input.permalink || null, published_at: this.nowIso(), sync_status: "synced", synced_at: this.nowIso() };
      if (existing) Object.assign(existing, snapshot);
      else this.state.office_social_posts.push({ id: crypto.randomUUID(), ...snapshot });
    }
    await this.persist(); return true;
  }

  async listSocialPublishAttempts(contentItemId) { return this.state.office_social_publish_attempts.filter((row) => row.content_item_id === contentItemId); }

  async startSocialCommentReply(input) {
    const prior = this.state.office_social_comment_replies.find((row) => row.channel === input.channel && row.request_id === input.requestId);
    if (prior) {
      if (prior.comment_id !== input.commentId || prior.asset_id !== input.assetId || prior.body !== input.body) throw new Error("social_comment_reply_request_id_reused");
      return { ...prior, duplicate: true };
    }
    const open = this.state.office_social_comment_replies.find((row) => row.comment_id === input.commentId && ["publishing", "unknown", "published"].includes(row.status));
    if (open) return { ...open, duplicate: true };
    const row = { id: crypto.randomUUID(), comment_id: input.commentId, channel: input.channel, asset_id: input.assetId,
      request_id: input.requestId, actor_id: input.actorId, actor_email: input.actorEmail, body: input.body,
      status: "publishing", dispatch_token: crypto.randomUUID(), created_at: this.nowIso(), updated_at: this.nowIso() };
    this.state.office_social_comment_replies.push(row); await this.persist(); return row;
  }

  async settleSocialCommentReply(input) {
    const row = this.state.office_social_comment_replies.find((item) => item.id === input.id && item.dispatch_token === input.dispatchToken && item.status === "publishing");
    if (!row) return false;
    Object.assign(row, { status: input.status, provider_reply_id: input.providerReplyId || null, failure_code: input.failureCode || null, updated_at: this.nowIso() });
    await this.persist(); return true;
  }

  async listSocialCommentReplies(commentIds) { return this.state.office_social_comment_replies.filter((row) => commentIds.includes(row.comment_id)); }

  async upsertSocialPostAnalytics(input) {
    const row = { id: crypto.randomUUID(), post_id: input.postId, channel: input.channel, metrics: input.metrics,
      unavailable_metrics: input.unavailable || [], fetched_at: input.fetchedAt, created_at: this.nowIso() };
    this.state.office_social_post_analytics = this.state.office_social_post_analytics || [];
    this.state.office_social_post_analytics.unshift(row); await this.persist(); return row;
  }

  async getSocialPostAnalytics(postId) { return (this.state.office_social_post_analytics || []).find((row) => row.post_id === postId) || null; }
  async listSocialPostAnalytics(postId, limit = 12) {
    return (this.state.office_social_post_analytics || []).filter((row) => row.post_id === postId)
      .sort((a, b) => String(b.fetched_at).localeCompare(String(a.fetched_at))).slice(0, Math.min(Math.max(Number(limit) || 12, 1), 50));
  }

  async createOfficeReport(input) {
    const report = {
      id: crypto.randomUUID(),
      title: input.title || "Untitled Report",
      body: input.body || "",
      related_type: input.related_type || "",
      related_id: input.related_id || "",
      author: input.author || "office",
      status: "submitted",
      reviewer: null,
      decision_note: null,
      decided_at: null,
      attachments: Array.isArray(input.attachments) ? input.attachments : [],
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.office_reports.push(report);
    await this.persist();
    return report;
  }

  async listOfficeReports(filter = {}) {
    return this.state.office_reports
      .filter((r) => !filter.status || r.status === filter.status)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  async getOfficeReportById(id) {
    return this.state.office_reports.find((r) => r.id === id) || null;
  }

  async updateOfficeReport(id, patch) {
    const index = this.state.office_reports.findIndex((r) => r.id === id);
    if (index === -1) return null;
    this.state.office_reports[index] = {
      ...this.state.office_reports[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.office_reports[index];
  }

  async createDevelopmentProject(input) {
    const project = {
      id: crypto.randomUUID(),
      name: input.name || "Untitled Project",
      slug: input.slug || "",
      type_line: input.type_line || "",
      location: input.location || "",
      status: input.status || "",
      one_liner: input.one_liner || "",
      status_stages: Array.isArray(input.status_stages) ? input.status_stages : [],
      status_active_index: Number.isFinite(input.status_active_index) ? input.status_active_index : 0,
      display_order: Number.isFinite(input.display_order) ? input.display_order : 0,
      cover_image_url: input.cover_image_url || null,
      cover_image_alt: input.cover_image_alt || null,
      sanity_document_id: null,
      published: false,
      created_by: input.created_by || "office",
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.office_development_projects.push(project);
    await this.persist();
    return project;
  }

  async listDevelopmentProjects() {
    return [...this.state.office_development_projects].sort((a, b) => a.name.localeCompare(b.name));
  }

  async getDevelopmentProjectById(id) {
    return this.state.office_development_projects.find((p) => p.id === id) || null;
  }

  async updateDevelopmentProject(id, patch) {
    const index = this.state.office_development_projects.findIndex((p) => p.id === id);
    if (index === -1) return null;
    this.state.office_development_projects[index] = {
      ...this.state.office_development_projects[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.office_development_projects[index];
  }

  async appendTrace(input) {
    const trace = {
      id: crypto.randomUUID(),
      trace_id: input.trace_id || "",
      lead_id: input.lead_id || null,
      type: input.type,
      agent: input.agent || "",
      tool_name: input.tool_name || "",
      request_id: input.request_id || "",
      source: input.source || "",
      payload: input.payload || {},
      created_at: this.nowIso(),
    };
    this.state.traces.push(trace);
    if (trace.lead_id) {
      await this.appendTimelineEvent({
        lead_id: trace.lead_id,
        event_type: "trace",
        actor: trace.agent || "system",
        title: trace.type,
        body: trace.tool_name || "",
        metadata: trace.payload,
      });
    }
    await this.persist();
    return trace;
  }

  async listTraces(limit = 200, filter = {}) {
    return this.state.traces
      .filter((item) => {
        if (filter.lead_id && item.lead_id !== filter.lead_id) return false;
        if (filter.trace_id && item.trace_id !== filter.trace_id) return false;
        return true;
      })
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit);
  }

  async getLeadMemory(leadId) {
    return this.state.lead_memories.find((item) => item.lead_id === leadId) || null;
  }

  async upsertLeadMemory(leadId, memory) {
    const index = this.state.lead_memories.findIndex((item) => item.lead_id === leadId);
    const value = {
      lead_id: leadId,
      known_fields: memory.known_fields || {},
      need_signals: memory.need_signals || [],
      open_questions: memory.open_questions || [],
      keywords: memory.keywords || [],
      last_user_message: memory.last_user_message || "",
      last_agent_message: memory.last_agent_message || "",
      last_status: memory.last_status || "",
      last_owner: memory.last_owner || "",
      last_summary: memory.last_summary || "",
      tool_calls: memory.tool_calls || [],
      updated_at: this.nowIso(),
    };

    if (index === -1) {
      this.state.lead_memories.push(value);
    } else {
      this.state.lead_memories[index] = value;
    }
    await this.persist();
    return value;
  }

  // Same semantics as the Postgres functions in db/20261101_office_intake_receipts.sql. Every check-and-write below runs synchronously
  // (no await in between), so within this single-process store it is atomic.
  async supportsIntakeReceipts() { return true; }

  receiptsState() {
    if (!this.state.office_intake_receipts) this.state.office_intake_receipts = {};
    return this.state.office_intake_receipts;
  }

  async claimIntakeReceipt({ key, client, requestId, digest, leaseSeconds }) {
    const receipts = this.receiptsState();
    const now = Date.now();
    const current = receipts[key];
    let result;
    if (!current) {
      receipts[key] = { idempotency_key: key, client: client || "", request_id: requestId || "", payload_digest: digest, status: "processing", attempts: 1, lease_until: now + leaseSeconds * 1000, lead_id: null, last_error: null, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(), completed_at: null };
      result = { outcome: "claimed", status: "processing", attempts: 1, leadId: null };
    } else if (current.payload_digest !== digest) {
      result = { outcome: "conflict", status: current.status, attempts: current.attempts, leadId: current.lead_id };
    } else if (current.status === "completed") {
      result = { outcome: "duplicate", status: current.status, attempts: current.attempts, leadId: current.lead_id };
    } else if (current.status === "processing" && current.lease_until > now) {
      result = { outcome: "in_progress", status: current.status, attempts: current.attempts, leadId: current.lead_id };
    } else {
      Object.assign(current, { status: "processing", attempts: current.attempts + 1, lease_until: now + leaseSeconds * 1000, request_id: requestId || "", updated_at: new Date(now).toISOString() });
      result = { outcome: "reclaimed", status: "processing", attempts: current.attempts, leadId: current.lead_id };
    }
    await this.persist();
    return result;
  }

  async completeIntakeReceipt({ key, attempt, leadId }) {
    const current = this.receiptsState()[key];
    if (!current || current.status !== "processing" || current.attempts !== attempt) return false;
    Object.assign(current, { status: "completed", lead_id: leadId || current.lead_id, lease_until: null, last_error: null, completed_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    await this.persist();
    return true;
  }

  async failIntakeReceipt({ key, attempt, leadId, error }) {
    const current = this.receiptsState()[key];
    if (!current || current.status !== "processing" || current.attempts !== attempt) return false;
    Object.assign(current, { status: "crm_failed", lead_id: leadId || current.lead_id, lease_until: null, last_error: String(error || "unknown").slice(0, 120), updated_at: new Date().toISOString() });
    await this.persist();
    return true;
  }

  async findIntakeTimelineEvent(idempotencyKey) {
    const key = String(idempotencyKey || "");
    return this.state.timeline_events
      .filter((item) => item.event_type === "office_intake_received" && item.metadata && item.metadata.idempotency_key === key)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0] || null;
  }

  async listTimelineForLead(leadId, limit = 200) {
    return this.state.timeline_events
      .filter((item) => item.lead_id === leadId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .slice(-limit);
  }

  async ensureAdminUser(input) {
    const email = normalizeEmail(input.email);
    const index = this.state.admin_users.findIndex((item) => item.email === email);
    if (index === -1) {
      const adminUser = {
        id: crypto.randomUUID(),
        email,
        password_hash: input.password_hash,
        role: input.role || "admin",
        status: input.status || "active",
        display_name: input.display_name || "",
        office_position: input.office_position || "",
        phone: input.phone || "",
        passport_photo_url: input.passport_photo_url || "",
        qr_credential: input.qr_credential || "",
        permission_scopes: Array.isArray(input.permission_scopes) ? input.permission_scopes : [],
        last_login_at: input.last_login_at || null,
        password_changed_at: input.password_changed_at || null,
        created_at: this.nowIso(),
        updated_at: this.nowIso(),
      };
      this.state.admin_users.push(adminUser);
      await this.persist();
      return adminUser;
    }
    return this.state.admin_users[index];
  }

  async getAdminUserByEmail(email) {
    const normalizedEmail = normalizeEmail(email);
    return this.state.admin_users.find((item) => item.email === normalizedEmail) || null;
  }

  async getAdminUserById(userId) {
    return this.state.admin_users.find((item) => item.id === userId) || null;
  }

  async listAdminUsers() {
    return [...this.state.admin_users].sort((a, b) => a.email.localeCompare(b.email));
  }

  // Oyi Communications Convergence, Slice 3 -- the operational-routing
  // profile for chooseStaffForHandoff(), genuinely separate from
  // admin_users (authentication/authorization). Keyed on email, matching
  // every other cross-cutting staff concern in this codebase.
  async listStaffProfiles() {
    return [...this.state.office_staff_profiles];
  }

  async getStaffProfile(email) {
    const normalized = normalizeEmail(email);
    return this.state.office_staff_profiles.find((item) => item.staff_email === normalized) || null;
  }

  async upsertStaffProfile(email, patch = {}) {
    const normalized = normalizeEmail(email);
    if (!normalized) return null;
    const index = this.state.office_staff_profiles.findIndex((item) => item.staff_email === normalized);
    const now = this.nowIso();
    const next = {
      staff_email: normalized,
      business_unit: patch.business_unit !== undefined ? normalizeText(patch.business_unit) || "corporate" : (index >= 0 ? this.state.office_staff_profiles[index].business_unit : "corporate"),
      availability: patch.availability === "available" ? "available" : (patch.availability === "unavailable" ? "unavailable" : (index >= 0 ? this.state.office_staff_profiles[index].availability : "unavailable")),
      routing_priority: Number.isFinite(Number(patch.routing_priority)) ? Number(patch.routing_priority) : (index >= 0 ? this.state.office_staff_profiles[index].routing_priority : 50),
      updated_at: now,
    };
    if (index >= 0) this.state.office_staff_profiles[index] = next;
    else this.state.office_staff_profiles.push(next);
    await this.persist();
    return next;
  }

  async listStaffCapabilitiesAll() {
    return [...this.state.office_staff_capabilities];
  }

  async listStaffCapabilities(email) {
    const normalized = normalizeEmail(email);
    return this.state.office_staff_capabilities.filter((item) => item.staff_email === normalized);
  }

  async upsertStaffCapability(email, { capability, specialty } = {}) {
    const normalized = normalizeEmail(email);
    const cap = normalizeText(capability).toLowerCase();
    if (!normalized || !cap) return null;
    const index = this.state.office_staff_capabilities.findIndex((item) => item.staff_email === normalized && item.capability === cap);
    const next = { id: index >= 0 ? this.state.office_staff_capabilities[index].id : crypto.randomUUID(), staff_email: normalized, capability: cap, specialty: normalizeText(specialty), created_at: index >= 0 ? this.state.office_staff_capabilities[index].created_at : this.nowIso() };
    if (index >= 0) this.state.office_staff_capabilities[index] = next;
    else this.state.office_staff_capabilities.push(next);
    await this.persist();
    return next;
  }

  async deleteStaffCapability(email, capability) {
    const normalized = normalizeEmail(email);
    const cap = normalizeText(capability).toLowerCase();
    const before = this.state.office_staff_capabilities.length;
    this.state.office_staff_capabilities = this.state.office_staff_capabilities.filter((item) => !(item.staff_email === normalized && item.capability === cap));
    if (this.state.office_staff_capabilities.length !== before) await this.persist();
    return this.state.office_staff_capabilities.length !== before;
  }

  async updateAdminUser(userId, patch) {
    const index = this.state.admin_users.findIndex((item) => item.id === userId);
    if (index === -1) {
      return null;
    }
    this.state.admin_users[index] = {
      ...this.state.admin_users[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.admin_users[index];
  }

  async deleteAdminUser(userId) {
    const index = this.state.admin_users.findIndex((item) => item.id === userId);
    if (index === -1) return false;
    this.state.admin_users.splice(index, 1);
    await this.persist();
    return true;
  }

  async createAdminInvite(input) {
    const invite = {
      id: crypto.randomUUID(),
      admin_user_id: input.admin_user_id || null,
      email: normalizeEmail(input.email),
      role: input.role || "viewer",
      display_name: input.display_name || "",
      office_position: input.office_position || "",
      phone: input.phone || "",
      token_hash: input.token_hash,
      status: input.status || "pending",
      invited_by: input.invited_by || "",
      expires_at: input.expires_at,
      accepted_at: input.accepted_at || null,
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.admin_invites.push(invite);
    await this.persist();
    return invite;
  }

  async getAdminInviteByTokenHash(tokenHash) {
    return this.state.admin_invites.find((item) => item.token_hash === tokenHash) || null;
  }

  async updateAdminInvite(inviteId, patch) {
    const index = this.state.admin_invites.findIndex((item) => item.id === inviteId);
    if (index === -1) return null;
    this.state.admin_invites[index] = {
      ...this.state.admin_invites[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.admin_invites[index];
  }

  async listAdminInvites() {
    return [...this.state.admin_invites].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async createPasswordResetToken(input) {
    const token = {
      id: crypto.randomUUID(),
      admin_user_id: input.admin_user_id || null,
      email: normalizeEmail(input.email),
      token_hash: input.token_hash,
      status: input.status || "pending",
      requested_by: input.requested_by || "",
      expires_at: input.expires_at,
      used_at: input.used_at || null,
      created_at: this.nowIso(),
      updated_at: this.nowIso(),
    };
    this.state.password_reset_tokens.push(token);
    await this.persist();
    return token;
  }

  async getPasswordResetTokenByHash(tokenHash) {
    return this.state.password_reset_tokens.find((item) => item.token_hash === tokenHash) || null;
  }

  async updatePasswordResetToken(tokenId, patch) {
    const index = this.state.password_reset_tokens.findIndex((item) => item.id === tokenId);
    if (index === -1) return null;
    this.state.password_reset_tokens[index] = {
      ...this.state.password_reset_tokens[index],
      ...patch,
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state.password_reset_tokens[index];
  }

  async appendAuditEvent(input) {
    const metadata = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
    const event = {
      id: crypto.randomUUID(),
      actor_user_id: input.actor_user_id || null,
      actor_id: input.actor_user_id || null,
      actor_email: input.actor_email || "",
      actor_role: input.actor_role || "",
      action: input.action,
      target_type: input.target_type,
      target_id: input.target_id || "",
      resource_type: input.resource_type || input.target_type,
      resource_id: input.resource_id || input.target_id || "",
      estate_id: input.estate_id || metadata.estate_id || null,
      status: input.status || metadata.status || "success",
      ip: input.ip || metadata.ip || "",
      user_agent: input.user_agent || metadata.user_agent || "",
      metadata,
      created_at: this.nowIso(),
    };
    this.state.audit_events.push(event);
    await this.persist();
    return event;
  }

  async listAuditEvents(limit = 200) {
    return [...this.state.audit_events]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit);
  }

  // Audit events of ONE record (exact target type + id), newest first.
  async listAuditEventsForTarget(targetType, targetId, limit = 100) {
    return this.state.audit_events
      .filter((event) => event.target_type === targetType && event.target_id === targetId)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit);
  }

  async listOfficePackages() {
    return [...this.state.office_packages].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async listOfficeEstates() {
    return [...this.state.office_estates].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async listOfficeBuildings() {
    return [...this.state.office_buildings].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async listOfficeHomes() {
    return [...this.state.office_homes].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async listOfficeDevices() {
    return [...this.state.office_devices].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  async listOfficeWallets() {
    return [...this.state.office_wallets].sort((a, b) => String(a.label).localeCompare(String(b.label)));
  }

  async listOfficeAnalytics() {
    return [...this.state.office_analytics].sort((a, b) => String(a.label).localeCompare(String(b.label)));
  }

  async listOfficeSupportMappings() {
    return [...this.state.office_support_mappings].sort((a, b) =>
      String(b.updated_at || "").localeCompare(String(a.updated_at || ""))
    );
  }

  async listOfficeDocuments() {
    return [...this.state.office_documents].sort((a, b) =>
      String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))
    );
  }

  async getOfficeDocumentById(id) {
    return this.state.office_documents.find((doc) => doc.id === id) || null;
  }

  async createOfficeFile(input) {
    const file = {
      id: input.id,
      storage_driver: input.storage_driver || "local",
      storage_key: input.storage_key || input.filename || "",
      filename: input.filename || "",
      mime_type: input.mime_type || "application/octet-stream",
      size: Number(input.size || 0),
      purpose: input.purpose || "document",
      resource_type: input.resource_type || "",
      resource_id: input.resource_id || "",
      url: input.url || "",
      metadata: input.metadata || {},
      created_at: input.created_at || this.nowIso(),
    };
    this.state.office_files.push(file);
    await this.persist();
    return file;
  }

  async listOfficeFiles(limit = 200) {
    return [...(this.state.office_files || [])]
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
      .slice(0, limit);
  }

  async updateOfficeAsset(kind, id, patch) {
    const map = {
      estate: "office_estates",
      building: "office_buildings",
      device: "office_devices",
    };
    const stateKey = map[String(kind || "").toLowerCase()];
    if (!stateKey || !id) return null;
    const index = this.state[stateKey].findIndex((item) => String(item.id) === String(id));
    if (index === -1) return null;
    this.state[stateKey][index] = {
      ...this.state[stateKey][index],
      ...patch,
      metadata: {
        ...(this.state[stateKey][index].metadata || {}),
        ...(patch.metadata || {}),
      },
      updated_at: this.nowIso(),
    };
    await this.persist();
    return this.state[stateKey][index];
  }

  async createOfficeDocument(input) {
    const nowIso = this.nowIso();
    const document = {
      id: input.id || crypto.randomUUID(),
      title: input.title,
      document_type: input.document_type || input.type || "document",
      status: input.status || "draft",
      owner: input.owner || "",
      related_type: input.related_type || "",
      related_id: input.related_id || "",
      amount: Number(input.amount || input.value || 0),
      currency: input.currency || "NGN",
      file_url: input.file_url || "",
      html_url: input.html_url || "",
      email_to: input.email_to || "",
      share_token: input.share_token || "",
      folder_id: input.folder_id || null,
      body: input.body || null,
      metadata: input.metadata || {},
      created_at: input.created_at || nowIso,
      updated_at: nowIso,
    };
    this.state.office_documents.push(document);
    await this.persist();
    return document;
  }

  async deleteOfficeDocument(id) {
    const index = this.state.office_documents.findIndex((doc) => doc.id === id);
    if (index === -1) return false;
    this.state.office_documents.splice(index, 1);
    await this.persist();
    return true;
  }

  async deleteOfficeFile(id) {
    const index = this.state.office_files.findIndex((file) => file.id === id);
    if (index === -1) return false;
    // mirror of the database's ON DELETE RESTRICT from the catalogue media tables (db/20261104)
    const catalogue = this.state.catalogue || {};
    if ((catalogue.media || []).some((m) => m.office_file_id === id) || (catalogue.media_derivatives || []).some((d) => d.office_file_id === id)) {
      const error = new Error("office file is referenced by catalogue media");
      error.statusCode = 409;
      throw error;
    }
    this.state.office_files.splice(index, 1);
    await this.persist();
    return true;
  }

  async listOfficeFilesByResource(resourceType, resourceId) {
    return this.state.office_files.filter((f) => f.resource_type === resourceType && f.resource_id === resourceId);
  }

  async listOfficeFilesByResourceType(resourceType) {
    return this.state.office_files.filter((f) => f.resource_type === resourceType).map((f) => ({ size: f.size }));
  }

  async getOfficeFileByFilename(filename) {
    return (this.state.office_files || []).find((file) => file.filename === filename) || null;
  }

  async listOfficeDocumentFolders() {
    return [...this.state.office_document_folders].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  }

  async createOfficeDocumentFolder(input) {
    const nowIso = this.nowIso();
    const folder = {
      id: input.id || crypto.randomUUID(),
      name: input.name,
      created_by: input.created_by || "",
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.state.office_document_folders.push(folder);
    await this.persist();
    return folder;
  }

  async getOfficeDocumentFolderById(id) {
    return this.state.office_document_folders.find((folder) => folder.id === id) || null;
  }

  async renameOfficeDocumentFolder(id, name) {
    const folder = this.state.office_document_folders.find((f) => f.id === id);
    if (!folder) return null;
    folder.name = name;
    folder.updated_at = this.nowIso();
    await this.persist();
    return folder;
  }

  async deleteOfficeDocumentFolder(id) {
    const index = this.state.office_document_folders.findIndex((folder) => folder.id === id);
    if (index === -1) return false;
    this.state.office_document_folders.splice(index, 1);
    await this.persist();
    return true;
  }

  async getLetterheadConfig() {
    return this.state.office_letterhead_config;
  }

  async upsertLetterheadConfig(patch) {
    const nowIso = this.nowIso();
    this.state.office_letterhead_config = {
      ...(this.state.office_letterhead_config || {}),
      id: "default",
      ...patch,
      updated_at: nowIso,
    };
    await this.persist();
    return this.state.office_letterhead_config;
  }

  async upsertOfficeCollections(input) {
    const collections = input || {};
    const collectionMap = {
      packages: "office_packages",
      estates: "office_estates",
      buildings: "office_buildings",
      homes: "office_homes",
      devices: "office_devices",
      wallets: "office_wallets",
      analytics: "office_analytics",
      documents: "office_documents",
      support_mappings: "office_support_mappings",
    };

    Object.entries(collectionMap).forEach(([key, stateKey]) => {
      const rows = Array.isArray(collections[key]) ? collections[key] : null;
      if (!rows) return;
      const existing = Array.isArray(this.state[stateKey]) ? this.state[stateKey] : [];
      const merged = new Map(existing.map((item) => [String(item.id), item]));
      rows.forEach((row) => {
        if (!row || !row.id) return;
        merged.set(String(row.id), {
          ...(merged.get(String(row.id)) || {}),
          ...row,
          updated_at: row.updated_at || this.nowIso(),
        });
      });
      this.state[stateKey] = Array.from(merged.values());
    });

    await this.persist();
    return this.getOfficeSnapshot();
  }

  async getOfficeSnapshot() {
    const [report, leads, notifications, adminUsers, audit, traces] = await Promise.all([
      this.getReportingSummary(),
      this.listLeads(),
      this.listNotifications(500),
      this.listAdminUsers(),
      this.listAuditEvents(200),
      this.listTraces(200),
    ]);
    return buildOfficeSnapshot({
      packages: this.state.office_packages,
      estates: this.state.office_estates,
      buildings: this.state.office_buildings,
      homes: this.state.office_homes,
      devices: this.state.office_devices,
      wallets: this.state.office_wallets,
      analytics: this.state.office_analytics,
      documents: this.state.office_documents,
      support_mappings: this.state.office_support_mappings,
      leads,
      report,
      notifications,
      adminUsers,
      audit,
      traces,
    });
  }

  async getReportingSummary() {
    const leads = await this.listLeads();
    const demos = this.state.demos;
    const notifications = this.state.notifications;
    const totalLeads = leads.length || 1;
    const salesReady = leads.filter((lead) => ["sales", "booked", "closed"].includes(lead.status)).length;
    const scoredLeads = leads.filter((lead) => Number.isFinite(Number(lead.score)) && Number(lead.score) > 0);
    const hotLeads = leads.filter((lead) => Number(lead.score || 0) >= 70).length;
    const upcomingDemos = demos
      .filter((demo) => demo.scheduled_for)
      .sort((a, b) => String(a.scheduled_for).localeCompare(String(b.scheduled_for)))
      .slice(0, 5);

    return {
      totals: {
        leads: leads.length,
        demos: demos.length,
        escalations: notifications.filter((item) => item.type === "founder_escalation").length,
        sales_handoff_conversion_pct: Math.round((salesReady / totalLeads) * 100),
        hot_leads: hotLeads,
        average_score: scoredLeads.length
          ? Math.round(
              scoredLeads.reduce((sum, lead) => sum + Number(lead.score || 0), 0) /
                scoredLeads.length
            )
          : 0,
      },
      by_source: leads.reduce((acc, lead) => {
        const key = lead.source || "unknown";
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      by_status: leads.reduce((acc, lead) => {
        const key = lead.status || "new";
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      by_owner: leads.reduce((acc, lead) => {
        const key = lead.owner || "unassigned";
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      by_commercial_stage: leads.reduce((acc, lead) => {
        const key = lead.stage || lead.commercial_stage || "unassigned";
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      demos_booked: demos.filter((demo) => ["requested", "pending", "confirmed"].includes(demo.status)).length,
      demos_confirmed: demos.filter((demo) => demo.status === "confirmed").length,
      upcoming_demos: upcomingDemos,
      proposals_total: this.state.proposals.length,
      proposals_sent: this.state.proposals.filter((item) => ["sent", "accepted"].includes(item.status)).length,
      deals_won: leads.filter((lead) => (lead.stage || lead.commercial_stage) === "won").length,
      deals_lost: leads.filter((lead) => (lead.stage || lead.commercial_stage) === "lost").length,
    };
  }

  async stats() {
    return {
      leads: this.state.leads.length,
      conversations: this.state.conversations.length,
      demos: this.state.demos.length,
      proposals: this.state.proposals.length,
      notifications: this.state.notifications.length,
      traces: this.state.traces.length,
      admin_users: this.state.admin_users.length,
      audit_events: this.state.audit_events.length,
      estates: this.state.office_estates.length,
      packages: this.state.office_packages.length,
      buildings: this.state.office_buildings.length,
      homes: this.state.office_homes.length,
      devices: this.state.office_devices.length,
      wallets: this.state.office_wallets.length,
      analytics: this.state.office_analytics.length,
      support_mappings: this.state.office_support_mappings.length,
    };
  }
}

module.exports = {
  FileLeadAgentsStore,
};
