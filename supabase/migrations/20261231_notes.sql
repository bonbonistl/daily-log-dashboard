-- GSD -> Notes: a note has a title, sections, and items under each section.
-- Private to its owner unless family_id is set, which lets that family read and edit it.
-- Only the owner can delete the note itself. Sections and items follow their note's access:
-- the subqueries below are themselves filtered by the parent table's RLS.
create table public.notes (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  family_id uuid references public.families(id) on delete set null,
  title text not null check (length(trim(title)) > 0),
  created_by text default public.current_email(),
  created_at timestamptz not null default now()
);
create table public.note_sections (
  id bigint generated always as identity primary key,
  note_id bigint not null references public.notes(id) on delete cascade,
  title text not null check (length(trim(title)) > 0),
  sort_order integer not null default 0,
  created_by text default public.current_email(),
  created_at timestamptz not null default now()
);
create table public.note_items (
  id bigint generated always as identity primary key,
  section_id bigint not null references public.note_sections(id) on delete cascade,
  body text not null check (length(trim(body)) > 0),
  sort_order integer not null default 0,
  created_by text default public.current_email(),
  created_at timestamptz not null default now()
);
create index notes_owner on public.notes (owner_email);
create index notes_family on public.notes (family_id);
create index note_sections_note on public.note_sections (note_id);
create index note_items_section on public.note_items (section_id);

create trigger stamp_created before insert or update on public.notes for each row execute function public.stamp_created();
create trigger stamp_created before insert or update on public.note_sections for each row execute function public.stamp_created();
create trigger stamp_created before insert or update on public.note_items for each row execute function public.stamp_created();

alter table public.notes enable row level security;
alter table public.note_sections enable row level security;
alter table public.note_items enable row level security;

create policy "Owner or family read" on public.notes for select to authenticated
  using (owner_email = (select public.current_email()) or family_id in (select public.my_family_ids()));
create policy "Owner insert" on public.notes for insert to authenticated
  with check (owner_email = (select public.current_email()) and (family_id is null or family_id in (select public.my_family_ids())));
create policy "Owner or family update" on public.notes for update to authenticated
  using (owner_email = (select public.current_email()) or family_id in (select public.my_family_ids()))
  with check ((owner_email = (select public.current_email()) and family_id is null) or family_id in (select public.my_family_ids()));
create policy "Owner delete" on public.notes for delete to authenticated
  using (owner_email = (select public.current_email()));

create policy "Follows note" on public.note_sections for all to authenticated
  using (note_id in (select id from public.notes)) with check (note_id in (select id from public.notes));
create policy "Follows section" on public.note_items for all to authenticated
  using (section_id in (select id from public.note_sections)) with check (section_id in (select id from public.note_sections));

revoke all on public.notes, public.note_sections, public.note_items from anon, authenticated;
grant select, insert, delete on public.notes to authenticated;
grant update (title, family_id) on public.notes to authenticated; -- not owner_email: family can't take a note over
grant select, insert, update, delete on public.note_sections, public.note_items to authenticated;
