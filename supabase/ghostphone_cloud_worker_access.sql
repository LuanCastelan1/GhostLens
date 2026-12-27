-- The VPS signs in as a dedicated node instead of holding the Supabase service key.
create or replace function public.claim_ghostphone_cloud_persona(worker_node text)
returns setof public.ghostphone_cloud_personas
language sql security definer set search_path = '' as $$
  with next_persona as (
    select id from public.ghostphone_cloud_personas
    where worker_node = (auth.jwt()->'app_metadata'->>'ghostphone_node')
      and ((status = 'queued' and node_id is null)
           or (status = 'provisioning' and node_id = worker_node and claimed_until <= now()))
    order by requested_at limit 1 for update skip locked
  )
  update public.ghostphone_cloud_personas p
  set status = 'provisioning', node_id = worker_node, claimed_until = now() + interval '5 minutes'
  from next_persona n where p.id = n.id returning p.*;
$$;

grant select on public.ghostphone_cloud_personas to authenticated;
grant update (status, claimed_until, power, wake_requested_at, viewer_until) on public.ghostphone_cloud_personas to authenticated;
grant execute on function public.claim_ghostphone_cloud_persona(text) to authenticated;

drop policy if exists ghostphone_worker_select on public.ghostphone_cloud_personas;
create policy ghostphone_worker_select on public.ghostphone_cloud_personas
  for select to authenticated using (node_id = (auth.jwt()->'app_metadata'->>'ghostphone_node'));

drop policy if exists ghostphone_worker_update on public.ghostphone_cloud_personas;
create policy ghostphone_worker_update on public.ghostphone_cloud_personas
  for update to authenticated using (node_id = (auth.jwt()->'app_metadata'->>'ghostphone_node'))
  with check (node_id = (auth.jwt()->'app_metadata'->>'ghostphone_node'));
