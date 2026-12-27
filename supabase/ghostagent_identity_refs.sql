begin;

create table public.ghostagent_identity_refs (
  user_id uuid not null references auth.users(id) on delete cascade,
  persona_key text not null check (char_length(persona_key) between 1 and 120),
  photos text[] not null default '{}',
  primary key (user_id, persona_key),
  check (coalesce(array_ndims(photos), 1) = 1 and coalesce(array_lower(photos, 1), 1) = 1 and cardinality(photos) <= 2),
  check (array_position(photos, null) is null),
  check (photos[1] is null or (octet_length(photos[1]) <= 450000 and photos[1] ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$')),
  check (photos[2] is null or (octet_length(photos[2]) <= 450000 and photos[2] ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'))
);

alter table public.ghostagent_identity_refs enable row level security;
revoke all on public.ghostagent_identity_refs from public, anon, authenticated;
grant select, insert, update, delete on public.ghostagent_identity_refs to authenticated;
create policy ghostagent_identity_refs_owner on public.ghostagent_identity_refs
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;
