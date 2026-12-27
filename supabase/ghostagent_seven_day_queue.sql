begin;

alter table public.ghostagent_production_jobs
  drop constraint ghostagent_production_jobs_task_index_check,
  add constraint ghostagent_production_jobs_task_index_check check (task_index between 0 and 6);

create or replace function public.ghostagent_stage_production(
  plan public.ghostagent_plans, settings public.ghostagent_production_settings
) returns void language sql security invoker set search_path = '' as $$
  insert into public.ghostagent_production_jobs
    (user_id, persona_key, platform, profile_handle, week_of, task_index, task, voice_id, export_fps)
  select plan.user_id, plan.persona_key, plan.platform, plan.profile_handle, plan.week_of,
         (entry.ordinality - 1)::integer, entry.task, nullif(plan.strategy->>'voice_id', ''),
         case when settings.interpolate_60fps then 60 else 30 end
  from jsonb_array_elements(plan.tasks) with ordinality as entry(task, ordinality)
  where settings.enabled and entry.ordinality <= 7
    and coalesce(entry.task->>'stage', 'planned') in ('planned', 'producing')
    and not (
      plan.strategy->>'warmup' = 'true' and plan.strategy->>'warmup_day' = '1'
      and entry.task->>'day' = '0'
    )
  on conflict do nothing;
$$;

commit;
