-- Email becomes a first-class CRM channel using the existing leads,
-- conversations, lead_channel_states and runtime-settings records.
begin;

alter table public.leads
  add column if not exists whatsapp_phone_status text not null default 'unknown'
    check (whatsapp_phone_status in ('unknown','unverified','confirmed','invalid_recipient','unavailable')),
  add column if not exists email_opted_out boolean not null default false;
alter table public.lead_channel_states add column if not exists email_ownership_revision bigint not null default 0;
alter table public.lead_channel_states add column if not exists email_core_thread_id text;
update public.leads l set whatsapp_phone_status='confirmed'
where l.whatsapp_phone_status='unknown' and l.whatsapp_phone is not null
  and exists(select 1 from public.conversations c where c.lead_id=l.id and c.channel='whatsapp' and c.message_role='user');

create table if not exists public.office_email_send_attempts (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  actor_email text not null,
  client_request_id text not null,
  recipient text not null,
  subject text not null,
  body text not null,
  body_hash text not null check (body_hash ~ '^[0-9a-f]{64}$'),
  inbound_message_id text,
  status text not null default 'pending' check (status in ('pending','provider_accepted','provider_rejected','outcome_unknown','not_sent')),
  delivery_status text not null default 'pending' check (delivery_status in ('pending','sent','delivered','bounced','complained','unknown','rejected','not_sent')),
  provider_email_id text,
  rfc_message_id text,
  failure_reason text,
  dispatch_at timestamptz,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique (lead_id, actor_email, client_request_id)
);
create index if not exists office_email_send_attempts_lead_created_idx
  on public.office_email_send_attempts (lead_id, created_at desc);
create unique index if not exists conversations_email_provider_message_uidx
  on public.conversations (external_message_id) where channel = 'email' and external_message_id is not null;
create unique index if not exists inbound_email_event_id_uidx
  on public.inbound_events (channel, event_type, external_event_id)
  where channel = 'email' and external_event_id is not null;
alter table public.office_email_send_attempts enable row level security;
revoke all on public.office_email_send_attempts from public, anon, authenticated;
revoke delete,truncate,references,trigger on public.office_email_send_attempts from service_role;
grant select, insert, update on public.office_email_send_attempts to service_role;

create table if not exists public.office_email_ownership_requests (
  lead_id uuid not null references public.leads(id) on delete cascade,
  request_id uuid not null,
  action text not null check (action in ('takeover','release','pause_ai','resume_ai')),
  actor_id uuid not null,
  actor_email text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (lead_id, request_id)
);
alter table public.office_email_ownership_requests enable row level security;
revoke all on public.office_email_ownership_requests from public, anon, authenticated;
revoke update,delete,truncate,references,trigger on public.office_email_ownership_requests from service_role;
grant select, insert on public.office_email_ownership_requests to service_role;

