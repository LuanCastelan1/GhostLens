begin;
create table public.ghostagent_previews(
 id uuid primary key default gen_random_uuid(),
 owner uuid not null references auth.users on delete cascade,
 phone uuid not null references public.ghostphone_cloud_personas on delete cascade,
 filename text not null check(filename ~ '^[a-zA-Z0-9_-]{1,140}\.(jpg|jpeg|png|mp4)$'),
 requested timestamptz not null default now(),
 state text not null default 'pending' check(state in ('pending','claimed','opened','failed'))
);
alter table public.ghostagent_previews enable row level security;
revoke all on public.ghostagent_previews from public,anon,authenticated;
grant select on public.ghostagent_previews to authenticated;
create policy own_previews on public.ghostagent_previews for select to authenticated using(owner=auth.uid());
create function public.ghostagent_request_preview(device uuid, persona text, network text, handle text, monday date, idx integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare request_id uuid;
begin
 insert into public.ghostagent_previews(owner,phone,filename)
 select j.user_id,p.id,j.gallery_filename from public.ghostagent_production_jobs j
 join public.ghostphone_cloud_personas p on p.user_id=j.user_id and p.id=device
 where j.user_id=auth.uid() and j.persona_key=persona and j.platform=network and j.profile_handle=handle
 and j.week_of=monday and j.task_index=idx and j.task->>'day_approved'='true'
 and j.status in ('needs_review','ready_for_manual_post') and j.gallery_filename is not null
 and p.power='running' and p.viewer_until>now()
 returning id into request_id;
 if request_id is null then raise exception 'preview_unavailable'; end if;
 return request_id;
end $$;
create function public.ghostagent_take_preview()
returns table(ticket uuid,device uuid,media text) language sql security definer set search_path='' as $$
 update public.ghostagent_previews q set state='claimed'
 where q.id=(select r.id from public.ghostagent_previews r join public.ghostphone_cloud_personas p
 on p.id=r.phone and p.user_id=r.owner where p.node_id=auth.jwt()->'app_metadata'->>'ghostphone_node'
 and p.power='running' and p.viewer_until>now() and r.state='pending' and r.requested>now()-interval '60 seconds'
 order by r.requested limit 1 for update of r skip locked)
 returning q.id,q.phone,q.filename;
$$;
create function public.ghostagent_end_preview(ticket uuid,opened boolean)
returns void language sql security definer set search_path='' as $$
 update public.ghostagent_previews q set state=case when opened then 'opened' else 'failed' end
 from public.ghostphone_cloud_personas p where q.id=ticket and q.state='claimed' and q.phone=p.id
 and p.node_id=auth.jwt()->'app_metadata'->>'ghostphone_node';
$$;
revoke all on function public.ghostagent_request_preview(uuid,text,text,text,date,integer),public.ghostagent_take_preview(),public.ghostagent_end_preview(uuid,boolean) from public,anon;
grant execute on function public.ghostagent_request_preview(uuid,text,text,text,date,integer),public.ghostagent_take_preview(),public.ghostagent_end_preview(uuid,boolean) to authenticated;
commit;
