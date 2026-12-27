begin;

create table if not exists public.ghost_media_tool_runs (
  user_id uuid not null references auth.users(id),
  request_id uuid not null,
  tool text not null check (tool in ('metadata_photo','metadata_video','blur_photo','blur_video','fps')),
  period_start timestamptz,
  credits integer not null check (credits >= 0),
  state text not null default 'reserved' check (state in ('reserved','completed','released')),
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);
alter table public.ghost_media_tool_runs enable row level security;
revoke all on public.ghost_media_tool_runs from public, anon, authenticated;
create index if not exists ghost_media_tool_period_idx on public.ghost_media_tool_runs (user_id, period_start, tool) where state <> 'released';

create or replace function public.ghost_media_tool_quote(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  period public.ghostphone_eros_periods;
  quota integer;
  used integer;
begin
  select * into period from public.ghostphone_eros_periods
    where user_id = p_user and starts_at <= now() and ends_at > now()
    order by starts_at desc limit 1;
  quota := case period.plan when 'starter' then 25 when 'pro' then 75 when 'agency' then 200 else 0 end;
  select count(*) into used from public.ghost_media_tool_runs
    where user_id = p_user and period_start = period.starts_at and tool = 'fps' and state <> 'released';
  return jsonb_build_object('subscriber',period.user_id is not null,'fps_remaining',greatest(0,quota-used),'fps_credits',50);
end;
$$;

create or replace function public.reserve_ghost_media_tool(p_user uuid,p_request uuid,p_tool text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  period_start_at timestamptz;
  quote jsonb;
  credits_due integer;
  wallet_balance numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 711));
  if exists (select 1 from public.ghost_media_tool_runs where user_id=p_user and request_id=p_request) then
    return jsonb_build_object('error','duplicate_request');
  end if;
  quote := public.ghost_media_tool_quote(p_user);
  credits_due := case p_tool
    when 'metadata_photo' then case when (quote->>'subscriber')::boolean then 0 else 20 end
    when 'metadata_video' then case when (quote->>'subscriber')::boolean then 0 else 35 end
    when 'blur_photo' then 5
    when 'blur_video' then 5
    when 'fps' then case when (quote->>'fps_remaining')::integer > 0 then 0 else (quote->>'fps_credits')::integer end
    else null end;
  if credits_due is null then return jsonb_build_object('error','invalid_tool'); end if;
  if p_tool='fps' and credits_due=0 then
    select starts_at into period_start_at from public.ghostphone_eros_periods
      where user_id=p_user and starts_at<=now() and ends_at>now() order by starts_at desc limit 1;
  end if;
  if credits_due > 0 then
    update public.ghost_wallets set balance=balance-credits_due::numeric/100,
      total_spent=coalesce(total_spent,0)+credits_due::numeric/100,updated_at=now()
      where user_id=p_user and balance>=credits_due::numeric/100 returning balance into wallet_balance;
    if not found then return jsonb_build_object('error','insufficient_credits','required_credits',credits_due); end if;
    insert into public.ghost_transactions(user_id,tipo,valor,status,detalhes)
      values (p_user,'debito',credits_due::numeric/100,'concluido',jsonb_build_object('source','ghost_media_tool','tool',p_tool,'request_id',p_request));
  end if;
  insert into public.ghost_media_tool_runs(user_id,request_id,tool,period_start,credits)
    values(p_user,p_request,p_tool,period_start_at,credits_due);
  return jsonb_build_object('credits_charged',credits_due,'new_balance',wallet_balance);
end;
$$;

create or replace function public.finish_ghost_media_tool(p_user uuid,p_request uuid,p_ok boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  run public.ghost_media_tool_runs;
  refund numeric;
begin
  update public.ghost_media_tool_runs set state=case when p_ok then 'completed' else 'released' end
    where user_id=p_user and request_id=p_request and state='reserved' returning * into run;
  if not found or p_ok or run.credits=0 then return; end if;
  refund := run.credits::numeric/100;
  update public.ghost_wallets set balance=balance+refund,
    total_spent=greatest(0,coalesce(total_spent,0)-refund),updated_at=now() where user_id=p_user;
  if not found then raise exception 'wallet missing'; end if;
  insert into public.ghost_transactions(user_id,tipo,valor,status,detalhes)
    values(p_user,'estorno',refund,'concluido',jsonb_build_object('source','ghost_media_tool','tool',run.tool,'request_id',p_request));
end;
$$;

revoke all on function public.ghost_media_tool_quote(uuid), public.reserve_ghost_media_tool(uuid,uuid,text), public.finish_ghost_media_tool(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.ghost_media_tool_quote(uuid), public.reserve_ghost_media_tool(uuid,uuid,text), public.finish_ghost_media_tool(uuid,uuid,boolean) to service_role;
notify pgrst,'reload schema';
commit;
