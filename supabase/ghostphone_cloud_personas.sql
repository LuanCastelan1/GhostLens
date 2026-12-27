-- Estado privado do provisionamento na nuvem.
create table if not exists public.ghostphone_cloud_personas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (char_length(name) between 1 and 80),
  status text not null default 'queued' check (status in ('queued','provisioning','stopped','failed')),
  requested_at timestamptz not null default now(),
  claimed_until timestamptz,
  node_id text,
  check ((status = 'provisioning') = (claimed_until is not null))
);

alter table public.ghostphone_cloud_personas drop constraint if exists ghostphone_cloud_personas_user_id_key;
create index if not exists ghostphone_cloud_personas_owner_idx on public.ghostphone_cloud_personas(user_id);

alter table public.ghostphone_cloud_personas enable row level security;
revoke all on public.ghostphone_cloud_personas from public, anon, authenticated;
grant select, insert, update on public.ghostphone_cloud_personas to service_role;

create or replace function public.claim_ghostphone_cloud_persona(worker_node text)
returns setof public.ghostphone_cloud_personas
language sql security invoker set search_path = public as $$
  with next_persona as (
    select id from public.ghostphone_cloud_personas
    where (status = 'queued' and node_id is null)
       or (status = 'provisioning' and node_id = worker_node and claimed_until <= now())
    order by requested_at
    limit 1 for update skip locked
  )
  update public.ghostphone_cloud_personas p
  set status = 'provisioning', node_id = worker_node, claimed_until = now() + interval '5 minutes'
  from next_persona n where p.id = n.id returning p.*;
$$;
revoke all on function public.claim_ghostphone_cloud_persona(text) from public, anon, authenticated;
grant execute on function public.claim_ghostphone_cloud_persona(text) to service_role;

create or replace function public.ghostphone_plan_limits(plan_label text)
returns table (personas integer, active integer)
language sql immutable security invoker set search_path = public as $$
  values (case plan_label when 'Starter' then 2 when 'Pro Criador' then 6 when 'Enterprise' then 15 else 0 end,
          case plan_label when 'Starter' then 1 when 'Pro Criador' then 2 when 'Enterprise' then 5 else 0 end);
$$;

create or replace function public.reserve_ghostphone_persona(owner_id uuid, profile_name text, plan_label text, request_id uuid)
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  allowed integer;
  saved public.ghostphone_cloud_personas;
begin
  select l.personas into allowed from public.ghostphone_plan_limits(plan_label) l;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 4419));
  select * into saved from public.ghostphone_cloud_personas where id = request_id and user_id = owner_id;
  if not found then
    if (select count(*) from public.ghostphone_cloud_personas where user_id = owner_id) >= allowed then
      return jsonb_build_object('error','limit','limit',allowed);
    end if;
    insert into public.ghostphone_cloud_personas(id, user_id, name)
      values (request_id, owner_id, profile_name) returning * into saved;
  end if;
  return jsonb_build_object('id', saved.id, 'name', saved.name, 'status', saved.status);
end;
$$;

revoke all on function public.ghostphone_plan_limits(text), public.reserve_ghostphone_persona(uuid,text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.ghostphone_plan_limits(text), public.reserve_ghostphone_persona(uuid,text,text,uuid)
  to service_role;
