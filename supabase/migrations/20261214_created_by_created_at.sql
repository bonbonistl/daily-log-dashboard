-- Every row records who created it (created_by = signed-in Google email) and when (created_at).
-- A trigger stamps both on insert and keeps them unchanged on update, so the browser can't
-- set or edit them. owner_email still decides who can SEE a personal row; created_by is only
-- the author, which matters once rows are shared with family members.
-- With no signed-in user (server-side imports from chat), created_by falls back to the admin.

create or replace function public.stamp_created()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  who text := public.current_email();
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(who, new.created_by, 'jthorp@gmail.com');
    new.created_at := case when who is not null then now() else coalesce(new.created_at, now()) end;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end $$;

do $$
declare
  t text;
  personal boolean;
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and c.relname <> 'daily_log_time_backup_20261016'
  loop
    -- created_at: existing rows stay null (unknown) rather than getting a fake "now"
    if not exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = t and column_name = 'created_at') then
      execute format('alter table public.%I add column created_at timestamptz', t);
      execute format('alter table public.%I alter column created_at set default now()', t);
    end if;

    if not exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = t and column_name = 'created_by') then
      execute format('alter table public.%I add column created_by text default public.current_email()', t);
      select exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = t and column_name = 'owner_email')
        into personal;
      -- personal rows were always created by their owner
      if personal then
        execute format('update public.%I set created_by = owner_email where created_by is null', t);
      end if;
    end if;

    execute format('drop trigger if exists stamp_created on public.%I', t);
    execute format('create trigger stamp_created before insert or update on public.%I
                    for each row execute function public.stamp_created()', t);
  end loop;
end $$;

-- Backfill: everything created before this migration was created by the admin.
do $$
declare t text;
begin
  for t in select table_name from information_schema.columns c join information_schema.tables x using (table_schema, table_name)
           where c.table_schema = 'public' and x.table_type = 'BASE TABLE' and c.column_name = 'created_by' loop
    execute format('alter table public.%I disable trigger stamp_created', t);
    execute format('update public.%I set created_by = ''jthorp@gmail.com'' where created_by is null', t);
    execute format('alter table public.%I enable trigger stamp_created', t);
  end loop;
end $$;
