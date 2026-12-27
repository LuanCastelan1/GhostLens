create table if not exists public.ghostagent_llm_usage (
  generation_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  persona_key text not null,
  component text not null check (component in ('pilot', 'autonomous')),
  model text not null,
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cost_usd numeric(18, 10) check (cost_usd >= 0),
  created_at timestamptz not null default now()
);

alter table public.ghostagent_llm_usage enable row level security;
revoke all on public.ghostagent_llm_usage from anon, authenticated, public;
grant select, insert on public.ghostagent_llm_usage to service_role;

create index if not exists ghostagent_llm_usage_persona_date
  on public.ghostagent_llm_usage (user_id, persona_key, created_at desc);

create or replace view public.ghostagent_llm_weekly
with (security_invoker = true) as
select user_id, persona_key, component,
       date_trunc('week', created_at at time zone 'America/Sao_Paulo')::date as week_of,
       count(*) as requests,
       sum(input_tokens) as input_tokens,
       sum(output_tokens) as output_tokens,
       sum(cost_usd) as cost_usd,
       count(*) filter (where cost_usd is null) as requests_without_cost
from public.ghostagent_llm_usage
group by 1, 2, 3, 4;

revoke all on public.ghostagent_llm_weekly from anon, authenticated, public;
grant select on public.ghostagent_llm_weekly to service_role;
