begin;

create or replace function public.debit_ghost_wallet(
  p_amount numeric,
  p_description text default 'Processamento de Mídia GhostLens',
  p_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  wallet_user uuid;
  wallet_balance numeric;
begin
  if p_user_id is not null and coalesce(auth.role(), '') <> 'service_role' then
    return jsonb_build_object('success', false, 'error', 'forbidden');
  end if;

  wallet_user := coalesce(p_user_id, auth.uid());
  if wallet_user is null then
    return jsonb_build_object('success', false, 'error', 'nao_autenticado');
  end if;

  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity')
      or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    return jsonb_build_object('success', false, 'error', 'valor_invalido');
  end if;

  update public.ghost_wallets
     set balance = balance - p_amount,
         total_spent = coalesce(total_spent, 0) + p_amount,
         updated_at = now()
   where user_id = wallet_user and balance >= p_amount
   returning balance into wallet_balance;

  if not found then
    select balance into wallet_balance from public.ghost_wallets where user_id = wallet_user;
    return jsonb_build_object('success', false, 'error', 'saldo_insuficiente',
      'current_balance', coalesce(wallet_balance, 0));
  end if;

  insert into public.ghost_transactions (user_id, tipo, valor, status, detalhes)
  values (wallet_user, 'debito', p_amount, 'concluido',
    jsonb_build_object('description', p_description, 'source', 'ghost_creator'));

  return jsonb_build_object('success', true, 'new_balance', wallet_balance, 'debited', p_amount);
end;
$$;

revoke all on function public.debit_ghost_wallet(numeric, text, uuid) from public, anon;
grant execute on function public.debit_ghost_wallet(numeric, text, uuid) to authenticated, service_role;
commit;
