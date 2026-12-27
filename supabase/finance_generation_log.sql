begin;

create table if not exists public.ghost_generations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  user_email text,
  persona_id text,
  persona_name text,
  workflow_key text not null,
  provider text not null,
  task_id text,
  status text not null check (status in ('processing', 'success', 'failed', 'rejected')),
  credits_charged numeric not null default 0 check (credits_charged >= 0),
  provider_coins numeric,
  provider_cost_usd numeric,
  charged_point numeric,
  task_cost_time numeric,
  instance_type text,
  speed_mode text,
  error_message text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create unique index if not exists ghost_generations_task_id
  on public.ghost_generations (task_id) where task_id is not null;
create index if not exists ghost_generations_finance_date
  on public.ghost_generations (completed_at, id)
  where status in ('success', 'failed');
alter table public.ghost_generations enable row level security;
revoke all on public.ghost_generations from public, anon, authenticated;
grant select, insert, update on public.ghost_generations to service_role;
notify pgrst, 'reload schema';
commit;
