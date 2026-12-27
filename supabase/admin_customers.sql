begin;

create table if not exists public.ghost_customer_admin_events (
  id uuid primary key,
  actor_id uuid not null,
  customer_id uuid not null,
  kind text not null check (kind in ('partner_credit', 'recovery_sent', 'suspended', 'reactivated', 'deleted')),
  amount_cents integer check (amount_cents > 0),
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists ghost_customer_admin_events_customer_date
  on public.ghost_customer_admin_events (customer_id, created_at desc);
alter table public.ghost_customer_admin_events enable row level security;
revoke all on public.ghost_customer_admin_events from public, anon, authenticated;
grant select, insert on public.ghost_customer_admin_events to service_role;

create table if not exists public.ghost_customer_lora_orders (
  payment_reference text primary key check (length(payment_reference) between 3 and 160),
  customer_id uuid not null,
  actor_id uuid not null,
  quantity integer not null check (quantity between 1 and 100),
  recorded_at timestamptz not null default now()
);
create index if not exists ghost_customer_lora_orders_customer
  on public.ghost_customer_lora_orders (customer_id);
alter table public.ghost_customer_lora_orders enable row level security;
revoke all on public.ghost_customer_lora_orders from public, anon, authenticated;
grant select, insert on public.ghost_customer_lora_orders to service_role;

create or replace function public.admin_customer_by_email(p_email text)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from auth.users
  where lower(email) = lower(btrim(p_email)) and deleted_at is null
  limit 1;
$$;

create or replace function public.admin_credit_partner(
  p_actor uuid, p_customer uuid, p_request uuid, p_cents integer, p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous public.ghost_customer_admin_events%rowtype;
  new_balance numeric;
begin
  if p_actor is null or p_customer is null or p_request is null
    or p_cents is null or p_cents not between 1 and 1000000
    or p_reason is null or length(btrim(p_reason)) not between 3 and 300 then
    return jsonb_build_object('error', 'invalid_credit');
  end if;

  insert into public.ghost_customer_admin_events (id, actor_id, customer_id, kind, amount_cents, reason)
  values (p_request, p_actor, p_customer, 'partner_credit', p_cents, btrim(p_reason))
  on conflict (id) do nothing;
  if not found then
    select * into previous from public.ghost_customer_admin_events where id = p_request;
    if previous.actor_id <> p_actor or previous.customer_id <> p_customer or previous.kind <> 'partner_credit'
      or previous.amount_cents is distinct from p_cents or previous.reason is distinct from btrim(p_reason) then
      return jsonb_build_object('error', 'request_conflict');
    end if;
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  insert into public.ghost_wallets (user_id, balance, updated_at)
  values (p_customer, p_cents::numeric / 100, now())
  on conflict (user_id) do update set
    balance = coalesce(ghost_wallets.balance, 0) + excluded.balance,
    updated_at = now()
  returning balance into new_balance;
  return jsonb_build_object('ok', true, 'balance', new_balance);
end;
$$;

revoke all on function public.admin_customer_by_email(text) from public, anon, authenticated;
revoke all on function public.admin_credit_partner(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.admin_customer_by_email(text) to service_role;
grant execute on function public.admin_credit_partner(uuid, uuid, uuid, integer, text) to service_role;
notify pgrst, 'reload schema';
commit;
