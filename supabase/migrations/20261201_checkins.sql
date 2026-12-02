-- Anytime "how am I doing?" check-ins (replaces the once-a-day consumption_checkins).
-- Any number per day; Today shows the day's timeline and averages days for the strip/patterns.
-- Personal table, owner_email RLS like the others (20261111_families.sql).
create table public.checkins (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  checked_at timestamptz not null default now(),
  log_date date not null,                      -- local day, set by the client
  mood smallint not null check (mood between 1 and 5), -- 1 struggling … 5 great
  areas text[] not null default '{}',          -- what's in play: Sleep, Stress, Food…
  note text,
  created_at timestamptz not null default now()
);
create index checkins_owner_date on public.checkins (owner_email, log_date);

alter table public.checkins enable row level security;
create policy "Owner read access" on public.checkins for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.checkins for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.checkins for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.checkins for delete to authenticated using (owner_email = (select public.current_email()));
revoke all on public.checkins from anon;
grant select, insert, update, delete on public.checkins to authenticated;

-- Carry the old daily consumption answers over as one evening check-in each
-- (kept it in check → good, a bit much → meh, overdid it → struggling). Old table kept.
insert into public.checkins (owner_email, checked_at, log_date, mood, areas, note)
select owner_email, (log_date + time '21:00') at time zone 'America/Chicago', log_date,
  case level when 'mindful' then 4 when 'a_bit_much' then 2 else 1 end,
  coalesce(areas, '{}'), note
from public.consumption_checkins;
