begin;

create table if not exists public.ghostphone_eros_periods (
  user_id uuid not null references auth.users(id),
  invoice_id text not null unique,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  plan text not null check (plan in ('starter', 'pro', 'agency')),
  primary key (user_id, starts_at)
);

create table if not exists public.ghostphone_eros_redemptions (
  user_id uuid not null,
  period_start timestamptz not null,
  request_id uuid not null,
  kind text not null check (kind in ('image', 'remake_1080p_10s')),
  state text not null default 'reserved' check (state in ('reserved', 'completed', 'released')),
  task_id text unique,
  primary key (user_id, request_id),
  foreign key (user_id, period_start) references public.ghostphone_eros_periods (user_id, starts_at)
);

alter table public.ghostphone_eros_periods enable row level security;
alter table public.ghostphone_eros_redemptions enable row level security;
revoke all on public.ghostphone_eros_periods, public.ghostphone_eros_redemptions from anon, authenticated;
grant select, insert on public.ghostphone_eros_periods to service_role;
grant select, update on public.ghostphone_eros_redemptions to service_role;

create or replace function public.reserve_ghostphone_eros_bonus(p_user uuid, p_request uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  period public.ghostphone_eros_periods;
  redemption public.ghostphone_eros_redemptions;
  max_uses integer;
begin
  select * into period from public.ghostphone_eros_periods
    where user_id = p_user and starts_at <= now() and ends_at > now()
    order by starts_at desc limit 1 for update;

  select * into redemption from public.ghostphone_eros_redemptions
    where user_id = p_user and request_id = p_request;
  if found then return jsonb_build_object('existing', true, 'task_id', redemption.task_id, 'state', redemption.state); end if;
  if period.user_id is null then return jsonb_build_object('reserved', false); end if;

  max_uses := case
    when p_kind = 'image' then case period.plan when 'agency' then 50 when 'pro' then 30 else 10 end
    when p_kind = 'remake_1080p_10s' and period.plan = 'agency' then 5
    else 0 end;

  if (select count(*) from public.ghostphone_eros_redemptions
    where user_id = p_user and period_start = period.starts_at and kind = p_kind and state <> 'released') >= max_uses
    then return jsonb_build_object('reserved', false);
  end if;

  insert into public.ghostphone_eros_redemptions (user_id, period_start, request_id, kind)
    values (p_user, period.starts_at, p_request, p_kind);
  return jsonb_build_object('reserved', true);
end;
$$;

revoke all on function public.reserve_ghostphone_eros_bonus(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.reserve_ghostphone_eros_bonus(uuid,uuid,text) to service_role;
notify pgrst, 'reload schema';

commit;
