-- Foods logged often: one tap adds them to the journal (daily_log) or to a slot on
-- Health → Plan (food_plan). Personal (owner_email). Food needs a calorie/protein
-- estimate, same rule as food_plan; water doesn't.
create table public.food_favorites (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  label text not null check (length(label) between 1 and 60),       -- short button text
  details text not null check (length(details) between 1 and 500),  -- what goes in the journal
  category text not null default 'Food & Drink' check (category in ('Food & Drink', 'Water')),
  est_calories numeric check (est_calories >= 0),
  est_protein_g numeric check (est_protein_g >= 0),
  sort_order int not null default 1000,
  check (category = 'Water' or (est_calories is not null and est_protein_g is not null))
);
create index food_favorites_owner on public.food_favorites (owner_email, sort_order);

alter table public.food_favorites enable row level security;
create policy "Owner read access" on public.food_favorites for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.food_favorites for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.food_favorites for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.food_favorites for delete to authenticated using (owner_email = (select public.current_email()));
revoke all on public.food_favorites from anon;
grant select, insert, update, delete on public.food_favorites to authenticated;
create trigger stamp_created before insert or update on public.food_favorites
  for each row execute function public.stamp_created();
