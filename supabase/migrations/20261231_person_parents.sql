-- CRM: kids. A kid is an ordinary row in people (own birthday, tags, notes), linked to each parent here.
create table public.person_parents (
  kid_id    bigint not null references public.people(id) on delete cascade,
  parent_id bigint not null references public.people(id) on delete cascade,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  created_by text,
  created_at timestamptz not null default now(),
  primary key (kid_id, parent_id),
  constraint person_parents_not_self check (kid_id <> parent_id)
);
create index person_parents_parent_idx on public.person_parents (parent_id);
create index person_parents_owner_idx on public.person_parents (owner_email);

alter table public.person_parents enable row level security;
create policy "Owner read access"   on public.person_parents for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.person_parents for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.person_parents for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.person_parents for delete to authenticated using (owner_email = (select public.current_email()));

create trigger stamp_created before insert or update on public.person_parents for each row execute function public.stamp_created();
