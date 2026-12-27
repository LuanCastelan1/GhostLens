begin;

alter table public.ghostagent_production_jobs
  drop constraint ghostagent_production_jobs_status_check,
  add constraint ghostagent_production_jobs_status_check
    check (status in ('awaiting_engine', 'paused', 'processing', 'needs_review', 'ready_for_manual_post')),
  add column reserved_credits integer not null default 0 check (reserved_credits >= 0),
  add column spent_credits integer not null default 0 check (spent_credits >= 0),
  add column provider_cost_usd numeric(14,6) check (provider_cost_usd >= 0),
  add column claimed_at timestamptz,
  add column gallery_filename text;

create or replace function public.ghostagent_sync_production() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.ghostagent_production_jobs
  set status = case when new.enabled then 'awaiting_engine' else 'paused' end,
      export_fps = case when new.interpolate_60fps then 60 else 30 end
  where user_id = new.user_id and persona_key = new.persona_key
    and status in ('awaiting_engine', 'paused');
  return new;
end;
$$;

create function public.ghostagent_claim_production(
  target_user uuid, target_persona text, target_week date, required_credits integer
) returns setof public.ghostagent_production_jobs
language plpgsql set search_path = '' as $$
declare
  weekly_limit integer;
  committed_credits bigint;
begin
  if required_credits is null or required_credits <= 0 then
    raise exception 'invalid_production_quote';
  end if;

  select weekly_media_credits into weekly_limit
  from public.ghostagent_production_settings
  where user_id = target_user and persona_key = target_persona and enabled
  for update;
  if not found then return; end if;

  select coalesce(sum(greatest(reserved_credits, spent_credits)), 0)
  into committed_credits
  from public.ghostagent_production_jobs
  where user_id = target_user and persona_key = target_persona and week_of = target_week;
  if committed_credits + required_credits > weekly_limit then return; end if;

  return query
  with next_job as (
    select platform, profile_handle, task_index
    from public.ghostagent_production_jobs
    where user_id = target_user and persona_key = target_persona
      and week_of = target_week and status = 'awaiting_engine'
      and voice_id is not null
    order by created_at, platform, profile_handle, task_index
    limit 1
    for update skip locked
  )
  update public.ghostagent_production_jobs as job
  set status = 'processing', reserved_credits = required_credits, claimed_at = now()
  from next_job
  where job.user_id = target_user and job.persona_key = target_persona
    and job.week_of = target_week and job.platform = next_job.platform
    and job.profile_handle = next_job.profile_handle and job.task_index = next_job.task_index
  returning job.*;
end;
$$;

grant select on public.ghostagent_production_settings to service_role;
grant select, update on public.ghostagent_production_jobs to service_role;
revoke all on function public.ghostagent_claim_production(uuid, text, date, integer)
  from public, anon, authenticated;
grant execute on function public.ghostagent_claim_production(uuid, text, date, integer)
  to service_role;

commit;
