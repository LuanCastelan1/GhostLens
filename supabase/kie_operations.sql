begin;

alter table public.ghost_external_jobs
  add column if not exists provider_credits numeric check (provider_credits > 0),
  add column if not exists provider_submitted_at timestamptz;

create index if not exists ghost_external_jobs_active
  on public.ghost_external_jobs (state, provider_submitted_at)
  where state in ('submitting', 'processing') and provider_credits is not null;

create or replace function public.kie_pending_credits(p_observed_at timestamptz)
returns numeric language sql stable set search_path = public as $$
  select coalesce(sum(provider_credits), 0)
  from public.ghost_external_jobs
  where state in ('submitting', 'processing')
    and provider_credits is not null
    and (provider_submitted_at is null or provider_submitted_at >= p_observed_at);
$$;

create or replace function public.reserve_kie_external_job(
  p_user uuid, p_request uuid, p_model text, p_fingerprint text, p_credits integer,
  p_provider_credits numeric, p_provider_balance numeric, p_observed_at timestamptz
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  existing_job public.ghost_external_jobs;
  reservation jsonb;
begin
  if p_provider_credits is null or p_provider_credits <= 0 or p_provider_balance is null or
     p_provider_balance < 0 or p_observed_at is null or
     p_observed_at < clock_timestamp() - interval '30 seconds' then
    return jsonb_build_object('provider_unavailable', true);
  end if;

  perform pg_advisory_xact_lock(402114, 1);
  select * into existing_job from public.ghost_external_jobs
    where user_id = p_user and request_id = p_request;
  if found then
    return jsonb_build_object('existing', true, 'matches', existing_job.fingerprint = p_fingerprint, 'job', to_jsonb(existing_job));
  end if;

  if p_provider_balance - public.kie_pending_credits(p_observed_at) < p_provider_credits then
    return jsonb_build_object('provider_insufficient', true);
  end if;

  reservation := public.reserve_ghost_external_job(p_user, p_request, p_model, p_fingerprint, p_credits);
  if reservation ? 'job' and not coalesce((reservation->>'existing')::boolean, false) then
    update public.ghost_external_jobs set provider_credits = p_provider_credits
      where user_id = p_user and request_id = p_request;
  end if;
  return reservation;
end;
$$;

revoke all on function public.kie_pending_credits(timestamptz) from public, anon, authenticated;
revoke all on function public.reserve_kie_external_job(uuid,uuid,text,text,integer,numeric,numeric,timestamptz) from public, anon, authenticated;
grant execute on function public.kie_pending_credits(timestamptz) to service_role;
grant execute on function public.reserve_kie_external_job(uuid,uuid,text,text,integer,numeric,numeric,timestamptz) to service_role;
notify pgrst, 'reload schema';

commit;
