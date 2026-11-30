-- ============================================================================
-- GhostLens • Personas e LoRAs por cliente
-- Rodar no SQL Editor do Supabase (projeto mbelyevitfksmknlyhgr)
--
-- Cada persona pertence a um usuário. O LoRA fica no RunningHub (nossa conta);
-- o banco guarda apenas o nome do arquivo .safetensors.
-- Usuário comum NÃO pode alterar lora_name/lora_status; só service_role/admin.
-- ============================================================================

create extension if not exists pgcrypto;

create table if not exists public.personas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_key text not null,
  name text not null default 'Musa',
  avatar_url text,
  lora_name text,
  lora_status text not null default 'none'
    check (lora_status in ('none', 'training', 'ready', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, client_key)
);

create index if not exists personas_user_idx on public.personas (user_id);
create index if not exists personas_lora_idx on public.personas (user_id, lora_status);

alter table public.personas enable row level security;

drop policy if exists "personas_select_own" on public.personas;
create policy "personas_select_own"
  on public.personas for select
  using (auth.uid() = user_id);

drop policy if exists "personas_insert_own" on public.personas;
create policy "personas_insert_own"
  on public.personas for insert
  with check (auth.uid() = user_id);

drop policy if exists "personas_update_own" on public.personas;
create policy "personas_update_own"
  on public.personas for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "personas_delete_own" on public.personas;
create policy "personas_delete_own"
  on public.personas for delete
  using (auth.uid() = user_id);

-- Remove qualquer trigger antigo que tenha ficado pela metade.
drop trigger if exists personas_protect_lora on public.personas;
drop function if exists public.personas_protect_lora();

-- Proteção por privilégio de coluna: o cliente pode editar nome/avatar,
-- mas NÃO pode alterar lora_name/lora_status.
revoke all on public.personas from public;
revoke all on public.personas from anon;
revoke update on public.personas from authenticated;
grant select, insert, delete on public.personas to authenticated;
grant update (name, avatar_url) on public.personas to authenticated;
grant all on public.personas to service_role;
