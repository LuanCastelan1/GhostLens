begin;
alter table public.ghost_community_profiles
  add column if not exists bio text,
  add column if not exists social_links jsonb,
  add column if not exists avatar_path text,
  add column if not exists avatar_status text check (avatar_status in ('pending','approved','rejected')),
  add column if not exists avatar_version uuid;
commit;
