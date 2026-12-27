begin;

create or replace function public.refund_failed_community_render(p_user uuid, p_task text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  generation public.ghost_generations;
  refund_amount numeric;
begin
  select * into generation
  from public.ghost_generations
  where user_id = p_user and task_id = p_task and status = 'failed'
    and credits_charged > 0 and metadata @> '{"protected_template":true}'
  order by id
  limit 1 for update;

  if not found or generation.metadata @> '{"template_refunded":true}' then return false; end if;

  refund_amount := generation.credits_charged::numeric / 100;
  update public.ghost_wallets set
    balance = balance + refund_amount,
    total_spent = greatest(0, coalesce(total_spent, 0) - refund_amount), updated_at = now()
  where user_id = p_user;
  if not found then raise exception 'Community render wallet missing'; end if;

  insert into public.ghost_transactions (user_id, tipo, valor, status, detalhes)
  values (p_user, 'estorno', refund_amount, 'concluido',
    jsonb_build_object('task_id', p_task, 'source', 'ghost_community_render'));

  update public.ghost_generations
    set metadata = metadata || '{"template_refunded":true}'::jsonb
  where id = generation.id;

  return true;
end;
$$;

revoke all on function public.refund_failed_community_render(uuid, text) from public, anon, authenticated;
grant execute on function public.refund_failed_community_render(uuid, text) to service_role;
commit;
