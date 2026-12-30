-- GhostLens gallery/storage — additive migration, safe to run once in Supabase SQL Editor.
-- Metadata stays in ghost_media_history; bytes go to a PRIVATE R2 bucket.
-- No client policies: only the service role (backend) reads/writes. Clients get
-- short-lived signed URLs from the backend after ownership is checked.

create table if not exists public.ghost_media_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  persona_id text,
  persona_name text,
  media_url text,
  media_type text not null default 'image',
  model text,
  prompt text,
  created_at timestamptz not null default now()
);

alter table public.ghost_media_history
  add column if not exists storage_provider text,          -- 'r2' when archived, null = legacy provider URL only
  add column if not exists bucket text,
  add column if not exists object_key text,                -- users/<uid>/<yyyy>/<mm>/<sha256>.<ext>
  add column if not exists thumb_key text,
  add column if not exists sha256 text,
  add column if not exists bytes bigint,
  add column if not exists mime_type text,
  add column if not exists width int,
  add column if not exists height int,
  add column if not exists duration_seconds numeric,
  add column if not exists source_task_id text,
  add column if not exists favorite boolean not null default false,
  add column if not exists status text not null default 'ready',  -- ready | archiving | failed | deleted
  add column if not exists deleted_at timestamptz;

-- Dedup: same user + same bytes = one gallery item (retries are free).
create unique index if not exists ghost_media_history_user_sha_uidx
  on public.ghost_media_history (user_id, sha256) where sha256 is not null;
create unique index if not exists ghost_media_history_object_key_uidx
  on public.ghost_media_history (object_key) where object_key is not null;

-- Gallery listing: newest first, filter by persona/type/favorite, cursor pagination.
create index if not exists ghost_media_history_gallery_idx
  on public.ghost_media_history (user_id, created_at desc, id desc)
  where deleted_at is null;
create index if not exists ghost_media_history_persona_idx
  on public.ghost_media_history (user_id, persona_id, created_at desc)
  where deleted_at is null;

alter table public.ghost_media_history enable row level security;
-- Intentionally no policies for anon/authenticated: backend service role only.

-- Storage usage per client (quota enforcement + admin view).
create or replace view public.ghost_media_usage as
select user_id,
       count(*) filter (where deleted_at is null) as items,
       coalesce(sum(bytes) filter (where deleted_at is null), 0) as bytes_used
from public.ghost_media_history
group by user_id;

-- Verify (run after):
-- select column_name from information_schema.columns
--  where table_schema='public' and table_name='ghost_media_history' order by 1;
