begin;
set local lock_timeout='4s';
alter table public.ghostphone_cloud_personas
 add column if not exists camera boolean not null default false,
 add column if not exists camera_image text;
create or replace function public.reserve_ghostphone_camera_v1(owner_id uuid,profile_name text,plan_label text,request_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb; fresh boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,4419));
 fresh := not exists(select 1 from public.ghostphone_cloud_personas where id=request_id);
 result := public.reserve_ghostphone_persona(owner_id,profile_name,plan_label,request_id);
 if fresh and result->>'id'=request_id::text and lower(trim(profile_name)) not in ('leninha','leninha lima') then
  update public.ghostphone_cloud_personas set camera=true,camera_image='ghostphone-camera:v1'
  where id=request_id and user_id=owner_id and status='queued' and node_id is null;
  if not found then raise exception 'camera reservation failed'; end if;
 end if;
 return result;
end;
$$;
revoke all on function public.reserve_ghostphone_camera_v1(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.reserve_ghostphone_camera_v1(uuid,text,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
select camera,count(*) from public.ghostphone_cloud_personas group by camera;
