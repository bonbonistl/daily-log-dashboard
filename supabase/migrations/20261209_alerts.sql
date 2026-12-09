-- Alerts: things Claude (or anything else) finds that need doing, written straight into
-- Supabase and shown at the top of Today until marked done. Personal (owner_email).
-- Writers without a JWT (Claude via SQL) land on jthorp through the owner_email default.
--
-- dedupe_key lets a proactive scan re-run safely: insert ... on conflict do nothing, so an
-- alert that's still open isn't duplicated and one already marked done doesn't come back.
create table public.alerts (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  created_at timestamptz not null default now(),
  title text not null,                          -- the one-line "what to do"
  detail text,                                  -- why / context, optional
  priority text not null default 'normal' check (priority in ('urgent', 'high', 'normal', 'low')),
  category text,                                -- free text: Email, Money, House, Health, Kids…
  source text not null default 'claude',        -- who raised it
  link text,                                    -- optional URL or in-app #route
  due_date date,                                -- optional
  dedupe_key text,                              -- optional stable key for repeat scans
  done_at timestamptz,                          -- null = open; stays on Today until set
  unique (owner_email, dedupe_key)
);
create index alerts_owner_open on public.alerts (owner_email) where done_at is null;

alter table public.alerts enable row level security;
create policy "Owner read access" on public.alerts for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.alerts for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.alerts for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.alerts for delete to authenticated using (owner_email = (select public.current_email()));
revoke all on public.alerts from anon;
grant select, insert, update, delete on public.alerts to authenticated;