create table if not exists public.office_email_inbound_claims (
  provider_email_id text primary key,
  status text not null check (status in ('processing','retryable','completed')),
  lead_id uuid references public.leads(id) on delete set null,
  claimed_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.office_email_inbound_claims enable row level security;
revoke all on public.office_email_inbound_claims from public,anon,authenticated;
revoke delete,truncate,references,trigger on public.office_email_inbound_claims from service_role;
grant select,insert,update on public.office_email_inbound_claims to service_role;

create or replace function public.office_claim_email_inbound(p_provider_email_id text)
returns text language plpgsql security invoker set search_path = '' as $$
declare claim_row public.office_email_inbound_claims%rowtype;
begin
  if p_provider_email_id is null or length(p_provider_email_id) not between 1 and 200 then return 'invalid'; end if;
  insert into public.office_email_inbound_claims(provider_email_id,status) values(p_provider_email_id,'processing') on conflict do nothing;
  if found then return 'claimed'; end if;
  select * into claim_row from public.office_email_inbound_claims where provider_email_id=p_provider_email_id for update;
  if not found then return 'unavailable'; end if;
  if claim_row.status='completed' then return 'duplicate'; end if;
  if claim_row.status='retryable' or claim_row.claimed_at < clock_timestamp()-interval '5 minutes' then
    update public.office_email_inbound_claims set status='processing',claimed_at=clock_timestamp(),updated_at=clock_timestamp()
      where provider_email_id=p_provider_email_id;
    return 'claimed';
  end if;
  return 'in_progress';
end $$;
revoke all on function public.office_claim_email_inbound(text) from public,anon,authenticated;
grant execute on function public.office_claim_email_inbound(text) to service_role;

create or replace function public.office_settle_email_inbound(p_provider_email_id text,p_status text,p_lead uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_status not in ('retryable','completed') then return false; end if;
  update public.office_email_inbound_claims set status=p_status,lead_id=coalesce(p_lead,lead_id),
    completed_at=case when p_status='completed' then clock_timestamp() else null end,updated_at=clock_timestamp()
    where provider_email_id=p_provider_email_id and status='processing';
  return found;
end $$;
revoke all on function public.office_settle_email_inbound(text,text,uuid) from public,anon,authenticated;
grant execute on function public.office_settle_email_inbound(text,text,uuid) to service_role;

create or replace function public.office_transition_email_ownership(
  p_lead uuid, p_action text, p_actor_id uuid, p_actor_email text, p_request_id uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare state_row public.lead_channel_states%rowtype; prior public.office_email_ownership_requests%rowtype; outcome text;
begin
  if p_lead is null or p_action not in ('takeover','release','pause_ai','resume_ai') or p_actor_id is null
     or p_actor_email is null or length(btrim(p_actor_email)) not between 3 and 320 or p_request_id is null then
    raise exception 'invalid email ownership transition' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(160787, pg_catalog.hashtext(p_lead::text || ':email'));
  if not exists (select 1 from public.conversations c where c.lead_id=p_lead and c.channel='email' and c.message_role='user')
     and not exists (select 1 from public.timeline_events t where t.lead_id=p_lead and t.event_type='office_intake_received') then
    return jsonb_build_object('outcome','email_conversation_not_found');
  end if;
  insert into public.lead_channel_states(lead_id,channel,human_status,resume_mode)
    values(p_lead,'email','auto','manual_only') on conflict(lead_id,channel) do nothing;
  select * into state_row from public.lead_channel_states where lead_id=p_lead and channel='email' for update;
  select * into prior from public.office_email_ownership_requests where lead_id=p_lead and request_id=p_request_id;
  if found then
    if prior.action<>p_action or prior.actor_id<>p_actor_id or lower(prior.actor_email)<>lower(p_actor_email) then
      raise exception 'email ownership request identity conflict' using errcode='23505';
    end if;
    return pg_catalog.jsonb_set(prior.result,'{replayed}','true'::jsonb,true);
  end if;
  if p_action='takeover' then
    if state_row.human_status in ('human_active','human_review') then
      outcome := case when lower(coalesce(state_row.human_owner,''))=lower(p_actor_email) then 'already_owned' else 'owned_by_another' end;
    else
      update public.lead_channel_states set human_status='human_active', human_owner=btrim(p_actor_email), ai_paused=true,
        takeover_started_at=clock_timestamp(), takeover_reason='email_staff_takeover', resume_mode='manual_only', email_ownership_revision=email_ownership_revision+1
        where lead_id=p_lead and channel='email' returning * into state_row;
      outcome := 'taken_over';
    end if;
  elsif p_action='release' then
    if state_row.human_status not in ('human_active','human_review') then outcome:='not_owned';
    elsif lower(coalesce(state_row.human_owner,''))<>lower(p_actor_email) then outcome:='not_owner';
    else
      update public.lead_channel_states set human_status='auto',human_owner=null,takeover_started_at=null,
        takeover_reason='email_staff_release',email_ownership_revision=email_ownership_revision+1 where lead_id=p_lead and channel='email' returning * into state_row;
      outcome:='released';
    end if;
  elsif p_action='pause_ai' then
    if state_row.human_status in ('human_active','human_review') and lower(coalesce(state_row.human_owner,''))<>lower(p_actor_email) then outcome:='not_owner';
    elsif state_row.human_status in ('human_active','human_review') then outcome:='not_in_ai_mode';
    else update public.lead_channel_states set ai_paused=true,resume_mode='manual_only',email_ownership_revision=email_ownership_revision+1 where lead_id=p_lead and channel='email' returning * into state_row; outcome:='ai_paused'; end if;
  else
    if state_row.human_status in ('human_active','human_review') and lower(coalesce(state_row.human_owner,''))<>lower(p_actor_email) then outcome:='not_owner';
    elsif state_row.human_status in ('human_active','human_review') then outcome:='human_owns_conversation';
    else update public.lead_channel_states set ai_paused=false,resume_mode='email_ai',email_ownership_revision=email_ownership_revision+1 where lead_id=p_lead and channel='email' returning * into state_row; outcome:='ai_resumed'; end if;
  end if;
  insert into public.office_email_ownership_requests(lead_id,request_id,action,actor_id,actor_email,result)
    values(p_lead,p_request_id,p_action,p_actor_id,lower(btrim(p_actor_email)),jsonb_build_object('outcome',outcome,'replayed',false,
      'state',jsonb_build_object('human_status',state_row.human_status,'human_owner',state_row.human_owner,'ai_paused',state_row.ai_paused,'resume_mode',state_row.resume_mode,'email_ownership_revision',state_row.email_ownership_revision)));
  return (select result from public.office_email_ownership_requests where lead_id=p_lead and request_id=p_request_id);
end $$;
revoke all on function public.office_transition_email_ownership(uuid,text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.office_transition_email_ownership(uuid,text,uuid,text,uuid) to service_role;

create or replace function public.office_authorize_email_dispatch(
  p_send uuid, p_actor_email text, p_ai boolean, p_expected_inbound_id text
) returns text language plpgsql security invoker set search_path = '' as $$
declare send_row public.office_email_send_attempts%rowtype; lead_row public.leads%rowtype; state_row public.lead_channel_states%rowtype; setting_value jsonb;
begin
  select * into send_row from public.office_email_send_attempts where id=p_send for update;
  if not found or send_row.status<>'pending' or send_row.dispatch_at is not null or lower(send_row.actor_email)<>lower(coalesce(p_actor_email,'')) then return 'email_send_claim_unavailable'; end if;
  perform pg_catalog.pg_advisory_xact_lock(160787, pg_catalog.hashtext(send_row.lead_id::text || ':email'));
  select * into lead_row from public.leads where id=send_row.lead_id for update;
  if not found or lower(coalesce(lead_row.email,''))<>lower(send_row.recipient) or lead_row.email_opted_out then return 'email_recipient_or_optout_invalid'; end if;
  select * into state_row from public.lead_channel_states where lead_id=send_row.lead_id and channel='email' for update;
  if not found then return 'email_ownership_unavailable'; end if;
  if exists(select 1 from public.office_email_send_attempts other where other.lead_id=send_row.lead_id and other.id<>p_send
      and (other.status='outcome_unknown' or (other.status='pending' and
        (other.dispatch_at is not null or other.created_at<send_row.created_at or
          (other.created_at=send_row.created_at and other.id<send_row.id))))) then return 'unresolved_send'; end if;
  if p_ai then
    select value into setting_value from public.office_runtime_settings where key='email_autonomous_responses_enabled' for share;
    if not found or jsonb_typeof(setting_value)<>'boolean' or setting_value<>'true'::jsonb then return 'email_autonomy_off'; end if;
    if state_row.human_status in ('human_active','human_review') or state_row.ai_paused or state_row.resume_mode<>'email_ai'
       or lower(send_row.actor_email)<>'oyi_email_autonomy'
       or lead_row.contactability_status<>'allowed' or not (coalesce(lead_row.contactability_channels,'{}') @> array['email']) then return 'email_ai_policy_blocked'; end if;
  else
    if state_row.human_status not in ('human_active','human_review') or lower(coalesce(state_row.human_owner,''))<>lower(p_actor_email) then return 'email_takeover_required'; end if;
  end if;
  if p_ai and (p_expected_inbound_id is null or not exists(
    select 1 from public.conversations c where c.lead_id=send_row.lead_id and c.channel='email'
      and c.message_role='user' and c.external_message_id=p_expected_inbound_id
      and c.id=(select latest.id from public.conversations latest where latest.lead_id=send_row.lead_id
        and latest.channel='email' and latest.message_role='user' order by latest.created_at desc,latest.id desc limit 1)
  )) then return 'email_thread_unverified'; end if;
  if not p_ai and p_expected_inbound_id is null and not exists(
    select 1 from public.timeline_events t where t.lead_id=send_row.lead_id and t.event_type='office_intake_received'
  ) then return 'email_thread_unverified'; end if;
  if not p_ai and p_expected_inbound_id is not null and not exists(
    select 1 from public.conversations c where c.lead_id=send_row.lead_id and c.channel='email' and c.message_role='user'
      and c.external_message_id=p_expected_inbound_id
      and c.id=(select latest.id from public.conversations latest where latest.lead_id=send_row.lead_id
        and latest.channel='email' and latest.message_role='user' order by latest.created_at desc,latest.id desc limit 1)
  ) then return 'email_thread_unverified'; end if;
  update public.office_email_send_attempts set dispatch_at=clock_timestamp() where id=p_send;
  return 'authorized';
end $$;
revoke all on function public.office_authorize_email_dispatch(uuid,text,boolean,text) from public,anon,authenticated;
grant execute on function public.office_authorize_email_dispatch(uuid,text,boolean,text) to service_role;

create or replace function public.office_settle_email_send(p_send uuid,p_status text,p_provider_email_id text,p_rfc_message_id text,p_failure_reason text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_status not in ('provider_accepted','provider_rejected','outcome_unknown','not_sent') then return false; end if;
  update public.office_email_send_attempts set status=p_status,delivery_status=case when p_status='provider_accepted' then 'sent' when p_status='outcome_unknown' then 'unknown' when p_status='provider_rejected' then 'rejected' when p_status='not_sent' then 'not_sent' else 'pending' end,
    provider_email_id=p_provider_email_id,rfc_message_id=p_rfc_message_id,
    failure_reason=p_failure_reason,settled_at=clock_timestamp() where id=p_send and status='pending'
      and ((p_status='not_sent' and dispatch_at is null) or (p_status<>'not_sent' and dispatch_at is not null));
  return found;
end $$;
revoke all on function public.office_settle_email_send(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.office_settle_email_send(uuid,text,text,text,text) to service_role;

commit;
