begin;

create table if not exists public.ghost_external_jobs (
  user_id uuid not null references auth.users(id),
  request_id uuid not null,
  model text not null,
  fingerprint text not null,
  credits integer not null check (credits > 0),
  state text not null default 'submitting' check (state in ('submitting','processing','success','failed')),
  provider_id text,
  media_url text,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);
alter table public.ghost_external_jobs enable row level security;
revoke all on public.ghost_external_jobs from anon, authenticated;
grant select, update on public.ghost_external_jobs to service_role;

create or replace function public.reserve_ghost_external_job(
  p_user uuid, p_request uuid, p_model text, p_fingerprint text, p_credits integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  job public.ghost_external_jobs;
  wallet_balance numeric;
  charge_amount numeric := p_credits::numeric / 100;
begin
  insert into public.ghost_external_jobs (user_id, request_id, model, fingerprint, credits)
    values (p_user, p_request, p_model, p_fingerprint, p_credits)
    on conflict do nothing returning * into job;
  if not found then
    select * into strict job from public.ghost_external_jobs
      where user_id = p_user and request_id = p_request;
    return jsonb_build_object('existing', true, 'matches', job.fingerprint = p_fingerprint, 'job', to_jsonb(job));
  end if;

  update public.ghost_wallets
    set balance = balance - charge_amount, total_spent = coalesce(total_spent, 0) + charge_amount, updated_at = now()
    where user_id = p_user and balance >= charge_amount returning balance into wallet_balance;
  if not found then
    delete from public.ghost_external_jobs where user_id = p_user and request_id = p_request;
    select balance into wallet_balance from public.ghost_wallets where user_id = p_user;
    return jsonb_build_object('insufficient', true, 'balance', coalesce(wallet_balance, 0));
  end if;
  insert into public.ghost_transactions (user_id, tipo, valor, status, detalhes)
    values (p_user, 'debito', charge_amount, 'concluido',
      jsonb_build_object('request_id', p_request, 'model', p_model, 'source', 'ghost_external'));
  return jsonb_build_object('job', to_jsonb(job));
end;
$$;

create or replace function public.finish_ghost_external_job(
  p_user uuid, p_request uuid, p_success boolean, p_media_url text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  job public.ghost_external_jobs;
  refund_amount numeric;
begin
  select * into strict job from public.ghost_external_jobs
    where user_id = p_user and request_id = p_request for update;
  if job.state in ('success','failed') then return to_jsonb(job); end if;

  if not p_success then
    refund_amount := job.credits::numeric / 100;
    update public.ghost_wallets
      set balance = balance + refund_amount,
          total_spent = greatest(0, coalesce(total_spent, 0) - refund_amount), updated_at = now()
      where user_id = p_user;
    if not found then raise exception 'wallet missing'; end if;
    insert into public.ghost_transactions (user_id, tipo, valor, status, detalhes)
      values (p_user, 'estorno', refund_amount, 'concluido',
        jsonb_build_object('request_id', p_request, 'model', job.model, 'source', 'ghost_external'));
  end if;

  update public.ghost_external_jobs
    set state = case when p_success then 'success' else 'failed' end, media_url = p_media_url
    where user_id = p_user and request_id = p_request returning * into job;
  return to_jsonb(job);
end;
$$;

revoke all on function public.reserve_ghost_external_job(uuid,uuid,text,text,integer) from public, anon, authenticated;
revoke all on function public.finish_ghost_external_job(uuid,uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.reserve_ghost_external_job(uuid,uuid,text,text,integer) to service_role;
grant execute on function public.finish_ghost_external_job(uuid,uuid,boolean,text) to service_role;
notify pgrst, 'reload schema';

commit;
