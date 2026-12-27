begin;
create table if not exists public.ghostphone_node_capacity (
  node_id text primary key,
  managed_running integer not null check (managed_running >= 0),
  legacy_running integer not null check (legacy_running >= 0),
  active_slots integer not null check (active_slots > 0),
  sampled_at timestamptz not null default now()
);
alter table public.ghostphone_node_capacity enable row level security;
revoke all on public.ghostphone_node_capacity from public, anon, authenticated;
grant select on public.ghostphone_node_capacity to service_role;

create or replace function public.report_ghostphone_node_capacity(managed integer, legacy integer, slots integer)
returns void language plpgsql security definer set search_path = '' as $$
declare worker_node text := auth.jwt()->'app_metadata'->>'ghostphone_node';
begin
  if worker_node is null or worker_node = '' then
    raise insufficient_privilege using message = 'Missing GhostPhone node';
  end if;
  insert into public.ghostphone_node_capacity(node_id,managed_running,legacy_running,active_slots)
    values(worker_node,managed,legacy,slots)
    on conflict(node_id) do update set managed_running=excluded.managed_running,
      legacy_running=excluded.legacy_running,active_slots=excluded.active_slots,sampled_at=now();
end;
$$;
revoke all on function public.report_ghostphone_node_capacity(integer,integer,integer) from public, anon, authenticated;
grant execute on function public.report_ghostphone_node_capacity(integer,integer,integer) to authenticated;

create table if not exists public.ghostphone_capacity_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  model text not null default 'cax41' check (model='cax41'),
  location text not null default 'hel1' check (location='hel1'),
  currency text not null check (currency in ('EUR','USD')),
  monthly_cost_cents integer not null check (monthly_cost_cents>0),
  budget_cents integer not null check (budget_cents>=monthly_cost_cents),
  waiting_at_request integer not null check (waiting_at_request>0),
  status text not null default 'pending' check (status in ('pending','approved','cancelled')),
  created_at timestamptz not null default now(),
  approved_at timestamptz
);
create unique index if not exists ghostphone_one_open_capacity_request on public.ghostphone_capacity_requests ((true))
  where status in ('pending','approved');
alter table public.ghostphone_capacity_requests enable row level security;
revoke all on public.ghostphone_capacity_requests from public, anon, authenticated;
grant select, insert, update on public.ghostphone_capacity_requests to service_role;

create or replace function public.ghostphone_admin_capacity()
returns jsonb language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'waiting', count(*) filter (where power='waiting'),
    'starting', count(*) filter (where power='starting'),
    'ready', count(*) filter (where power='running'),
    'provisioning', count(*) filter (where status in ('queued','provisioning')),
    'oldest_wait', min(wake_requested_at) filter (where power='waiting'),
    'nodes', (select coalesce(jsonb_agg(to_jsonb(n) order by n.node_id),'[]'::jsonb) from public.ghostphone_node_capacity n)
  ) from public.ghostphone_cloud_personas;
$$;
revoke all on function public.ghostphone_admin_capacity() from public, anon, authenticated;
grant execute on function public.ghostphone_admin_capacity() to service_role;
commit;
