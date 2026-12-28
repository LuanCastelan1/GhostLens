-- Fila do agente Pilot no GhostPhone (aquecimento, engajamento, status,
-- certificado, comentarios pos-selo). Rodar uma vez no Supabase.
-- Idempotencia: unique(user_id, idempotency_key) impede executar 2x.
begin;

create table if not exists public.ghostphone_agent_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  persona_id uuid not null references public.ghostphone_cloud_personas(id) on delete cascade,
  kind text not null check (kind in (
    'warmup_day','engagement_likes','engagement_interest',
    'account_status','certificate','comments_reply')),
  handle text not null default '',
  params jsonb not null default '{}'::jsonb,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  status text not null default 'awaiting_confirmation' check (status in (
    'awaiting_confirmation','queued','running','done','partial','blocked','failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create index if not exists ghostphone_agent_tasks_persona_idx
  on public.ghostphone_agent_tasks(persona_id, created_at desc);
create index if not exists ghostphone_agent_tasks_status_idx
  on public.ghostphone_agent_tasks(status, created_at);

alter table public.ghostphone_agent_tasks enable row level security;
revoke all on public.ghostphone_agent_tasks from public, anon, authenticated;
grant select, insert, update on public.ghostphone_agent_tasks to service_role;

commit;
