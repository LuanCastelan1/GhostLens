 forca do lora nos seus testes 1.5?-- ============================================================================
-- GhostLens • Correção da tabela personas
-- Rode este arquivo se o PERSONAS_LORA.sql falhou no trigger.
-- Remove o trigger/função problemáticos e aplica a proteção por coluna.
-- ============================================================================

drop trigger if exists personas_protect_lora on public.personas;
drop function if exists public.personas_protect_lora();

revoke all on public.personas from public;
revoke all on public.personas from anon;
revoke update on public.personas from authenticated;

grant select, insert, delete on public.personas to authenticated;
grant update (name, avatar_url) on public.personas to authenticated;
grant all on public.personas to service_role;
