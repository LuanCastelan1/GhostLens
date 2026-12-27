begin;

create table if not exists public.ghostagent_production_settings (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  persona_key text not null check (char_length(persona_key) between 1 and 120),
  enabled boolean not null default false,
  weekly_media_credits integer not null check (weekly_media_credits between 1 and 1000000),
  interpolate_60fps boolean not null default false,
  primary key (user_id, persona_key)
);

create table if not exists public.ghostagent_production_jobs (
  user_id uuid not null,
  persona_key text not null,
  platform text not null,
  profile_handle text not null,
  week_of date not null,
  task_index integer not null check (task_index between 0 and 4),
  task jsonb not null,
  voice_id text,
  export_fps integer not null check (export_fps in (30, 60)),
  export_width integer not null default 1080 check (export_width = 1080),
  export_height integer not null default 1920 check (export_height = 1920),
  status text not null default 'awaiting_engine'
    check (status in ('awaiting_engine', 'paused')),
  created_at timestamptz not null default now(),
  primary key (user_id, persona_key, platform, profile_handle, week_of, task_index),
  foreign key (user_id, persona_key, platform, profile_handle, week_of)
    references public.ghostagent_plans on delete cascade
);

alter table public.ghostagent_production_settings enable row level security;
alter table public.ghostagent_production_jobs enable row level security;
create policy ghostagent_production_settings_owner on public.ghostagent_production_settings
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy ghostagent_production_jobs_owner on public.ghostagent_production_jobs
  for select to authenticated using (auth.uid() = user_id);
revoke all on public.ghostagent_production_settings, public.ghostagent_production_jobs from public, anon, authenticated;
grant select, insert, update on public.ghostagent_production_settings to authenticated;
grant select on public.ghostagent_production_jobs to authenticated;

create function public.ghostagent_stage_production(
  plan public.ghostagent_plans, settings public.ghostagent_production_settings
) returns void language sql security invoker set search_path = '' as $$
  insert into public.ghostagent_production_jobs
    (user_id, persona_key, platform, profile_handle, week_of, task_index, task, voice_id, export_fps)
  select plan.user_id, plan.persona_key, plan.platform, plan.profile_handle, plan.week_of,
         (entry.ordinality - 1)::integer, entry.task, nullif(plan.strategy->>'voice_id', ''),
         case when settings.interpolate_60fps then 60 else 30 end
  from jsonb_array_elements(plan.tasks) with ordinality as entry(task, ordinality)
  where settings.enabled and entry.ordinality <= 5
    and coalesce(entry.task->>'stage', 'planned') in ('planned', 'producing')
  on conflict do nothing;
$$;

create function public.ghostagent_queue_new_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  settings public.ghostagent_production_settings;
begin
  select * into settings from public.ghostagent_production_settings
    where user_id = new.user_id and persona_key = new.persona_key for update;
  if found then
    perform public.ghostagent_stage_production(new, settings);
  end if;
  return new;
end;
$$;

create trigger ghostagent_queue_plan after insert on public.ghostagent_plans
  for each row execute function public.ghostagent_queue_new_plan();

create function public.ghostagent_sync_production() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.ghostagent_production_jobs
  set status = case when new.enabled then 'awaiting_engine' else 'paused' end,
      export_fps = case when new.interpolate_60fps then 60 else 30 end
  where user_id = new.user_id and persona_key = new.persona_key;
  return new;
end;
$$;

create trigger ghostagent_sync_production_settings
  after insert or update on public.ghostagent_production_settings
  for each row execute function public.ghostagent_sync_production();

create function public.ghostagent_queue_saved_plan(
  target_persona text, target_platform text, target_profile text, target_week date
) returns void language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  plan public.ghostagent_plans;
  settings public.ghostagent_production_settings;
begin
  select * into settings from public.ghostagent_production_settings
    where user_id = owner_id and persona_key = target_persona for update;
  if not found or not settings.enabled then
    raise exception 'production_disabled';
  end if;
  select * into plan from public.ghostagent_plans
    where user_id = owner_id and persona_key = target_persona and platform = target_platform
      and profile_handle = target_profile and week_of = target_week;
  if not found then
    raise exception 'plan_not_found';
  end if;
  perform public.ghostagent_stage_production(plan, settings);
end;
$$;

revoke all on function public.ghostagent_stage_production(public.ghostagent_plans, public.ghostagent_production_settings) from public, anon, authenticated;
revoke all on function public.ghostagent_queue_new_plan() from public, anon, authenticated;
revoke all on function public.ghostagent_sync_production() from public, anon, authenticated;
revoke all on function public.ghostagent_queue_saved_plan(text, text, text, date) from public, anon, authenticated;
grant execute on function public.ghostagent_queue_saved_plan(text, text, text, date) to authenticated;

commit;
