begin;
create table if not exists public.ghostphone_checkout_admissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  plan text not null check (plan in ('solo','pro','agency')),
  slots integer not null check (slots in (1,2,5)),
  state text not null check (state in ('waiting','held','paid','released')),
  queued_at timestamptz not null default now(),
  expires_at timestamptz,
  checkout_id text,
  subscription_id text
);
alter table public.ghostphone_checkout_admissions enable row level security;
revoke all on public.ghostphone_checkout_admissions from public, anon, authenticated;
grant select, insert, update on public.ghostphone_checkout_admissions to service_role;

create or replace function public.reserve_ghostphone_checkout(owner uuid, plan_key text, legacy_slots integer)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
  requested integer := case plan_key when 'solo' then 1 when 'pro' then 2 when 'agency' then 5 else 0 end;
  capacity integer;
  committed integer;
  available integer;
  admission public.ghostphone_checkout_admissions;
begin
  if requested=0 or legacy_slots<0 then raise exception 'invalid_plan'; end if;
  perform pg_advisory_xact_lock(4754198);
  update public.ghostphone_checkout_admissions set state='released'
    where state='held' and checkout_id is null and expires_at<=now();
  select * into admission from public.ghostphone_checkout_admissions where user_id=owner;
  if admission.state='paid' then return jsonb_build_object('state','subscribed'); end if;
  if admission.state='held' then
    if admission.plan<>plan_key then return jsonb_build_object('state','checkout_pending'); end if;
    return to_jsonb(admission);
  end if;
  if admission.id is null then
    insert into public.ghostphone_checkout_admissions(user_id,plan,slots,state)
      values(owner,plan_key,requested,'waiting') returning * into admission;
  elsif admission.state='released' or admission.plan<>plan_key then
    update public.ghostphone_checkout_admissions set plan=plan_key,slots=requested,state='waiting',queued_at=now(),
      expires_at=null,checkout_id=null,subscription_id=null where user_id=owner returning * into admission;
  end if;
  select coalesce(sum(active_slots),0)::int into capacity from public.ghostphone_node_capacity where sampled_at>now()-interval '2 minutes';
  select coalesce(sum(slots),0)::int into committed from public.ghostphone_checkout_admissions where state in ('held','paid');
  available := capacity-committed-legacy_slots;
  if available<requested or exists (
    select 1 from public.ghostphone_checkout_admissions
    where state='waiting' and slots<=available and (queued_at,id)<(admission.queued_at,admission.id)
  ) then return jsonb_build_object('state','waiting'); end if;
  update public.ghostphone_checkout_admissions set id=gen_random_uuid(),state='held',expires_at=now()+interval '40 minutes'
    where user_id=owner returning * into admission;
  return to_jsonb(admission);
end;
$$;
revoke all on function public.reserve_ghostphone_checkout(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.reserve_ghostphone_checkout(uuid,text,integer) to service_role;

alter table public.ghostphone_capacity_requests
  add column if not exists execution_started_at timestamptz,
  add column if not exists hetzner_server_id bigint;

drop index if exists public.ghostphone_one_open_capacity_request;
create unique index ghostphone_one_open_capacity_request on public.ghostphone_capacity_requests ((true))
  where status in ('pending','approved') and hetzner_server_id is null;

create or replace function public.ghostphone_admin_capacity()
returns jsonb language sql stable security invoker set search_path=public as $$
 select jsonb_build_object('waiting',count(*) filter(where power='waiting'),
 'starting',count(*) filter(where power='starting'),'ready',count(*) filter(where power='running'),
 'provisioning',count(*) filter(where status in ('queued','provisioning')),
 'oldest_wait',min(wake_requested_at) filter(where power='waiting'),
 'sales_waiting',(select count(*) from public.ghostphone_checkout_admissions where state='waiting'),
 'nodes',(select coalesce(jsonb_agg(to_jsonb(n) order by n.node_id),'[]'::jsonb) from public.ghostphone_node_capacity n))
 from public.ghostphone_cloud_personas;
$$;
commit;
