begin;
create table public.ghostlens_support_tickets (
 id uuid primary key,
 contact text not null,
 phone text not null default '',
 summary text not null,
 board text not null check(board in ('support','lora','questions','refund','billing','sales')),
 stage int not null check(stage between 0 and 7),
 notes text not null default '',
 revision int not null default 1,
 editor uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.ghostlens_support_tickets enable row level security;
revoke all on public.ghostlens_support_tickets from anon, authenticated, public;
grant select,insert,update on public.ghostlens_support_tickets to service_role;
notify pgrst, 'reload schema';
commit;
