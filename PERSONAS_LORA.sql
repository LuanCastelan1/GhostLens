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

-- Impede que o cliente altere o LoRA diretamente.
create or replace function public.personas_protect_lora_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if tg_op = 'INSERT' then
      new.lora_name := null;
      new.lora_status := 'none';
    elsif tg_op = 'UPDATE' then
      new.lora_name := old.lora_name;
      new.lora_status := old.lora_status;
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists personas_protect_lora on public.personas;
create trigger personas_protect_lora
  before insert or update on public.personas
  for each row execute function public.personas_protect_lora();

grant select, insert, update, delete on public.personas to authenticated;
