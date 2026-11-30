const axios = require("axios");
const crypto = require("crypto");
const { normalizeEmail, normalizeLeadInput, normalizeLeadPatch, normalizeText } = require("./normalize-lead");
const { buildDeploymentFromLead, normalizePartner } = require("./commercial-ops");
const { buildOfficeSnapshot, createOfficeSeedData } = require("./office-data");

class SupabaseLeadAgentsStore {
  constructor({ url, serviceRoleKey, requestTimeoutMs }) {
    this.url = String(url || "").replace(/\/$/, "");
    this.requestTimeoutMs = requestTimeoutMs;
    this.client = axios.create({
      baseURL: `${this.url}/rest/v1`,
      timeout: requestTimeoutMs,
      headers: {
        apikey: serviceRoleKey,
        authorization: `Bearer ${serviceRoleKey}`,
        "content-type": "application/json",
      },
    });
  }

  async init() {}

  selectHeaders() {
    return {
      Prefer: "return=representation",
    };
  }

  async safeGet(pathname) {
    try {
      const response = await this.client.get(pathname);
      return Array.isArray(response.data) ? response.data : [];
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404 || status === 406) {
        return [];
      }
      throw error;
    }
  }

  async upsertRows(tableName, rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return [];
    }
    const response = await this.client.post(`/${tableName}`, rows, {
      headers: {
        ...this.selectHeaders(),
        Prefer: "resolution=merge-duplicates,return=representation",
      },
    });
    return Array.isArray(response.data) ? response.data : [];
  }

  normalizeLead(row) {
    if (!row) return null;
    const { meta_social_asset_id, meta_social_sender_id, meta_social_last_inbound_at, meta_social_opted_out, ...visible } = row;
    return {
      ...visible,
      name: row.name || "",
      company: row.company || "",
      role: row.role || "",
      email: row.email || "",
      phone: row.phone || "",
      whatsapp_phone: row.whatsapp_phone || "",
      primary_channel: row.primary_channel || "",
      channel_last_seen_at: row.channel_last_seen_at || "",
      location: row.location || "",
      unit_count:
        row.unit_count === undefined || row.unit_count === null ? null : Number(row.unit_count),
      project_type: row.project_type || "",
      property_type: row.property_type || row.project_type || "",
      source_channel: row.source_channel || row.primary_channel || row.source || "",
      business_unit: row.business_unit ?? null,
      inquiry_type: row.inquiry_type ?? null,
      city: row.city || "",
      country: row.country || "",
      property_size: row.property_size || "",
      number_of_units:
        row.number_of_units === undefined || row.number_of_units === null ? null : Number(row.number_of_units),
      pain_points: row.pain_points || "",
      budget_range: row.budget_range || "",
      timeline: row.timeline || "",
      decision_maker_status: row.decision_maker_status || "",
      interest_package: row.interest_package || "",
      lead_score: row.lead_score === undefined || row.lead_score === null ? Number(row.score || 0) : Number(row.lead_score),
      qualification_status: row.qualification_status || "",
      stage: row.stage || row.commercial_stage || row.status || "new",
      next_action_at: row.next_action_at || null,
      last_contact_at: row.last_contact_at || null,
      notes: row.notes || "",
      summary: row.summary || "",
      next_action: row.next_action || "",
      commercial_stage: row.commercial_stage || "",
      lost_reason: row.lost_reason || "",
    };
  }

  async appendTimelineEvent(input) {
    const response = await this.client.post(
      "/timeline_events",
      {
        lead_id: input.lead_id,
        event_type: input.event_type,
        actor: input.actor || "",
        title: input.title || "",
        body: input.body || "",
        metadata: input.metadata || {},
      },
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0];
  }

  async createLead(input) {
    const payload = {
      ...normalizeLeadInput(input, input.source),
      score: Number.isFinite(Number(input.score)) ? Number(input.score) : 0,
      status: normalizeText(input.status) || "new",
      owner: normalizeText(input.owner) || "marketing_agent",
    };

    const response = await this.client.post("/leads", payload, {
      headers: this.selectHeaders(),
    });
    const lead = this.normalizeLead(response.data[0]);
    await this.appendTimelineEvent({
      lead_id: lead.id,
      event_type: "lead_created",
      actor: lead.owner,
      title: "Lead created",
      body: lead.summary || "New lead record created.",
      metadata: {
        source: lead.source,
        primary_channel: lead.primary_channel || "",
      },
    });
    return lead;
  }

  async updateLead(leadId, patch) {
    const payload = Object.fromEntries(
      Object.entries(normalizeLeadPatch(patch)).filter(([, value]) => value !== undefined)
    );

    const response = await this.client.patch(`/leads?id=eq.${leadId}`, payload, {
      headers: this.selectHeaders(),
    });

    const lead = this.normalizeLead(response.data[0] || null);
    if (lead) {
      await this.appendTimelineEvent({
        lead_id: leadId,
        event_type: "lead_updated",
        actor: payload.owner || lead.owner || "",
        title: "Lead updated",
        body: payload.summary || payload.next_action || "Lead fields updated.",
        metadata: payload,
      });
    }
    return lead;
  }

  async getLead(leadId) {
    const response = await this.client.get(`/leads?id=eq.${leadId}&limit=1`);
    return this.normalizeLead(response.data[0] || null);
  }

  async findLeadByPhone(phone) {
    const normalized = normalizeText(phone);
    if (!normalized) return null;
    const response = await this.client.get(
      `/leads?or=(phone.eq.${encodeURIComponent(normalized)},whatsapp_phone.eq.${encodeURIComponent(normalized)})&limit=1`
    );
    return this.normalizeLead(response.data[0] || null);
  }

  async findLeadByEmail(email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return null;
    const response = await this.client.get(
      `/leads?email=eq.${encodeURIComponent(normalized)}&limit=1`
    );
    return this.normalizeLead(response.data[0] || null);
  }

  async listLeads() {
    const response = await this.client.get("/leads?order=updated_at.desc");
    return response.data.map((row) => this.normalizeLead(row));
  }

  // Content → Posts & Comments: one atomic, idempotent RPC per webhook event (db/20261114_meta_social_posts_comments.sql).
  async recordSocialCommentEvent({ channel, asset, post, comment, parent, verb, eventKey, occurredAt, author, authorLabel, authorIsPage, body }) {
    const response = await this.client.post("/rpc/office_record_social_comment_event", {
      p_channel: channel, p_asset: asset, p_post: post, p_comment: comment, p_parent: parent || null, p_verb: verb, p_event_key: eventKey,
      p_provider_time: occurredAt, p_author: author || null, p_author_label: authorLabel || null, p_author_is_page: Boolean(authorIsPage), p_body: body ?? null,
    });
    return response.data;
  }

  async upsertSocialPostSnapshot({ channel, asset, providerPostId, status, error, caption, permalink, mediaType, previewUrl, publishedAt, providerUpdatedAt }) {
    const response = await this.client.post("/rpc/office_upsert_social_post_snapshot", {
      p_channel: channel, p_asset: asset, p_post: providerPostId, p_status: status, p_error: error || null, p_caption: caption ?? null,
      p_permalink: permalink || null, p_media_type: mediaType || null, p_preview: previewUrl || null, p_published: publishedAt || null, p_updated: providerUpdatedAt || null,
    });
    return response.data;
  }

  // C3 moderation ledger (db/20261116_meta_social_comment_moderation.sql).
  async claimCommentModeration({ commentId, action, actorId, actorEmail, requestId, reason }) {
    const response = await this.client.post("/rpc/office_claim_comment_moderation", { p_comment: commentId, p_action: action, p_actor_id: actorId, p_actor_email: actorEmail, p_request: requestId, p_reason: reason });
    return response.data;
  }

  async markCommentModerationDispatched(id) {
    const response = await this.client.post("/rpc/office_mark_comment_moderation_dispatched", { p_id: id });
    return response.data === true;
  }

  async settleCommentModeration({ actionId, status, observed, code, failure, resolvedBy }) {
    const response = await this.client.post("/rpc/office_settle_comment_moderation", { p_id: actionId, p_status: status, p_observed: observed || null, p_code: code ?? null, p_failure: failure || null, p_resolved_by: resolvedBy || null });
    return response.data;
  }

  async getCommentModerationAction(id) {
    const response = await this.client.get(`/office_social_comment_actions?id=eq.${encodeURIComponent(id)}&limit=1`);
    if (!Array.isArray(response.data)) throw new Error("moderation_actions_unreadable");
    return response.data[0] || null;
  }

  async listCommentModerationActions(commentIds) {
    if (!commentIds.length) return [];
    const response = await this.client.get(`/office_social_comment_actions?comment_id=in.(${commentIds.map(encodeURIComponent).join(",")})&order=created_at.desc`);
    if (!Array.isArray(response.data)) throw new Error("moderation_actions_unreadable");
    return response.data;
  }

  // The Content social tables (db/20261114+) may not be installed yet. A missing table is "setup pending", not a failure: it is
  // remembered for a minute so Content page views neither re-query nor re-log it, and any other error still surfaces.
  socialSetupPending(error) {
    const data = error?.response?.data || {};
    const missing = error?.response?.status === 404 || ["PGRST205", "PGRST200", "42P01"].includes(data.code);
    if (!missing) return null;
    this.socialTablesMissingAt = Date.now();
    const pending = new Error("social_setup_pending");
    pending.code = "social_setup_pending";
    return pending;
  }

  assertSocialTablesMaybePresent() {
    if (this.socialTablesMissingAt && Date.now() - this.socialTablesMissingAt < 60000) {
      const pending = new Error("social_setup_pending");
      pending.code = "social_setup_pending";
      throw pending;
    }
  }

  async listSocialPosts({ limit = 50 } = {}) {
    this.assertSocialTablesMaybePresent();
    let response;
    try {
      response = await this.client.get(`/office_social_posts?select=*,comments:office_social_comments(visibility,deleted_at)&order=last_comment_at.desc.nullslast&limit=${Math.min(Math.max(Number(limit) || 50, 1), 200)}`);
    } catch (error) {
      throw this.socialSetupPending(error) || error;
    }
    if (!Array.isArray(response.data)) throw new Error("social_posts_unreadable");
    this.socialTablesMissingAt = 0;
    return response.data;
  }

  async getSocialPost(id) {
    this.assertSocialTablesMaybePresent();
    let posts;
    try {
      posts = await this.client.get(`/office_social_posts?id=eq.${encodeURIComponent(id)}&limit=1`);
    } catch (error) {
      throw this.socialSetupPending(error) || error;
    }
    if (!Array.isArray(posts.data)) throw new Error("social_posts_unreadable");
    if (!posts.data[0]) return null;
    const comments = await this.client.get(`/office_social_comments?post_id=eq.${encodeURIComponent(id)}&order=provider_created_at.asc.nullslast,first_seen_at.asc`);
    if (!Array.isArray(comments.data)) throw new Error("social_comments_unreadable");
    return { post: posts.data[0], comments: comments.data };
  }

  async recordMetaSocialMessage({ channel, senderKey, eventKey, text, occurredAt, asset, sender, optedOut }) {
    const response = await this.client.post("/rpc/office_record_meta_social_reply_target", {
      p_channel: channel, p_sender_key: senderKey, p_event_key: eventKey, p_text: text, p_occurred_at: occurredAt,
      p_asset: asset, p_sender: sender, p_opted_out: optedOut,
    });
    return response.data;
  }

  async recordMetaSocialReceipt({ channel, binding, mid, state }) {
    const response = await this.client.post("/rpc/office_record_meta_social_receipt", {
      p_channel: channel, p_binding: binding, p_mid: mid, p_state: state,
    });
    return response.data === true;
  }

  async getMetaSocialReplyLead(id) {
    const response = await this.client.get(`/leads?id=eq.${encodeURIComponent(id)}&limit=1&select=id,idempotency_key,source_channel,contactability_status,meta_social_asset_id,meta_social_sender_id,meta_social_last_inbound_at,meta_social_opted_out`);
    return response.data?.[0] || null;
  }

  async findMetaSocialAiLead(senderKey) {
    const response = await this.client.get(`/leads?idempotency_key=eq.${encodeURIComponent(senderKey)}&select=id,idempotency_key,source_channel,contactability_status,meta_social_asset_id,meta_social_sender_id,meta_social_last_inbound_at,meta_social_opted_out&limit=1`);
    return response.data?.[0] || null;
  }

  async getSocialAiThread(leadId, channel) {
    const query = new URLSearchParams({ lead_id: `eq.${leadId}`, event_type: "eq.oyi_core_social_turn",
      "metadata->>channel": `eq.${channel}`, select: "metadata", order: "created_at.desc,id.desc", limit: "1" });
    const response = await this.client.get(`/timeline_events?${query}`);
    if (!Array.isArray(response.data)) throw new Error("social_ai_thread_unreadable");
    return response.data[0]?.metadata?.oyi_thread_id || "";
  }

  async getMetaSocialAiContext(leadId, channel, limit = 201) {
    const query = new URLSearchParams({
      lead_id: `eq.${leadId}`, channel: `eq.${channel}`, message_role: "in.(user,assistant)",
      select: "id,channel,correlation_id,external_message_id,agent_name,message_role,content,created_at",
      order: "created_at.desc,id.desc", limit: String(limit),
    });
    const response = await this.client.get(`/conversations?${query}`);
    if (!Array.isArray(response.data)) throw new Error("social_ai_context_unreadable");
    return response.data.reverse();
  }

  async getWhatsAppAiContext(leadId, limit = 201) {
    const cap = Math.min(Math.max(Number(limit) || 201, 1), 201);
    const queries = [
      `/inbound_events?channel=eq.whatsapp&event_type=eq.message&lead_id=eq.${encodeURIComponent(leadId)}&select=id,channel,event_type,lead_id,external_event_id,payload,created_at&order=created_at.desc,id.desc&limit=${cap}`,
      `/crm_activities?lead_id=eq.${encodeURIComponent(leadId)}&activity_type=eq.whatsapp_message&select=id,lead_id,activity_type,body,occurred_at,created_at,metadata&order=occurred_at.desc,id.desc&limit=${cap}`,
      `/whatsapp_manual_sends?lead_id=eq.${encodeURIComponent(leadId)}&channel=eq.whatsapp&select=id,lead_id,channel,actor_email,body,recipient,provider_message_id,status,created_at&order=created_at.desc,id.desc&limit=${cap}`,
      `/timeline_events?lead_id=eq.${encodeURIComponent(leadId)}&event_type=in.(oyi_core_whatsapp_turn,oyi_core_whatsapp_unavailable)&select=id,lead_id,event_type,body,created_at,metadata&order=created_at.desc,id.desc&limit=${cap}`,
    ];
    const [inbound, activities, manualSends, aiTurns] = await Promise.all(queries.map((path) => this.client.get(path)));
    for (const response of [inbound, activities, manualSends, aiTurns]) {
      if (!Array.isArray(response.data)) throw new Error("whatsapp_ai_context_unreadable");
    }
    return {
      inboundEvents: inbound.data.reverse(), activities: activities.data.reverse(),
      manualSends: manualSends.data.reverse(), aiTurns: aiTurns.data.reverse(),
    };
  }

  async findMetaSocialSend(leadId, channel, actorEmail, requestId) {
    const query = new URLSearchParams({ lead_id: `eq.${leadId}`, channel: `eq.${channel}`,
      actor_email: `eq.${actorEmail}`, client_request_id: `eq.${requestId}`, limit: "1" });
    const response = await this.client.get(`/whatsapp_manual_sends?${query}`);
    if (!Array.isArray(response.data)) throw new Error("social_attempt_unreadable");
    return response.data[0] || null;
  }

  async acceptMetaSocialSend(send, outcome) {
    const response = await this.client.post("/rpc/office_accept_meta_social_send", {
      p_send: send.id, p_channel: send.channel, p_binding: send.recipient,
      p_mid: outcome.provider_message_id, p_code: outcome.provider_response_code,
    });
    return response.data === true;
  }

  async appendConversation(input) {
    // correlation_id (the manual-send id) is unique in the database; a repeated persistence attempt returns the existing row instead of creating a second one.
    if (input.correlation_id) {
      const existing = await this.client.get(`/conversations?correlation_id=eq.${encodeURIComponent(input.correlation_id)}&limit=1`);
      if (Array.isArray(existing.data) && existing.data[0]) return existing.data[0];
    }
    let response;
    try {
      response = await this.client.post(
        "/conversations",
        {
          lead_id: input.lead_id,
          agent_name: input.agent_name,
          message_role: input.message_role,
          channel: input.channel || "website",
          external_message_id: input.external_message_id || null,
          parent_external_message_id: input.parent_external_message_id || null,
          content: input.content,
          ...(input.channel === "email" && input.created_at ? { created_at: input.created_at } : {}),
          ...(input.correlation_id ? { correlation_id: input.correlation_id } : {}),
        },
        {
          headers: this.selectHeaders(),
        }
      );
    } catch (error) {
      if (input.correlation_id && error?.response?.status === 409) {
        const raced = await this.client.get(`/conversations?correlation_id=eq.${encodeURIComponent(input.correlation_id)}&limit=1`);
        if (Array.isArray(raced.data) && raced.data[0]) return raced.data[0];
      }
      if (input.channel === "email" && input.external_message_id && error?.response?.data?.code === "23505") {
        const raced = await this.client.get(`/conversations?channel=eq.email&external_message_id=eq.${encodeURIComponent(input.external_message_id)}&limit=1`);
        if (Array.isArray(raced.data) && raced.data[0]) return raced.data[0];
      }
      throw error;
    }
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
    return response.data[0];
  }

  async listConversationsForLead(leadId, limit = 50) {
    const response = await this.client.get(
      `/conversations?lead_id=eq.${leadId}&order=created_at.asc&limit=${limit}`
    );
    return response.data;
  }

  async findEmailConversationByMessageId(messageId) {
    const response = await this.client.get(`/conversations?channel=eq.email&external_message_id=eq.${encodeURIComponent(messageId)}&limit=2`);
    if (!Array.isArray(response.data)) throw new Error("email_thread_lookup_unreadable");
    return response.data.length === 1 ? response.data[0] : response.data.length > 1 ? { ambiguous: true } : null;
  }

  async createDemo(input) {
    const response = await this.client.post(
      "/demos",
      {
        lead_id: input.lead_id,
        scheduled_for: input.scheduled_for || null,
        status: input.status || "pending",
        notes: input.notes || "",
      },
      {
        headers: this.selectHeaders(),
      }
    );
    await this.appendTimelineEvent({
      lead_id: input.lead_id,
      event_type: "building_review_scheduled",
      actor: "system",
      title: "Building review scheduled",
      body: input.notes || "Building review record created.",
      metadata: response.data[0],
    });
    return response.data[0];
  }

  // Oyi Runtime Contract, Domain 3 (Task) — durable link between an
  // Office-owned record and the ochiga_workflows row it was projected
  // into on Backend. See db/lead-agents-schema.sql for the table and
  // src/lead-agents/workflow-bridge.js for the caller.
  async getWorkflowLink(recordType, recordId) {
    const response = await this.client.get(
      `/ochiga_workflow_links?record_type=eq.${encodeURIComponent(recordType)}&record_id=eq.${encodeURIComponent(recordId)}&limit=1`,
      { headers: this.selectHeaders() }
    );
    return response.data?.[0] || null;
  }

  async saveWorkflowLink(recordType, recordId, workflowId) {
    const existing = await this.getWorkflowLink(recordType, recordId);
    if (existing) return existing;
    const response = await this.client.post(
      "/ochiga_workflow_links",
      { record_type: recordType, record_id: recordId, workflow_id: workflowId },
      { headers: this.selectHeaders() }
    );
    return response.data[0];
  }

  async listDemosForLead(leadId) {
    const response = await this.client.get(
      `/demos?lead_id=eq.${leadId}&order=created_at.desc`
    );
    return response.data;
  }

  async listDemos() {
    const [demos, leads] = await Promise.all([
      this.client.get("/demos?order=created_at.desc"),
      this.listLeads(),
    ]);
    return demos.data.map((demo) => ({
      ...demo,
      lead: leads.find((lead) => lead.id === demo.lead_id) || null,
    }));
  }

  async createProposal(input) {
    const response = await this.client.post(
      "/proposals",
      {
        lead_id: input.lead_id,
        // Wave 8 Slice 4 prerequisite -- explicit only, never inferred
        // from lead_id (a lead can have several simultaneous
        // Opportunities; guessing among them would be dishonest). NULL
        // is the correct, honest value when the caller doesn't know
        // which Opportunity this proposal concerns.
        opportunity_id: input.opportunity_id || null,
        title: input.title,
        tier_name: input.tier_name || "",
        unit_count: input.unit_count === undefined ? null : input.unit_count,
        monthly_price: input.monthly_price === undefined ? null : input.monthly_price,
        currency: input.currency || "NGN",
        status: input.status || "draft",
        body: input.body,
        metadata: input.metadata || {},
      },
      {
        headers: this.selectHeaders(),
      }
    );
    const proposal = response.data[0];
    await this.appendTimelineEvent({
      lead_id: input.lead_id,
      event_type: "proposal_created",
      actor: input.actor || "system",
      title: "Proposal created",
      body: proposal.title,
      metadata: proposal,
    });
    return proposal;
  }

  async listProposalsForLead(leadId) {
    const response = await this.client.get(`/proposals?lead_id=eq.${leadId}&order=created_at.desc`);
    return response.data;
  }

  async listProposals() {
    const [proposals, leads] = await Promise.all([
      this.client.get("/proposals?order=created_at.desc"),
      this.listLeads(),
    ]);
    return proposals.data.map((proposal) => ({
      ...proposal,
      lead: leads.find((lead) => lead.id === proposal.lead_id) || null,
    }));
  }

  async getProposal(proposalId) {
    const response = await this.client.get(`/proposals?id=eq.${proposalId}&limit=1`);
    return response.data[0] || null;
  }

  async updateProposal(proposalId, patch) {
    const response = await this.client.patch(`/proposals?id=eq.${proposalId}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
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
    return this.safeGet("/partners?order=updated_at.desc");
  }

  async createPartner(input) {
    const response = await this.client.post("/partners", normalizePartner(input), {
      headers: this.selectHeaders(),
    });
    return response.data[0];
  }

  async listDeploymentProjects() {
    return this.safeGet("/deployment_projects?order=updated_at.desc");
  }

  async createDeploymentProject(input) {
    const lead = input.lead_id ? await this.getLead(input.lead_id) : null;
    const response = await this.client.post(
      "/deployment_projects",
      buildDeploymentFromLead(lead || {}, input),
      { headers: this.selectHeaders() }
    );
    const project = response.data[0];
    if (project?.lead_id) {
      await this.appendTimelineEvent({
        lead_id: project.lead_id,
        event_type: "deployment_project_created",
        actor: input.actor || "office",
        title: "Deployment project created",
        body: project.property_name || project.customer_name || "Deployment project created.",
        metadata: project,
      });
    }
    return project;
  }

  async createFacilityWorkspace(input) {
    const lead = input.lead_id ? await this.getLead(input.lead_id) : null;
    const payload = {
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
    };
    const response = await this.client.post("/facility_workspaces", payload, {
      headers: this.selectHeaders(),
    });
    const workspace = response.data[0];
    if (workspace?.lead_id) {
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
    return workspace;
  }

  async listFacilityWorkspaces() {
    return this.safeGet("/facility_workspaces?order=created_at.desc");
  }

  // Office->Facility provisioning lifecycle -- Portfolio detail needs the
  // linked workspace's status/checklist/activation state alongside the
  // live Backend projection (requirement #14's resend/revoke/status UI).
  async listFacilityWorkspacesByPortfolioIds(portfolioIds) {
    const ids = (portfolioIds || []).map((id) => String(id)).filter(Boolean);
    if (!ids.length) return [];
    const inList = ids.map((id) => `"${id}"`).join(",");
    return this.safeGet(`/facility_workspaces?portfolio_id=in.(${inList})`);
  }

  async updateFacilityWorkspace(workspaceId, patch) {
    const payload = Object.fromEntries(
      Object.entries(patch || {}).filter(([, value]) => value !== undefined)
    );
    const response = await this.client.patch(`/facility_workspaces?id=eq.${workspaceId}`, payload, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  // Governed Portfolio delete -- removes Office's own bookkeeping row for
  // an abandoned/failed provisioning attempt. Never called until Backend
  // has already confirmed (or the attempt never reached Backend at all)
  // that no real Facility operational state exists.
  async deleteFacilityWorkspace(workspaceId) {
    await this.client.delete(`/facility_workspaces?id=eq.${workspaceId}`);
    return true;
  }

  // ---- Manual WhatsApp sends: durable intent / outcome ledger (see db/20261017_whatsapp_manual_sends.sql) ----
  async claimManualSend(input) {
    const key = `lead_id=eq.${encodeURIComponent(input.lead_id)}&actor_email=eq.${encodeURIComponent(input.actor_email)}&client_request_id=eq.${encodeURIComponent(input.client_request_id)}`;
    let inserted;
    try {
      inserted = await this.client.post(
        "/whatsapp_manual_sends?on_conflict=lead_id,actor_email,client_request_id",
        { lead_id: input.lead_id, actor_email: input.actor_email, client_request_id: input.client_request_id, channel: input.channel || "whatsapp", recipient: input.recipient, body: input.body, body_hash: input.body_hash },
        { headers: { ...this.selectHeaders(), Prefer: "resolution=ignore-duplicates,return=representation" } }
      );
    } catch (error) {
      if (!["facebook", "instagram"].includes(input.channel) || error?.response?.data?.code !== "23505") throw error;
      const current = await this.client.get(`/whatsapp_manual_sends?${key}&limit=1`);
      if (current.data?.[0]) return { claimed: false, record: current.data[0] };
      return { blocked: true };
    }
    if (!Array.isArray(inserted.data)) throw new Error("manual_send_claim_malformed");
    if (inserted.data.length === 1) return { claimed: true, record: inserted.data[0] };
    const current = await this.client.get(`/whatsapp_manual_sends?${key}&limit=1`);
    if (!Array.isArray(current.data) || !current.data[0]) throw new Error("manual_send_claim_unreadable");
    return { claimed: false, record: current.data[0] };
  }

  async getManualSend(id) {
    const response = await this.client.get(`/whatsapp_manual_sends?id=eq.${encodeURIComponent(id)}&limit=1`);
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async transitionMetaSocialOwnership({ leadId, channel, action, actorId, actorEmail, requestId }) {
    const response = await this.client.post("/rpc/office_transition_meta_social_ownership", {
      p_lead: leadId, p_channel: channel, p_action: action,
      p_actor_id: actorId, p_actor_email: actorEmail, p_request_id: requestId,
    });
    if (!response.data || typeof response.data.outcome !== "string") throw new Error("social_ownership_transition_malformed");
    return response.data;
  }

  async fenceMetaSocialDispatch(id, channel, senderKey, actorEmail, autonomous) {
    let response;
    try {
      response = await this.client.post("/rpc/office_fence_meta_social_dispatch", {
        p_send: id, p_channel: channel, p_sender_key: senderKey, p_actor_email: actorEmail,
        ...(autonomous ? { p_ai_revision: autonomous.revision, p_ai_event: autonomous.eventKey } : {}),
      });
    } catch (error) {
      if (error?.response?.data?.message === "social_ai_setting_off") return "social_ai_state_changed";
      throw error;
    }
    if (!["acquired", "social_dispatch_claim_lost", "social_recipient_unverified", "social_opted_out",
      "social_window_closed", "social_claim_expired", "social_takeover_required", "social_takeover_owner_required",
      "social_ai_state_changed"].includes(response.data)) throw new Error("invalid_dispatch_fence_response");
    return response.data;
  }

  async expireMetaSocialClaim(id, channel, dispatched) {
    const response = await this.client.patch(
      `/whatsapp_manual_sends?id=eq.${encodeURIComponent(id)}&channel=eq.${encodeURIComponent(channel)}&status=eq.pending&social_dispatch_at=${dispatched ? "not.is.null" : "is.null"}`,
      { status: dispatched ? "outcome_unknown" : "not_sent", failure_reason: dispatched ? "no_provider_outcome_recorded" : "social_claim_expired", updated_at: new Date().toISOString() },
      { headers: this.selectHeaders() }
    );
    return response.data?.[0] || null;
  }

  async updateManualSend(id, patch, expectedStatus) {
    const body = { updated_at: new Date().toISOString() };
    for (const field of ["status", "provider_message_id", "provider_response_code", "failure_reason", "conversation_id", "conversation_recorded_at", "resolved_by", "resolved_at", "resolution_note"]) if (patch[field] !== undefined) body[field] = patch[field];
    const response = await this.client.patch(`/whatsapp_manual_sends?id=eq.${encodeURIComponent(id)}${expectedStatus ? `&status=eq.${encodeURIComponent(expectedStatus)}` : ""}`, body, { headers: this.selectHeaders() });
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async listManualSendsForLead(leadId, limit = 200) {
    const response = await this.client.get(`/whatsapp_manual_sends?lead_id=eq.${encodeURIComponent(leadId)}&order=created_at.asc&limit=${Math.min(Math.max(Number(limit) || 200, 1), 500)}`);
    return response.data;
  }

  async listSocialManualSends(leadId, channel, { unresolved = false, repair = false, limit = 200, offset = 0 } = {}) {
    const filter = unresolved ? "&status=in.(pending,outcome_unknown)"
      : repair ? "&status=eq.provider_accepted&conversation_recorded_at=is.null" : "";
    const response = await this.client.get(`/whatsapp_manual_sends?lead_id=eq.${encodeURIComponent(leadId)}&channel=eq.${encodeURIComponent(channel)}&order=created_at.desc,id.desc&limit=${limit}&offset=${offset}${filter}`);
    if (!Array.isArray(response.data)) throw new Error("social_send_ledger_unreadable");
    return response.data;
  }

  // ---- Communication delivery outbox (see db/20261018_communication_delivery_outbox.sql and communication-outbox.js) ----
  async enqueueCommunicationDelivery(input) {
    const inserted = await this.client.post(
      "/communication_delivery_outbox?on_conflict=delivery_key",
      { delivery_key: input.delivery_key, channel: input.channel || "whatsapp", event_type: input.event_type, provider_message_id: input.provider_message_id, status_value: input.status_value || null, source_event_id: input.source_event_id || null, lead_id: input.lead_id || null, payload: input.payload, mode: input.mode === "replay" ? "replay" : "live" },
      { headers: { ...this.selectHeaders(), Prefer: "resolution=ignore-duplicates,return=representation" } }
    );
    if (!Array.isArray(inserted.data)) throw new Error("outbox_enqueue_malformed");
    if (inserted.data.length === 1) return { created: true, entry: inserted.data[0] };
    const current = await this.client.get(`/communication_delivery_outbox?delivery_key=eq.${encodeURIComponent(input.delivery_key)}&limit=1`);
    if (!Array.isArray(current.data) || !current.data[0]) throw new Error("outbox_enqueue_unreadable");
    return { created: false, entry: current.data[0] };
  }

  async findCommunicationDeliveriesByKeys(keys) {
    const unique = [...new Set(keys || [])];
    const found = [];
    for (let i = 0; i < unique.length; i += 40) {
      const chunk = unique.slice(i, i + 40).map((k) => `"${k.replace(/"/g, "")}"`).join(",");
      const response = await this.client.get(`/communication_delivery_outbox?delivery_key=in.(${encodeURIComponent(chunk)})&select=id,delivery_key,status`);
      found.push(...(response.data || []));
    }
    return found;
  }

  // Compare-and-set lease: the PATCH only matches while `attempts` still has the value that was read, so exactly one concurrent caller wins.
  async leaseCommunicationDelivery(id, { workerId, leaseMs, now }) {
    const nowIso = new Date(now).toISOString();
    const current = await this.client.get(`/communication_delivery_outbox?id=eq.${encodeURIComponent(id)}&limit=1`);
    const row = Array.isArray(current.data) ? current.data[0] : null;
    if (!row || row.status !== "pending" || (row.lease_until && row.lease_until > nowIso)) return null;
    const response = await this.client.patch(
      `/communication_delivery_outbox?id=eq.${encodeURIComponent(id)}&status=eq.pending&attempts=eq.${row.attempts}`,
      { attempts: row.attempts + 1, lease_until: new Date(now + leaseMs).toISOString(), leased_by: workerId, last_attempt_at: nowIso, updated_at: nowIso },
      { headers: this.selectHeaders() }
    );
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async completeCommunicationDelivery(id, patch) {
    const body = { updated_at: new Date().toISOString() };
    for (const field of ["status", "next_attempt_at", "lease_until", "leased_by", "last_error", "last_http_status", "delivered_at", "dead_at"]) if (patch[field] !== undefined) body[field] = patch[field];
    const response = await this.client.patch(`/communication_delivery_outbox?id=eq.${encodeURIComponent(id)}`, body, { headers: this.selectHeaders() });
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async listDueCommunicationDeliveries({ now, limit = 5 }) {
    const nowIso = new Date(now).toISOString();
    const response = await this.client.get(`/communication_delivery_outbox?status=eq.pending&next_attempt_at=lte.${encodeURIComponent(nowIso)}&order=next_attempt_at.asc&limit=${Math.min(Math.max(Number(limit) || 5, 1), 50) * 2}`);
    return (response.data || []).filter((e) => !(e.lease_until && e.lease_until > nowIso)).slice(0, limit);
  }

  async listCommunicationDeliveries({ statuses = ["pending", "dead"], limit = 50 } = {}) {
    const response = await this.client.get(`/communication_delivery_outbox?status=in.(${statuses.join(",")})&order=created_at.desc&limit=${Math.min(Math.max(Number(limit) || 50, 1), 200)}`);
    return response.data || [];
  }

  async communicationDeliverySummary({ now = Date.now() } = {}) {
    const nowIso = new Date(now).toISOString();
    const rows = await this.client.get("/communication_delivery_outbox?select=status,next_attempt_at,lease_until,created_at&limit=5000");
    const all = rows.data || [];
    const pending = all.filter((e) => e.status === "pending");
    return { counts: { pending: pending.length, delivered: all.filter((e) => e.status === "delivered").length, dead: all.filter((e) => e.status === "dead").length }, due_now: pending.filter((e) => e.next_attempt_at <= nowIso && !(e.lease_until && e.lease_until > nowIso)).length, in_flight: pending.filter((e) => e.lease_until && e.lease_until > nowIso).length, oldest_pending_at: pending.map((e) => e.created_at).sort()[0] || null };
  }

  async requeueCommunicationDelivery(id, { mode = "replay", now = Date.now() } = {}) {
    const response = await this.client.patch(
      `/communication_delivery_outbox?id=eq.${encodeURIComponent(id)}&status=neq.delivered`,
      { status: "pending", mode: mode === "live" ? "live" : "replay", next_attempt_at: new Date(now).toISOString(), lease_until: null, leased_by: null, dead_at: null, updated_at: new Date().toISOString() },
      { headers: this.selectHeaders() }
    );
    if (Array.isArray(response.data) && response.data[0]) return response.data[0];
    const current = await this.client.get(`/communication_delivery_outbox?id=eq.${encodeURIComponent(id)}&limit=1`);
    return Array.isArray(current.data) ? current.data[0] || null : null;
  }

  async listInboundEventsForOutbox({ since, limit = 500 }) {
    const response = await this.client.get(`/inbound_events?channel=eq.whatsapp&created_at=gte.${encodeURIComponent(since)}&or=(event_type.eq.message,event_type.like.status:*)&order=created_at.desc&limit=${Math.min(Math.max(Number(limit) || 500, 1), 2000)}`);
    return (response.data || []).reverse();
  }

  async findInboundEventsByExternalId(externalId) {
    const response = await this.client.get(`/inbound_events?channel=eq.whatsapp&external_event_id=eq.${encodeURIComponent(externalId)}&order=created_at.asc&limit=20`);
    return response.data || [];
  }

  // ---- WhatsApp inbound CRM visibility helpers ----
  async findCrmActivityByProviderMessageId(providerMessageId) {
    const id = String(providerMessageId || "");
    if (!id) return null;
    const response = await this.client.get(`/crm_activities?activity_type=eq.whatsapp_message&metadata->>provider_message_id=eq.${encodeURIComponent(id)}&limit=1`);
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async mergeCrmActivityMetadata(activityId, patch) {
    const current = await this.client.get(`/crm_activities?id=eq.${encodeURIComponent(activityId)}&select=metadata&limit=1`);
    const metadata = { ...((Array.isArray(current.data) && current.data[0] && current.data[0].metadata) || {}), ...patch };
    const response = await this.client.patch(`/crm_activities?id=eq.${encodeURIComponent(activityId)}`, { metadata, updated_at: new Date().toISOString() }, { headers: this.selectHeaders() });
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async listInboundMessageEvents({ leadId = "", limit = 500 } = {}) {
    const lead = leadId ? `&lead_id=eq.${encodeURIComponent(leadId)}` : "";
    const response = await this.client.get(`/inbound_events?channel=eq.whatsapp&event_type=eq.message${lead}&order=created_at.desc&limit=${Math.min(Math.max(Number(limit) || 500, 1), 2000)}`);
    return (response.data || []).reverse();
  }

  async listCrmActivitiesForWhatsApp() {
    const response = await this.client.get("/crm_activities?activity_type=eq.whatsapp_message&order=occurred_at.desc&limit=5000");
    return response.data || [];
  }

  // Relationship workspace read helpers (read-only).
  async listLatestConversationsForLeads(leadIds) {
    const ids = [...new Set((leadIds || []).filter(Boolean))];
    const latest = {};
    if (!ids.length) return latest;
    const response = await this.client.get(
      `/conversations?lead_id=in.(${ids.map(encodeURIComponent).join(",")})&order=created_at.desc&limit=${Math.min(ids.length * 4, 1000)}&select=id,lead_id,message_role,channel,content,created_at`
    );
    for (const row of response.data) if (!latest[row.lead_id]) latest[row.lead_id] = row;
    return latest;
  }

  async listLeadChannelStatesForLeads(leadIds, channel = "whatsapp") {
    const ids = [...new Set((leadIds || []).filter(Boolean))];
    if (!ids.length) return [];
    const response = await this.client.get(
      `/lead_channel_states?lead_id=in.(${ids.map(encodeURIComponent).join(",")})${Array.isArray(channel) ? `&channel=in.(${channel.map(encodeURIComponent).join(",")})` : `&channel=eq.${encodeURIComponent(channel)}`}`
    );
    return response.data;
  }

  async listInboundStatusEventsByExternalIds(externalIds) {
    const ids = [...new Set((externalIds || []).filter(Boolean))].slice(0, 200);
    if (!ids.length) return [];
    const response = await this.client.get(
      `/inbound_events?external_event_id=in.(${ids.map((id) => encodeURIComponent(`"${id}"`)).join(",")})&event_type=like.status:*&select=id,event_type,external_event_id,created_at`
    );
    return response.data;
  }

  async getLeadChannelState(leadId, channel) {
    const response = await this.client.get(
      `/lead_channel_states?lead_id=eq.${leadId}&channel=eq.${channel}&limit=1`
    );
    return response.data[0] || null;
  }

  async getEmailCoreThread(leadId) {
    const state = await this.getLeadChannelState(leadId, "email");
    return String(state?.email_core_thread_id || "");
  }

  async setEmailCoreThread(leadId, threadId) {
    return this.upsertLeadChannelState(leadId, "email", { email_core_thread_id: String(threadId || "").slice(0, 200) });
  }

  async claimEmailSend(input) {
    const query = `lead_id=eq.${encodeURIComponent(input.lead_id)}&actor_email=eq.${encodeURIComponent(input.actor_email)}&client_request_id=eq.${encodeURIComponent(input.client_request_id)}`;
    let inserted;
    try {
      inserted = await this.client.post("/office_email_send_attempts?on_conflict=lead_id,actor_email,client_request_id", input,
        { headers: { ...this.selectHeaders(), Prefer: "resolution=ignore-duplicates,return=representation" } });
    } catch (error) {
      if (error?.response?.data?.code !== "23505") throw error;
      const current = await this.client.get(`/office_email_send_attempts?${query}&limit=1`);
      if (!current.data?.[0]) throw new Error("email_send_claim_unreadable");
      return { claimed: false, record: current.data[0] };
    }
    if (inserted.data?.[0]) return { claimed: true, record: inserted.data[0] };
    const current = await this.client.get(`/office_email_send_attempts?${query}&limit=1`);
    if (!current.data?.[0]) throw new Error("email_send_claim_unreadable");
    return { claimed: false, record: current.data[0] };
  }

  async claimEmailInbound(providerEmailId) {
    const response = await this.client.post("/rpc/office_claim_email_inbound", { p_provider_email_id: providerEmailId });
    return String(response.data || "");
  }

  async settleEmailInbound(providerEmailId, status, leadId = null) {
    const response = await this.client.post("/rpc/office_settle_email_inbound", { p_provider_email_id: providerEmailId, p_status: status, p_lead: leadId });
    return response.data === true;
  }

  async authorizeEmailDispatch(sendId, actorEmail, autonomous, inboundMessageId) {
    const response = await this.client.post("/rpc/office_authorize_email_dispatch", {
      p_send: sendId, p_actor_email: actorEmail, p_ai: Boolean(autonomous), p_expected_inbound_id: inboundMessageId,
    });
    return String(response.data || "");
  }

  async settleEmailSend(sendId, status, providerEmailId = "", rfcMessageId = "", failureReason = "") {
    const response = await this.client.post("/rpc/office_settle_email_send", {
      p_send: sendId, p_status: status, p_provider_email_id: providerEmailId || null,
      p_rfc_message_id: rfcMessageId || null, p_failure_reason: failureReason || null,
    });
    return response.data === true;
  }

  async findEmailSendByProviderId(providerEmailId) {
    const response = await this.client.get(`/office_email_send_attempts?provider_email_id=eq.${encodeURIComponent(providerEmailId)}&limit=1`);
    return response.data?.[0] || null;
  }

  async listEmailSends(leadId) {
    const response = await this.client.get(`/office_email_send_attempts?lead_id=eq.${encodeURIComponent(leadId)}&order=created_at.asc&limit=500`);
    if (!Array.isArray(response.data)) throw new Error("email_send_ledger_unreadable");
    return response.data.map((row) => ({ ...row, channel: "email", body: row.body, provider_message_id: row.rfc_message_id || null }));
  }

  async updateEmailDelivery(providerEmailId, deliveryStatus) {
    if (!providerEmailId || !["delivered", "bounced", "complained"].includes(deliveryStatus)) return false;
    const response = await this.client.patch(`/office_email_send_attempts?provider_email_id=eq.${encodeURIComponent(providerEmailId)}`, { delivery_status: deliveryStatus }, { headers: this.selectHeaders() });
    return Array.isArray(response.data) && response.data.length === 1;
  }

  async transitionEmailOwnership({ leadId, action, actorId, actorEmail, requestId }) {
    const response = await this.client.post("/rpc/office_transition_email_ownership", {
      p_lead: leadId, p_action: action, p_actor_id: actorId, p_actor_email: actorEmail, p_request_id: requestId,
    });
    if (!response.data || typeof response.data.outcome !== "string") throw new Error("email_ownership_transition_malformed");
    return response.data;
  }

  async upsertLeadChannelState(leadId, channel, patch) {
    // lead_channel_states has a unique(lead_id, channel) constraint, not
    // a plain primary-key-only shape -- PostgREST's merge-duplicates
    // upsert needs an explicit on_conflict target to resolve against
    // that constraint; without it, a second write for the same
    // lead+channel hits the unique constraint as a genuine INSERT
    // conflict (409) instead of being merged. Real production bug found
    // via a live inbound WhatsApp message (the first write per lead+
    // channel succeeded silently; a second one always 409'd, breaking
    // channel-state tracking and the AI reply that runs after it).
    const response = await this.client.post(
      "/lead_channel_states?on_conflict=lead_id,channel",
      {
        lead_id: leadId,
        channel,
        ...patch,
      },
      {
        headers: {
          ...this.selectHeaders(),
          Prefer: "resolution=merge-duplicates,return=representation",
        },
      }
    );
    return response.data[0];
  }

  // Durable runtime settings. Reads are STRICT: a failed or malformed read throws so callers can fail closed; only an empty result means "no row".
  async getRuntimeSetting(key) {
    const response = await this.client.get(`/office_runtime_settings?key=eq.${encodeURIComponent(key)}&limit=1`);
    if (!Array.isArray(response.data)) throw new Error("runtime_setting_read_malformed");
    return response.data[0] || null;
  }

  async setRuntimeSetting(key, value, actor) {
    const previous = await this.getRuntimeSetting(key);
    const response = await this.client.post(
      "/office_runtime_settings?on_conflict=key",
      { key, value, updated_by: actor || "", updated_at: new Date().toISOString() },
      { headers: { ...this.selectHeaders(), Prefer: "resolution=merge-duplicates,return=representation" } }
    );
    const current = Array.isArray(response.data) ? response.data[0] : null;
    if (!current) throw new Error("runtime_setting_write_unconfirmed");
    return { previous, current };
  }

  // Provider-message claim: INSERT ... ON CONFLICT DO NOTHING on the primary key (PostgREST `resolution=ignore-duplicates`), so exactly one concurrent caller across
  // all server instances gets a row back. A losing caller may take over only a STALE "processing" claim through one conditional UPDATE (also atomic in Postgres).
  // Any transport/schema error throws: the caller must then not reply autonomously.
  async claimInboundMessage({ providerMessageId, channel = "whatsapp", requestId = "", staleAfterMs = 5 * 60 * 1000 }) {
    const key = String(providerMessageId || "");
    if (!key) throw new Error("claim_requires_provider_message_id");
    const inserted = await this.client.post(
      "/whatsapp_inbound_claims?on_conflict=provider_message_id",
      { provider_message_id: key, channel, status: "processing", request_id: requestId || null },
      { headers: { ...this.selectHeaders(), Prefer: "resolution=ignore-duplicates,return=representation" } }
    );
    if (!Array.isArray(inserted.data)) throw new Error("claim_response_malformed");
    if (inserted.data.length === 1) return { status: "claimed", reply_sent: false };
    const staleBefore = new Date(Date.now() - staleAfterMs).toISOString();
    const takeover = await this.client.patch(
      `/whatsapp_inbound_claims?provider_message_id=eq.${encodeURIComponent(key)}&status=eq.processing&claimed_at=lt.${encodeURIComponent(staleBefore)}&autonomous_dispatch_at=is.null`,
      { claimed_at: new Date().toISOString(), request_id: requestId || null },
      { headers: this.selectHeaders() }
    );
    if (!Array.isArray(takeover.data)) throw new Error("claim_response_malformed");
    if (takeover.data.length === 1) return { status: "takeover", reply_sent: Boolean(takeover.data[0].reply_sent_at) };
    const current = await this.client.get(`/whatsapp_inbound_claims?provider_message_id=eq.${encodeURIComponent(key)}&select=reply_sent_at,autonomous_dispatch_at,autonomous_dispatch_state&limit=1`);
    return { status: "duplicate", reply_sent: Boolean(Array.isArray(current.data) && current.data[0]?.reply_sent_at),
      dispatch_state: Array.isArray(current.data) ? current.data[0]?.autonomous_dispatch_state || null : null,
      dispatch_in_flight: Boolean(Array.isArray(current.data) && current.data[0]?.autonomous_dispatch_at) };
  }

  async authorizeWhatsAppAutonomousDispatch({ providerMessageId, leadId, expectedStateUpdatedAt }) {
    const response = await this.client.post("/rpc/office_authorize_whatsapp_autonomous_dispatch", {
      p_provider_message_id: providerMessageId, p_lead_id: leadId, p_expected_state_updated_at: expectedStateUpdatedAt,
    });
    const result = response.data;
    if (!["authorized", "whatsapp_dispatch_claim_unavailable", "whatsapp_ownership_changed", "whatsapp_takeover_active", "autonomous_whatsapp_disabled"].includes(result)) {
      throw new Error("invalid_whatsapp_dispatch_authorization_response");
    }
    return result;
  }

  async settleWhatsAppAutonomousDispatch(providerMessageId, state) {
    const response = await this.client.post("/rpc/office_settle_whatsapp_autonomous_dispatch", {
      p_provider_message_id: providerMessageId, p_state: state,
    });
    if (!["settled", "already_settled", "dispatch_not_authorized", "invalid_state"].includes(response.data)) {
      throw new Error("invalid_whatsapp_dispatch_settlement_response");
    }
    return response.data;
  }

  async updateInboundClaim(providerMessageId, patch) {
    const body = {};
    for (const field of ["status", "lead_id", "completed_at", "reply_sent_at"]) if (patch[field] !== undefined) body[field] = patch[field];
    const response = await this.client.patch(`/whatsapp_inbound_claims?provider_message_id=eq.${encodeURIComponent(String(providerMessageId || ""))}`, body, { headers: this.selectHeaders() });
    return Array.isArray(response.data) ? response.data[0] || null : null;
  }

  async hasInboundEvent({ channel, eventType, externalEventId }) {
    if (!externalEventId) return false;
    const response = await this.client.get(
      `/inbound_events?channel=eq.${encodeURIComponent(channel)}&event_type=eq.${encodeURIComponent(eventType)}&external_event_id=eq.${encodeURIComponent(externalEventId)}&select=id&limit=1`
    );
    return Array.isArray(response.data) && response.data.length > 0;
  }

  async appendInboundEvent(input) {
    const row = { channel: input.channel, provider: input.provider, event_type: input.event_type,
      lead_id: input.lead_id || null, external_event_id: input.external_event_id || null, payload: input.payload || {} };
    try {
      const response = await this.client.post("/inbound_events", row, { headers: this.selectHeaders() });
      return response.data[0];
    } catch (error) {
      if (input.channel !== "email" || error?.response?.data?.code !== "23505") throw error;
      const existing = await this.client.get(`/inbound_events?channel=eq.email&event_type=eq.${encodeURIComponent(input.event_type)}&external_event_id=eq.${encodeURIComponent(input.external_event_id)}&limit=1`);
      if (existing.data?.[0]) return existing.data[0];
      throw error;
    }
  }

  async createNotification(input) {
    const response = await this.client.post(
      "/notifications",
      {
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
        related_type: input.related_type || null,
        related_id: input.related_id || null,
      },
      {
        headers: this.selectHeaders(),
      }
    );
    const notification = response.data[0];
    if (notification.lead_id) {
      await this.appendTimelineEvent({
        lead_id: notification.lead_id,
        event_type: "notification",
        actor: notification.channel || "",
        title: notification.type || "notification",
        body: notification.summary || notification.reason || "",
        metadata: notification.metadata || {},
      });
    }
    return notification;
  }

  async listNotifications(limit = 100, filter = {}) {
    const query = new URLSearchParams();
    query.set("order", "created_at.desc");
    query.set("limit", String(limit));
    if (filter.status) query.set("status", `eq.${filter.status}`);
    if (filter.type) query.set("type", `eq.${filter.type}`);
    if (filter.lead_id) query.set("lead_id", `eq.${filter.lead_id}`);
    // Rows targeted at this person, plus every broadcast row
    // (recipient_email null) — never someone else's.
    if (filter.forRecipient) {
      query.set("or", `(recipient_email.eq.${filter.forRecipient},recipient_email.is.null)`);
    }
    if (filter.unreadOnly) query.set("read_at", "is.null");
    const response = await this.client.get(`/notifications?${query.toString()}`);
    return response.data;
  }

  async getNotificationById(notificationId) {
    const response = await this.client.get(`/notifications?id=eq.${notificationId}&limit=1`);
    return response.data[0] || null;
  }

  async updateNotification(notificationId, patch) {
    const response = await this.client.patch(
      `/notifications?id=eq.${notificationId}`,
      patch,
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0] || null;
  }

  // ---------------------------------------------------------------
  // Staff messaging (Phase 5) — see store-file.js for the shape
  // rationale; this mirrors it against PostgREST.
  // ---------------------------------------------------------------
  async createStaffConversation({ type, title, createdBy, participantEmails }) {
    const response = await this.client.post(
      "/staff_conversations",
      { type: type === "group" ? "group" : "direct", title: title || null, created_by: createdBy },
      { headers: this.selectHeaders() }
    );
    const conversation = response.data[0];
    const emails = Array.from(new Set([...(participantEmails || []), createdBy].map((e) => normalizeEmail(e)).filter(Boolean)));
    if (emails.length) {
      await this.client.post(
        "/staff_conversation_participants",
        emails.map((email) => ({ conversation_id: conversation.id, staff_email: email })),
        { headers: this.selectHeaders() }
      );
    }
    return conversation;
  }

  async listStaffConversationParticipants(conversationId) {
    const response = await this.client.get(`/staff_conversation_participants?conversation_id=eq.${conversationId}`);
    return response.data;
  }

  async isStaffConversationParticipant(conversationId, email) {
    const response = await this.client.get(
      `/staff_conversation_participants?conversation_id=eq.${conversationId}&staff_email=eq.${encodeURIComponent(normalizeEmail(email))}&limit=1`
    );
    return response.data.length > 0;
  }

  async findDirectStaffConversation(emailA, emailB) {
    const a = normalizeEmail(emailA);
    const b = normalizeEmail(emailB);
    const aRows = await this.client.get(`/staff_conversation_participants?staff_email=eq.${encodeURIComponent(a)}&select=conversation_id`);
    const candidateIds = aRows.data.map((row) => row.conversation_id);
    if (!candidateIds.length) return null;
    const bRows = await this.client.get(
      `/staff_conversation_participants?staff_email=eq.${encodeURIComponent(b)}&conversation_id=in.(${candidateIds.join(",")})&select=conversation_id`
    );
    for (const row of bRows.data) {
      const conversation = await this.getStaffConversationById(row.conversation_id);
      if (conversation && conversation.type === "direct") return conversation;
    }
    return null;
  }

  async listStaffConversationsForStaff(email) {
    const rows = await this.client.get(
      `/staff_conversation_participants?staff_email=eq.${encodeURIComponent(normalizeEmail(email))}&select=conversation_id`
    );
    const ids = rows.data.map((row) => row.conversation_id);
    if (!ids.length) return [];
    const response = await this.client.get(`/staff_conversations?id=in.(${ids.join(",")})&order=updated_at.desc`);
    return response.data;
  }

  async getStaffConversationById(conversationId) {
    const response = await this.client.get(`/staff_conversations?id=eq.${conversationId}&limit=1`);
    return response.data[0] || null;
  }

  async createStaffMessage({ conversationId, senderEmail, body, attachments }) {
    const response = await this.client.post(
      "/staff_messages",
      { conversation_id: conversationId, sender_email: normalizeEmail(senderEmail), body: body || "" },
      { headers: this.selectHeaders() }
    );
    const message = response.data[0];
    await this.client.patch(
      `/staff_conversations?id=eq.${conversationId}`,
      { last_message_at: message.created_at, updated_at: message.created_at },
      { headers: this.selectHeaders() }
    );
    let attachmentRows = [];
    if ((attachments || []).length) {
      const attResponse = await this.client.post(
        "/staff_message_attachments",
        attachments.map((att) => ({
          message_id: message.id,
          file_id: att.file_id || null,
          file_url: att.file_url,
          filename: att.filename || null,
          mime_type: att.mime_type || null,
          size_bytes: att.size_bytes || null,
          duration_seconds: att.duration_seconds || null,
        })),
        { headers: this.selectHeaders() }
      );
      attachmentRows = attResponse.data;
    }
    await this.client.post(
      "/staff_message_reads",
      { message_id: message.id, staff_email: message.sender_email },
      { headers: this.selectHeaders() }
    );
    return { ...message, attachments: attachmentRows };
  }

  async listStaffMessages(conversationId, limit = 200) {
    const response = await this.client.get(
      `/staff_messages?conversation_id=eq.${conversationId}&order=created_at.asc&limit=${limit}`
    );
    const messages = response.data;
    if (!messages.length) return [];
    const ids = messages.map((m) => m.id);
    const [attachmentsResponse, reactions, readsResponse] = await Promise.all([
      this.client.get(`/staff_message_attachments?message_id=in.(${ids.join(",")})`),
      this.listStaffMessageReactions(ids),
      this.client.get(`/staff_message_reads?message_id=in.(${ids.join(",")})&select=message_id,staff_email`),
    ]);
    return messages.map((message) => ({
      ...message,
      attachments: attachmentsResponse.data.filter((att) => att.message_id === message.id),
      reactions: reactions.filter((r) => r.message_id === message.id),
      // Real per-recipient read receipts (Part 6/18 — "delivery/read
      // state where genuinely supported") — who besides the sender has
      // actually read this specific message, never a fabricated tick.
      read_by: readsResponse.data.filter((r) => r.message_id === message.id).map((r) => r.staff_email),
    }));
  }

  async markStaffMessagesRead(conversationId, email) {
    const normalized = normalizeEmail(email);
    const messagesResponse = await this.client.get(`/staff_messages?conversation_id=eq.${conversationId}&select=id`);
    const ids = messagesResponse.data.map((m) => m.id);
    if (!ids.length) return 0;
    const readResponse = await this.client.get(
      `/staff_message_reads?staff_email=eq.${encodeURIComponent(normalized)}&message_id=in.(${ids.join(",")})&select=message_id`
    );
    const alreadyRead = new Set(readResponse.data.map((r) => r.message_id));
    const toInsert = ids.filter((id) => !alreadyRead.has(id)).map((id) => ({ message_id: id, staff_email: normalized }));
    if (!toInsert.length) return 0;
    await this.client.post("/staff_message_reads", toInsert, { headers: this.selectHeaders() });
    return toInsert.length;
  }

  async countUnreadStaffMessages(conversationId, email) {
    const normalized = normalizeEmail(email);
    const messagesResponse = await this.client.get(
      `/staff_messages?conversation_id=eq.${conversationId}&sender_email=neq.${encodeURIComponent(normalized)}&select=id`
    );
    const ids = messagesResponse.data.map((m) => m.id);
    if (!ids.length) return 0;
    const readResponse = await this.client.get(
      `/staff_message_reads?staff_email=eq.${encodeURIComponent(normalized)}&message_id=in.(${ids.join(",")})&select=message_id`
    );
    const readIds = new Set(readResponse.data.map((r) => r.message_id));
    return ids.filter((id) => !readIds.has(id)).length;
  }

  // ---------------------------------------------------------------
  // Messages workspace additions (additive to Phase 5 staff messaging
  // above) — group management, per-participant archive/mute/pin,
  // reactions, soft-delete, search.
  // ---------------------------------------------------------------
  async updateStaffConversation(conversationId, patch) {
    const response = await this.client.patch(`/staff_conversations?id=eq.${conversationId}`, patch, { headers: this.selectHeaders() });
    return response.data[0] || null;
  }

  async addStaffConversationParticipants(conversationId, emails) {
    const existing = await this.listStaffConversationParticipants(conversationId);
    const existingEmails = new Set(existing.map((p) => p.staff_email));
    const toInsert = Array.from(new Set(emails.map(normalizeEmail).filter(Boolean))).filter((e) => !existingEmails.has(e));
    if (!toInsert.length) return [];
    const response = await this.client.post(
      "/staff_conversation_participants",
      toInsert.map((email) => ({ conversation_id: conversationId, staff_email: email })),
      { headers: this.selectHeaders() }
    );
    return response.data;
  }

  async removeStaffConversationParticipant(conversationId, email) {
    await this.client.delete(
      `/staff_conversation_participants?conversation_id=eq.${conversationId}&staff_email=eq.${encodeURIComponent(normalizeEmail(email))}`
    );
    return true;
  }

  async setStaffConversationParticipantState(conversationId, email, patch) {
    const response = await this.client.patch(
      `/staff_conversation_participants?conversation_id=eq.${conversationId}&staff_email=eq.${encodeURIComponent(normalizeEmail(email))}`,
      patch,
      { headers: this.selectHeaders() }
    );
    return response.data[0] || null;
  }

  async toggleStaffMessageReaction(messageId, email, emoji) {
    const normalized = normalizeEmail(email);
    const existingResponse = await this.client.get(
      `/staff_message_reactions?message_id=eq.${messageId}&staff_email=eq.${encodeURIComponent(normalized)}&emoji=eq.${encodeURIComponent(emoji)}&limit=1`
    );
    if (existingResponse.data.length) {
      await this.client.delete(
        `/staff_message_reactions?message_id=eq.${messageId}&staff_email=eq.${encodeURIComponent(normalized)}&emoji=eq.${encodeURIComponent(emoji)}`
      );
      return { action: "removed", emoji };
    }
    const response = await this.client.post(
      "/staff_message_reactions",
      { message_id: messageId, staff_email: normalized, emoji },
      { headers: this.selectHeaders() }
    );
    return { action: "added", reaction: response.data[0] };
  }

  async listStaffMessageReactions(messageIds) {
    if (!messageIds.length) return [];
    const response = await this.client.get(`/staff_message_reactions?message_id=in.(${messageIds.join(",")})`);
    return response.data;
  }

  async getStaffMessageById(messageId) {
    const response = await this.client.get(`/staff_messages?id=eq.${messageId}&limit=1`);
    return response.data[0] || null;
  }

  async softDeleteStaffMessage(messageId, deletedBy) {
    const response = await this.client.patch(
      `/staff_messages?id=eq.${messageId}`,
      { deleted_at: new Date().toISOString(), deleted_by: normalizeEmail(deletedBy) },
      { headers: this.selectHeaders() }
    );
    return response.data[0] || null;
  }

  async searchStaffMessages(conversationIds, query, limit = 40) {
    if (!conversationIds.length || !query) return [];
    const escaped = query.replace(/[%_]/g, (m) => `\\${m}`);
    const response = await this.client.get(
      `/staff_messages?conversation_id=in.(${conversationIds.join(",")})&deleted_at=is.null&body=ilike.*${encodeURIComponent(escaped)}*&order=created_at.desc&limit=${limit}`
    );
    return response.data;
  }

  // ---------------------------------------------------------------
  // Content / Publishing (Phase 8) — see store-file.js for rationale.
  // ---------------------------------------------------------------
  async createContentItem(input) {
    const response = await this.client.post(
      "/office_content_items",
      {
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
        created_by: input.created_by || "office",
        metadata: input.metadata || {},
      },
      { headers: this.selectHeaders() }
    );
    return response.data[0];
  }

  async listContentItems(filter = {}) {
    const query = new URLSearchParams();
    query.set("order", "updated_at.desc");
    if (filter.status) query.set("workflow_status", `eq.${filter.status}`);
    const response = await this.client.get(`/office_content_items?${query.toString()}`);
    return response.data;
  }

  async getContentItemById(id) {
    const response = await this.client.get(`/office_content_items?id=eq.${encodeURIComponent(id)}&limit=1`);
    return response.data[0] || null;
  }

  async updateContentItem(id, patch) {
    const response = await this.client.patch(`/office_content_items?id=eq.${encodeURIComponent(id)}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async listScheduledContentDue(now) {
    const response = await this.client.get(
      `/office_content_items?workflow_status=eq.scheduled&scheduled_publish_at=lte.${now.toISOString()}`
    );
    return response.data;
  }

  async startSocialPublish(input) {
    const response = await this.client.post("/rpc/office_start_social_publish", {
      p_content_item_id: input.contentItemId, p_channel: input.channel, p_asset_id: input.assetId,
      p_content_fingerprint: input.contentFingerprint, p_request_id: input.requestId,
      p_actor_id: input.actorId || null, p_actor_email: input.actorEmail || null,
      p_scheduled_at: input.scheduledAt || null,
    });
    return response.data;
  }

  async claimDueSocialPublishes(now, limit = 20) {
    const response = await this.client.post("/rpc/office_claim_due_social_publishes", { p_now: now.toISOString(), p_limit: limit });
    return Array.isArray(response.data) ? response.data : [];
  }

  async markSocialPublishDispatch(input) {
    const response = await this.client.post("/rpc/office_mark_social_publish_dispatch", {
      p_id: input.id, p_dispatch_token: input.dispatchToken, p_actor_id: input.actorId || null, p_actor_email: input.actorEmail || null,
    });
    return response.data === true;
  }

  async recoverStaleSocialPublishes(before) {
    const response = await this.client.post("/rpc/office_recover_stale_social_publishes", { p_before: before, p_limit: 100 });
    return Array.isArray(response.data) ? response.data : [];
  }

  async authorizeSocialPublishRetry(input) {
    const response = await this.client.post("/rpc/office_authorize_social_publish_retry", {
      p_id: input.id, p_actor_id: input.actorId, p_actor_email: input.actorEmail, p_acknowledge_uncertainty: input.acknowledgeUncertainty === true,
    });
    return response.data === true;
  }

  async getSocialPublishAttempt(id, contentItemId) {
    const response = await this.client.get(`/office_social_publish_attempts?id=eq.${encodeURIComponent(id)}&content_item_id=eq.${encodeURIComponent(contentItemId)}&limit=1`);
    return response.data?.[0] || null;
  }

  async listSocialPublishEvents(attemptIds) {
    if (!attemptIds.length) return [];
    const ids = attemptIds.map((id) => `"${String(id).replace(/"/g, "")}"`).join(",");
    const response = await this.client.get(`/office_social_publish_events?publish_attempt_id=in.(${ids})&order=created_at.asc&limit=500`);
    return Array.isArray(response.data) ? response.data : [];
  }

  async settleSocialPublish(input) {
    const response = await this.client.post("/rpc/office_settle_social_publish", {
      p_id: input.id, p_dispatch_token: input.dispatchToken, p_status: input.status,
      p_provider_post_id: input.providerPostId || null, p_provider_media_id: input.providerMediaId || null, p_permalink: input.permalink || null,
      p_failure_code: input.failureCode || null,
    });
    return response.data === true;
  }

  async listSocialPublishAttempts(contentItemId) {
    const response = await this.client.get(`/office_social_publish_attempts?content_item_id=eq.${encodeURIComponent(contentItemId)}&order=created_at.desc&limit=50`);
    return response.data;
  }

  async startSocialCommentReply(input) {
    const response = await this.client.post("/rpc/office_start_social_comment_reply", {
      p_comment_id: input.commentId, p_channel: input.channel, p_asset_id: input.assetId,
      p_request_id: input.requestId, p_actor_id: input.actorId, p_actor_email: input.actorEmail,
      p_body: input.body,
    });
    return response.data;
  }

  async settleSocialCommentReply(input) {
    const response = await this.client.post("/rpc/office_settle_social_comment_reply", {
      p_id: input.id, p_dispatch_token: input.dispatchToken, p_status: input.status,
      p_provider_reply_id: input.providerReplyId || null, p_failure_code: input.failureCode || null,
    });
    return response.data === true;
  }

  async listSocialCommentReplies(commentIds) {
    if (!commentIds.length) return [];
    const ids = commentIds.map((id) => `"${String(id).replace(/"/g, "")}"`).join(",");
    const response = await this.client.get(`/office_social_comment_replies?comment_id=in.(${ids})&order=created_at.asc&limit=500`);
    return response.data;
  }

  async upsertSocialPostAnalytics(input) {
    const response = await this.client.post("/rpc/office_upsert_social_post_analytics", {
      p_post_id: input.postId, p_channel: input.channel, p_metrics: input.metrics,
      p_unavailable: input.unavailable, p_fetched_at: input.fetchedAt,
    });
    return response.data;
  }

  async getSocialPostAnalytics(postId) {
    const response = await this.client.get(`/office_social_post_analytics?post_id=eq.${encodeURIComponent(postId)}&order=fetched_at.desc&limit=1`);
    return response.data?.[0] || null;
  }

  async listSocialPostAnalytics(postId, limit = 12) {
    const bounded = Math.min(Math.max(Number(limit) || 12, 1), 50);
    const response = await this.client.get("/office_social_post_analytics?post_id=eq." + encodeURIComponent(postId) + "&order=fetched_at.desc&limit=" + bounded);
    return Array.isArray(response.data) ? response.data : [];
  }

  async createDevelopmentProject(input) {
    const response = await this.client.post(
      "/office_development_projects",
      {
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
        published: false,
        created_by: input.created_by || "office",
      },
      { headers: this.selectHeaders() }
    );
    return response.data[0];
  }

  async listDevelopmentProjects() {
    const response = await this.client.get("/office_development_projects?order=name.asc");
    return response.data;
  }

  async getDevelopmentProjectById(id) {
    const response = await this.client.get(`/office_development_projects?id=eq.${encodeURIComponent(id)}&limit=1`);
    return response.data[0] || null;
  }

  async updateDevelopmentProject(id, patch) {
    const response = await this.client.patch(`/office_development_projects?id=eq.${encodeURIComponent(id)}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async createOfficeReport(input) {
    const response = await this.client.post(
      "/office_reports",
      {
        id: crypto.randomUUID(),
        title: input.title || "Untitled Report",
        body: input.body || "",
        related_type: input.related_type || "",
        related_id: input.related_id || "",
        author: input.author || "office",
        status: "submitted",
        attachments: Array.isArray(input.attachments) ? input.attachments : [],
      },
      { headers: this.selectHeaders() }
    );
    return response.data[0];
  }

  async listOfficeReports(filter = {}) {
    const query = new URLSearchParams();
    query.set("order", "updated_at.desc");
    if (filter.status) query.set("status", `eq.${filter.status}`);
    const response = await this.client.get(`/office_reports?${query.toString()}`);
    return response.data;
  }

  async getOfficeReportById(id) {
    const response = await this.client.get(`/office_reports?id=eq.${encodeURIComponent(id)}&limit=1`);
    return response.data[0] || null;
  }

  async updateOfficeReport(id, patch) {
    const response = await this.client.patch(`/office_reports?id=eq.${encodeURIComponent(id)}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async appendTrace(input) {
    const response = await this.client.post(
      "/traces",
      {
        trace_id: input.trace_id || "",
        lead_id: input.lead_id || null,
        type: input.type,
        agent: input.agent || "",
        tool_name: input.tool_name || "",
        request_id: input.request_id || "",
        source: input.source || "",
        payload: input.payload || {},
      },
      {
        headers: this.selectHeaders(),
      }
    );
    const trace = response.data[0];
    if (trace.lead_id) {
      await this.appendTimelineEvent({
        lead_id: trace.lead_id,
        event_type: "trace",
        actor: trace.agent || "system",
        title: trace.type,
        body: trace.tool_name || "",
        metadata: trace.payload || {},
      });
    }
    return trace;
  }

  async listTraces(limit = 200, filter = {}) {
    const query = new URLSearchParams();
    query.set("order", "created_at.desc");
    query.set("limit", String(limit));
    if (filter.lead_id) query.set("lead_id", `eq.${filter.lead_id}`);
    if (filter.trace_id) query.set("trace_id", `eq.${filter.trace_id}`);
    const response = await this.client.get(`/traces?${query.toString()}`);
    return response.data;
  }

  async getLeadMemory(leadId) {
    const response = await this.client.get(`/lead_memories?lead_id=eq.${leadId}&limit=1`);
    return response.data[0] || null;
  }

  async upsertLeadMemory(leadId, memory) {
    const payload = {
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
    };
    const response = await this.client.post("/lead_memories", payload, {
      headers: {
        ...this.selectHeaders(),
        Prefer: "resolution=merge-duplicates,return=representation",
      },
    });
    return response.data[0];
  }

  // Intake receipts (db/20261101_office_intake_receipts.sql). Until the migration is applied the capability is reported unavailable and
  // intake keeps the timeline-based retry recognition; the probe is repeated at most once a minute so applying it needs no restart.
  async supportsIntakeReceipts() {
    if (this.intakeReceipts === true) return true;
    if (this.intakeReceipts === false && Date.now() - (this.intakeReceiptsCheckedAt || 0) < 60000) return false;
    try {
      const response = await this.client.post("/rpc/office_intake_receipts_version", {});
      this.intakeReceipts = response.data === 1;
    } catch (error) {
      if (error?.response?.status === 404 || error?.response?.data?.code === "PGRST202") this.intakeReceipts = false;
      else throw new Error("intake_receipts_store_error");
    }
    this.intakeReceiptsCheckedAt = Date.now();
    return this.intakeReceipts;
  }

  // The functions can disappear under a running process (rollback without restart): forget the capability and tell the caller to fall back.
  receiptsGone(error) {
    if (error?.response?.status === 404 || error?.response?.data?.code === "PGRST202") {
      this.intakeReceipts = false;
      this.intakeReceiptsCheckedAt = Date.now();
      const gone = new Error("intake_receipts_unavailable");
      gone.code = "intake_receipts_unavailable";
      return gone;
    }
    return error;
  }

  async claimIntakeReceipt({ key, client, requestId, digest, leaseSeconds }) {
    let response;
    try {
      response = await this.client.post("/rpc/office_intake_claim", { p_key: key, p_client: client || "", p_request_id: requestId || "", p_digest: digest, p_lease_seconds: leaseSeconds });
    } catch (error) {
      throw this.receiptsGone(error);
    }
    const row = Array.isArray(response.data) ? response.data[0] : null;
    if (!row || typeof row.outcome !== "string") throw new Error("intake_receipt_claim_malformed");
    return { outcome: row.outcome, status: row.status, attempts: row.attempts, leadId: row.lead_id || null };
  }

  async completeIntakeReceipt({ key, attempt, leadId }) {
    let response;
    try {
      response = await this.client.post("/rpc/office_intake_complete", { p_key: key, p_attempt: attempt, p_lead_id: leadId || null });
    } catch (error) {
      throw this.receiptsGone(error);
    }
    return response.data === true;
  }

  async failIntakeReceipt({ key, attempt, leadId, error }) {
    let response;
    try {
      response = await this.client.post("/rpc/office_intake_fail", { p_key: key, p_attempt: attempt, p_lead_id: leadId || null, p_error: String(error || "unknown").slice(0, 120) });
    } catch (error) {
      throw this.receiptsGone(error);
    }
    return response.data === true;
  }

  // The first intake timeline event that carries this idempotency key (any lead). Read-only; no schema change is needed.
  async findIntakeTimelineEvent(idempotencyKey) {
    const response = await this.client.get(
      `/timeline_events?event_type=eq.office_intake_received&metadata->>idempotency_key=eq.${encodeURIComponent(String(idempotencyKey || ""))}&order=created_at.asc&limit=1`
    );
    if (!Array.isArray(response.data)) throw new Error("timeline_events_response_malformed");
    return response.data[0] || null;
  }

  async listTimelineForLead(leadId, limit = 200) {
    const response = await this.client.get(
      `/timeline_events?lead_id=eq.${leadId}&order=created_at.asc&limit=${limit}`
    );
    return response.data;
  }

  async ensureAdminUser(input) {
    const existing = await this.getAdminUserByEmail(input.email);
    if (existing) {
      return existing;
    }
    const response = await this.client.post(
      "/admin_users",
      {
        email: normalizeEmail(input.email),
        password_hash: input.password_hash,
        role: input.role || "admin",
        status: input.status || "active",
        display_name: input.display_name || "",
        office_position: input.office_position || "",
        phone: input.phone || "",
        passport_photo_url: input.passport_photo_url || "",
        qr_credential: input.qr_credential || "",
        permission_scopes: Array.isArray(input.permission_scopes) ? input.permission_scopes : [],
      },
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0];
  }

  async getAdminUserById(userId) {
    const response = await this.client.get(`/admin_users?id=eq.${userId}&limit=1`);
    return response.data[0] || null;
  }

  async getAdminUserByEmail(email) {
    const response = await this.client.get(
      `/admin_users?email=eq.${encodeURIComponent(normalizeEmail(email))}&limit=1`
    );
    return response.data[0] || null;
  }

  async listAdminUsers() {
    const response = await this.client.get("/admin_users?order=email.asc");
    return response.data;
  }

  // Oyi Communications Convergence, Slice 3 -- the operational-routing
  // profile for chooseStaffForHandoff(), genuinely separate from
  // admin_users (authentication/authorization). Keyed on email, matching
  // every other cross-cutting staff concern in this codebase.
  async listStaffProfiles() {
    const response = await this.client.get("/office_staff_profiles?order=staff_email.asc");
    return response.data;
  }

  async getStaffProfile(email) {
    const response = await this.client.get(
      `/office_staff_profiles?staff_email=eq.${encodeURIComponent(normalizeEmail(email))}&limit=1`
    );
    return response.data[0] || null;
  }

  async upsertStaffProfile(email, patch = {}) {
    const response = await this.client.post(
      "/office_staff_profiles?on_conflict=staff_email",
      {
        staff_email: normalizeEmail(email),
        ...(patch.business_unit !== undefined ? { business_unit: patch.business_unit } : {}),
        ...(patch.availability !== undefined ? { availability: patch.availability } : {}),
        ...(patch.routing_priority !== undefined ? { routing_priority: patch.routing_priority } : {}),
        updated_at: new Date().toISOString(),
      },
      { headers: { ...this.selectHeaders(), Prefer: "resolution=merge-duplicates,return=representation" } }
    );
    return response.data[0];
  }

  async listStaffCapabilitiesAll() {
    const response = await this.client.get("/office_staff_capabilities?order=staff_email.asc");
    return response.data;
  }

  async listStaffCapabilities(email) {
    const response = await this.client.get(
      `/office_staff_capabilities?staff_email=eq.${encodeURIComponent(normalizeEmail(email))}`
    );
    return response.data;
  }

  async upsertStaffCapability(email, { capability, specialty } = {}) {
    const response = await this.client.post(
      "/office_staff_capabilities?on_conflict=staff_email,capability",
      {
        staff_email: normalizeEmail(email),
        capability: String(capability || "").trim().toLowerCase(),
        specialty: String(specialty || "").trim(),
      },
      { headers: { ...this.selectHeaders(), Prefer: "resolution=merge-duplicates,return=representation" } }
    );
    return response.data[0];
  }

  async deleteStaffCapability(email, capability) {
    await this.client.delete(
      `/office_staff_capabilities?staff_email=eq.${encodeURIComponent(normalizeEmail(email))}&capability=eq.${encodeURIComponent(String(capability || "").trim().toLowerCase())}`
    );
    return true;
  }

  async updateAdminUser(userId, patch) {
    const response = await this.client.patch(`/admin_users?id=eq.${userId}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  // Real physical delete -- safe in this schema because no business
  // table (documents/meetings/tasks/CRM/audit_events.actor_email) FKs
  // to admin_users.id; they all store the durable email string
  // directly. admin_invites/password_reset_tokens cascade (correct --
  // auth-lifecycle rows tied 1:1 to the account); audit_events.actor_user_id
  // (its one real FK, on delete set null) nulls out while actor_email
  // keeps historical attribution intact.
  async deleteAdminUser(userId) {
    await this.client.delete(`/admin_users?id=eq.${userId}`, { headers: this.selectHeaders() });
    return true;
  }

  async createAdminInvite(input) {
    const response = await this.client.post(
      "/admin_invites",
      {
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
      },
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0];
  }

  async getAdminInviteByTokenHash(tokenHash) {
    const response = await this.client.get(`/admin_invites?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`);
    return response.data[0] || null;
  }

  async updateAdminInvite(inviteId, patch) {
    const response = await this.client.patch(`/admin_invites?id=eq.${inviteId}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async listAdminInvites() {
    const response = await this.client.get("/admin_invites?order=created_at.desc");
    return response.data;
  }

  async createPasswordResetToken(input) {
    const response = await this.client.post(
      "/password_reset_tokens",
      {
        admin_user_id: input.admin_user_id || null,
        email: normalizeEmail(input.email),
        token_hash: input.token_hash,
        status: input.status || "pending",
        requested_by: input.requested_by || "",
        expires_at: input.expires_at,
        used_at: input.used_at || null,
      },
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0];
  }

  async getPasswordResetTokenByHash(tokenHash) {
    const response = await this.client.get(
      `/password_reset_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`
    );
    return response.data[0] || null;
  }

  async updatePasswordResetToken(tokenId, patch) {
    const response = await this.client.patch(`/password_reset_tokens?id=eq.${tokenId}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async appendAuditEvent(input) {
    const metadata = input.metadata && typeof input.metadata === "object" ? input.metadata : {};
    const response = await this.client.post(
      "/audit_events",
      {
        actor_user_id: input.actor_user_id || null,
        actor_email: input.actor_email || "",
        actor_role: input.actor_role || "",
        action: input.action,
        target_type: input.target_type,
        target_id: input.target_id || "",
        metadata: {
          ...metadata,
          resource_type: input.resource_type || input.target_type || "",
          resource_id: input.resource_id || input.target_id || "",
          estate_id: input.estate_id || metadata.estate_id || null,
          status: input.status || metadata.status || "success",
          ip: input.ip || metadata.ip || "",
          user_agent: input.user_agent || metadata.user_agent || "",
        },
      },
      {
        headers: this.selectHeaders(),
      }
    );
    return response.data[0];
  }

  async listAuditEvents(limit = 200) {
    const response = await this.client.get(`/audit_events?order=created_at.desc&limit=${limit}`);
    return response.data;
  }

  // Audit events of ONE record (exact target type + id), newest first.
  async listAuditEventsForTarget(targetType, targetId, limit = 100) {
    const query = new URLSearchParams({ target_type: `eq.${targetType}`, target_id: `eq.${targetId}`, order: "created_at.desc", limit: String(limit) });
    const response = await this.client.get(`/audit_events?${query.toString()}`);
    return response.data;
  }

  async listOfficePackages() {
    return this.safeGet("/office_packages?order=name.asc");
  }

  async listOfficeEstates() {
    return this.safeGet("/office_estates?order=name.asc");
  }

  async listOfficeBuildings() {
    return this.safeGet("/office_buildings?order=name.asc");
  }

  async listOfficeHomes() {
    return this.safeGet("/office_homes?order=name.asc");
  }

  async listOfficeDevices() {
    return this.safeGet("/office_devices?order=name.asc");
  }

  async listOfficeWallets() {
    return this.safeGet("/office_wallets?order=label.asc");
  }

  async listOfficeAnalytics() {
    return this.safeGet("/office_analytics?order=label.asc");
  }

  async listOfficeSupportMappings() {
    return this.safeGet("/office_support_mappings?order=updated_at.desc");
  }

  async listOfficeDocuments() {
    return this.safeGet("/office_documents?order=updated_at.desc");
  }

  async getOfficeDocumentById(id) {
    const response = await this.client.get(`/office_documents?id=eq.${encodeURIComponent(id)}&limit=1`);
    return response.data[0] || null;
  }

  async createOfficeFile(input) {
    try {
      const response = await this.client.post(
        "/office_files",
        {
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
        },
        {
          headers: this.selectHeaders(),
        }
      );
      return response.data[0] || input;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404) {
        return input;
      }
      throw error;
    }
  }

  async listOfficeFiles(limit = 200) {
    return this.safeGet(`/office_files?order=created_at.desc&limit=${limit}`);
  }

  async updateOfficeAsset(kind, id, patch) {
    const tableMap = {
      estate: "office_estates",
      building: "office_buildings",
      device: "office_devices",
    };
    const table = tableMap[String(kind || "").toLowerCase()];
    if (!table || !id) return null;
    const response = await this.client.patch(`/${table}?id=eq.${encodeURIComponent(id)}`, patch, {
      headers: this.selectHeaders(),
    });
    return response.data[0] || null;
  }

  async createOfficeDocument(input) {
    const document = {
      id: input.id,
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
    };
    try {
      const response = await this.client.post("/office_documents", document, {
        headers: this.selectHeaders(),
      });
      return response.data[0] || document;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404 || status === 406) {
        return {
          ...document,
          sync_status: "schema_pending",
          sync_warning:
            error?.response?.data?.message ||
            error?.response?.data?.hint ||
            "office_documents schema is not available yet.",
        };
      }
      throw error;
    }
  }

  async deleteOfficeDocument(id) {
    await this.client.delete(`/office_documents?id=eq.${encodeURIComponent(id)}`, {
      headers: this.selectHeaders(),
    });
    return true;
  }

  async deleteOfficeFile(id) {
    await this.client.delete(`/office_files?id=eq.${encodeURIComponent(id)}`, {
      headers: this.selectHeaders(),
    });
    return true;
  }

  async listOfficeFilesByResource(resourceType, resourceId) {
    return this.safeGet(
      `/office_files?resource_type=eq.${encodeURIComponent(resourceType)}&resource_id=eq.${encodeURIComponent(resourceId)}`
    );
  }

  async listOfficeFilesByResourceType(resourceType) {
    return this.safeGet(`/office_files?resource_type=eq.${encodeURIComponent(resourceType)}&select=size`);
  }

  async getOfficeFileByFilename(filename) {
    const response = await this.client.get(`/office_files?filename=eq.${encodeURIComponent(filename)}&select=id,filename,mime_type,size&limit=1`);
    return response.data?.[0] || null;
  }

  // Documents Workspace -- folders are a lightweight organizational
  // entity, deliberately not routed through the generic corporate-record
  // framework (CORPORATE_COLLECTIONS assumes a business-record shape
  // with owner/business_unit/status that a folder doesn't have).
  async listOfficeDocumentFolders() {
    return this.safeGet("/office_document_folders?order=name.asc");
  }

  async createOfficeDocumentFolder(input) {
    const folder = {
      id: input.id,
      name: input.name,
      created_by: input.created_by || "",
    };
    try {
      const response = await this.client.post("/office_document_folders", folder, {
        headers: this.selectHeaders(),
      });
      return response.data[0] || folder;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404 || status === 406) {
        return {
          ...folder,
          sync_status: "schema_pending",
          sync_warning:
            error?.response?.data?.message ||
            error?.response?.data?.hint ||
            "office_document_folders schema is not available yet.",
        };
      }
      throw error;
    }
  }

  async getOfficeDocumentFolderById(id) {
    const response = await this.client.get(`/office_document_folders?id=eq.${encodeURIComponent(id)}&limit=1`);
    return response.data[0] || null;
  }

  async renameOfficeDocumentFolder(id, name) {
    const response = await this.client.patch(
      `/office_document_folders?id=eq.${encodeURIComponent(id)}`,
      { name },
      { headers: this.selectHeaders() }
    );
    return response.data?.[0] || null;
  }

  async deleteOfficeDocumentFolder(id) {
    await this.client.delete(`/office_document_folders?id=eq.${encodeURIComponent(id)}`, {
      headers: this.selectHeaders(),
    });
    return true;
  }

  // Corporate Letterhead master config -- one row, id 'default'. Never
  // joined at document-render time; only read when creating a new
  // Letterhead document (to snapshot) or by the Settings admin editor.
  async getLetterheadConfig() {
    try {
      const response = await this.client.get("/office_letterhead_config?id=eq.default&limit=1");
      return response.data[0] || null;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404 || status === 406) return null;
      throw error;
    }
  }

  async upsertLetterheadConfig(patch) {
    const payload = { id: "default", ...patch };
    try {
      const response = await this.client.post("/office_letterhead_config", payload, {
        headers: { ...this.selectHeaders(), Prefer: "return=representation,resolution=merge-duplicates" },
      });
      return response.data[0] || payload;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 400 || status === 404 || status === 406) {
        return {
          ...payload,
          sync_status: "schema_pending",
          sync_warning:
            error?.response?.data?.message ||
            error?.response?.data?.hint ||
            "office_letterhead_config schema is not available yet.",
        };
      }
      throw error;
    }
  }

  async upsertOfficeCollections(input) {
    const collections = input || {};
    await this.upsertRows("office_packages", collections.packages);
    await this.upsertRows("office_estates", collections.estates);
    await this.upsertRows("office_buildings", collections.buildings);
    await this.upsertRows("office_homes", collections.homes);
    await this.upsertRows("office_devices", collections.devices);
    await this.upsertRows("office_wallets", collections.wallets);
    await this.upsertRows("office_analytics", collections.analytics);
    await this.upsertRows("office_documents", collections.documents);
    await this.upsertRows("office_support_mappings", collections.support_mappings);
    return this.getOfficeSnapshot();
  }

  async getOfficeSnapshot() {
    const [packages, estates, buildings, homes, devices, wallets, analytics, documents, supportMappings] =
      await Promise.all([
        this.listOfficePackages(),
        this.listOfficeEstates(),
        this.listOfficeBuildings(),
        this.listOfficeHomes(),
        this.listOfficeDevices(),
        this.listOfficeWallets(),
        this.listOfficeAnalytics(),
        this.listOfficeDocuments(),
        this.listOfficeSupportMappings(),
      ]);

    const officeCollections =
      packages.length ||
      estates.length ||
      buildings.length ||
      homes.length ||
      devices.length ||
      wallets.length ||
      analytics.length ||
      documents.length ||
      supportMappings.length
        ? {
            packages,
            estates,
            buildings,
            homes,
            devices,
            wallets,
            analytics,
            documents,
            support_mappings: supportMappings,
          }
        : createOfficeSeedData();

    const [report, leads, notifications, adminUsers, audit, traces] = await Promise.all([
      this.getReportingSummary(),
      this.listLeads(),
      this.listNotifications(500),
      this.listAdminUsers(),
      this.listAuditEvents(200),
      this.listTraces(200),
    ]);

    return buildOfficeSnapshot({
      ...officeCollections,
      leads,
      report,
      notifications,
      adminUsers,
      audit,
      traces,
    });
  }

  async getReportingSummary() {
    const [leads, demos, notifications, proposals] = await Promise.all([
      this.listLeads(),
      this.client.get("/demos?select=id,status,scheduled_for"),
      this.client.get("/notifications?select=id,type"),
      this.client.get("/proposals?select=id,status"),
    ]);
    const totalLeads = leads.length || 1;
    const salesReady = leads.filter((lead) => ["sales", "booked", "closed"].includes(lead.status)).length;
    const scoredLeads = leads.filter((lead) => Number.isFinite(Number(lead.score)) && Number(lead.score) > 0);
    const hotLeads = leads.filter((lead) => Number(lead.score || 0) >= 70).length;
    const upcomingDemos = demos.data
      .filter((demo) => demo.scheduled_for)
      .sort((a, b) => String(a.scheduled_for).localeCompare(String(b.scheduled_for)))
      .slice(0, 5);

    return {
      totals: {
        leads: leads.length,
        demos: demos.data.length,
        escalations: notifications.data.filter((item) => item.type === "founder_escalation").length,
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
      demos_booked: demos.data.filter((demo) => ["requested", "pending", "confirmed"].includes(demo.status)).length,
      demos_confirmed: demos.data.filter((demo) => demo.status === "confirmed").length,
      upcoming_demos: upcomingDemos,
      proposals_total: proposals.data.length,
      proposals_sent: proposals.data.filter((item) => ["sent", "accepted"].includes(item.status)).length,
      deals_won: leads.filter((lead) => (lead.stage || lead.commercial_stage) === "won").length,
      deals_lost: leads.filter((lead) => (lead.stage || lead.commercial_stage) === "lost").length,
    };
  }

  async stats() {
    const [
      leads,
      conversations,
      demos,
      proposals,
      notifications,
      traces,
      adminUsers,
      auditEvents,
      estates,
      packages,
      buildings,
      homes,
      devices,
      wallets,
      analytics,
      documents,
      supportMappings,
    ] = await Promise.all([
      this.client.get("/leads?select=id"),
      this.client.get("/conversations?select=id"),
      this.client.get("/demos?select=id"),
      this.client.get("/proposals?select=id"),
      this.client.get("/notifications?select=id"),
      this.client.get("/traces?select=id"),
      this.client.get("/admin_users?select=id"),
      this.client.get("/audit_events?select=id"),
      this.safeGet("/office_estates?select=id"),
      this.safeGet("/office_packages?select=id"),
      this.safeGet("/office_buildings?select=id"),
      this.safeGet("/office_homes?select=id"),
      this.safeGet("/office_devices?select=id"),
      this.safeGet("/office_wallets?select=id"),
      this.safeGet("/office_analytics?select=id"),
      this.safeGet("/office_documents?select=id"),
      this.safeGet("/office_support_mappings?select=id"),
    ]);

    return {
      leads: leads.data.length,
      conversations: conversations.data.length,
      demos: demos.data.length,
      proposals: proposals.data.length,
      notifications: notifications.data.length,
      traces: traces.data.length,
      admin_users: adminUsers.data.length,
      audit_events: auditEvents.data.length,
      estates: estates.length,
      packages: packages.length,
      buildings: buildings.length,
      homes: homes.length,
      devices: devices.length,
      wallets: wallets.length,
      analytics: analytics.length,
      documents: documents.length,
      support_mappings: supportMappings.length,
    };
  }
}

module.exports = {
  SupabaseLeadAgentsStore,
};
