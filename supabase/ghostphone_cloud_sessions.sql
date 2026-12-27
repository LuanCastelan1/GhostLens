alter table public.ghostphone_cloud_personas
  add column if not exists power text not null default 'off' check (power in ('off','waiting','starting','running')),
  add column if not exists wake_requested_at timestamptz,
  add column if not exists viewer_until timestamptz;

create index if not exists ghostphone_cloud_personas_node_power_idx
  on public.ghostphone_cloud_personas(node_id,power,wake_requested_at);

create or replace function public.request_ghostphone_wake(owner_id uuid, persona_id uuid, plan_label text)
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  allowed integer;
  saved public.ghostphone_cloud_personas;
begin
  select l.active into allowed from public.ghostphone_plan_limits(plan_label) l;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 4419));
  select * into saved from public.ghostphone_cloud_personas where id = persona_id and user_id = owner_id for update;
  if not found then return jsonb_build_object('error','not_found'); end if;
  if saved.status <> 'stopped' then return jsonb_build_object('power','preparing'); end if;
  if saved.power = 'off' then
    if (select count(*) from public.ghostphone_cloud_personas where user_id = owner_id and power <> 'off') >= allowed then
      return jsonb_build_object('error','active_limit','limit',allowed);
    end if;
    update public.ghostphone_cloud_personas set power = 'waiting', wake_requested_at = now() where id = persona_id
      returning * into saved;
  end if;
  return jsonb_build_object('power',saved.power);
end;
$$;

revoke all on function public.request_ghostphone_wake(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.request_ghostphone_wake(uuid,uuid,text) to service_role;
