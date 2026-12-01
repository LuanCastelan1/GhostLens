-- ============================================================================
-- GhostLens • Usage / cost log
-- Rode no SQL Editor do Supabase (projeto mbelyevitfksmknlyhgr)
--
-- Cada geração grava:
--   créditos cobrados do cliente, custo real do provedor, tempo de GPU,
--   instância, status e metadados da tarefa.
-- O cliente só vê as próprias linhas; o servidor grava com service_role.
-- ============================================================================

create extension if not exists pgcrypto;

create table if not exists public.ghost_generations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  user_email text,
  persona_id text,
  persona_name text,
  workflow_key text not null,
  provider text,
  task_id text,
  status text not null default 'processing',
  credits_charged numeric(12, 2) not null default 0,
  price_brl numeric(12, 2) generated always as (credits_charged * 0.01) stored,
  provider_coins numeric(14, 4),
  provider_cost_usd numeric(14, 6),
  charged_point numeric(14, 4),
  task_cost_time numeric(14, 3),
  instance_type text,
  speed_mode text,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists ghost_generations_user_idx
  on public.ghost_generations (user_id, created_at desc);
create index if not exists ghost_generations_task_idx
  on public.ghost_generations (task_id);
create index if not exists ghost_generations_workflow_idx
  on public.ghost_generations (workflow_key, created_at desc);

alter table public.ghost_generations enable row level security;

drop policy if exists "ghost_generations_select_own" on public.ghost_generations;
create policy "ghost_generations_select_own"
  on public.ghost_generations for select
  using (auth.uid() = user_id);

revoke all on public.ghost_generations from public;
revoke all on public.ghost_generations from anon;
revoke insert, update, delete on public.ghost_generations from authenticated;
grant select on public.ghost_generations to authenticated;
grant all on public.ghost_generations to service_role;

comment on table public.ghost_generations is
  'Log de gerações do GhostLens: créditos cobrados, custo/tempo do provedor e status.';

-- Exemplos de consulta para a tabela de preços/margem:
-- select workflow_key,
--        count(*) as geracoes,
--        sum(credits_charged) as creditos,
--        sum(price_brl) as receita_brl,
--        sum(provider_cost_usd) as custo_usd,
--        avg(task_cost_time) as tempo_medio_seg
--   from public.ghost_generations
--  where status = 'success'
--  group by workflow_key
--  order by creditos desc;
--
-- select date_trunc('day', created_at) as dia,
--        sum(price_brl) as receita_brl,
--        sum(provider_cost_usd) as custo_usd
--   from public.ghost_generations
--  where status = 'success'
--  group by 1
--  order by 1 desc;
