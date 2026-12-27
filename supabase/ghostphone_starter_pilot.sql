begin;
alter table public.ghostphone_checkout_admissions add column if not exists notice_sent_at timestamptz;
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
      expires_at=null,checkout_id=null,subscription_id=null,notice_sent_at=null where user_id=owner returning * into admission;
  end if;
  select coalesce(sum(active_slots),0)::int into capacity from public.ghostphone_node_capacity where sampled_at>now()-interval '2 minutes';
  select coalesce(sum(slots),0)::int into committed from public.ghostphone_checkout_admissions where state in ('held','paid');
  available := capacity-committed-legacy_slots;
  if plan_key<>'solo' or available<requested or exists (
    select 1 from public.ghostphone_checkout_admissions
    where state='waiting' and plan='solo' and slots<=available and (queued_at,id)<(admission.queued_at,admission.id)
  ) then return jsonb_build_object('state','waiting'); end if;
  update public.ghostphone_checkout_admissions set id=gen_random_uuid(),state='held',expires_at=now()+interval '40 minutes'
    where user_id=owner returning * into admission;
  return to_jsonb(admission);
end;
$$;
revoke all on function public.reserve_ghostphone_checkout(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.reserve_ghostphone_checkout(uuid,text,integer) to service_role;

commit;
