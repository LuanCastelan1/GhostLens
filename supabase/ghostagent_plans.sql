create table if not exists public.ghostagent_plans (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  persona_key text not null check (char_length(persona_key) between 1 and 120),
  platform text not null check (platform in ('instagram', 'tiktok')),
  profile_handle text not null check (profile_handle ~ '^[a-z0-9_.]{1,30}$'),
  week_of date not null,
  strategy jsonb not null check (jsonb_typeof(strategy) = 'object' and octet_length(strategy::text) <= 8000),
  tasks jsonb not null default '[]' check (jsonb_typeof(tasks) = 'array' and octet_length(tasks::text) <= 32000),
  updated_at timestamptz not null default now(),
  primary key (user_id, persona_key, platform, profile_handle, week_of)
);

alter table public.ghostagent_plans enable row level security;
drop policy if exists ghostagent_plans_owner on public.ghostagent_plans;
create policy ghostagent_plans_owner on public.ghostagent_plans
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke all on public.ghostagent_plans from anon;
grant select, insert, update on public.ghostagent_plans to authenticated;
