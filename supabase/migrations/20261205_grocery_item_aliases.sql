-- Instacart renames the same product between orders ("Goldhen Grade A Large Eggs" vs
-- "Goldhen Large Grade A Eggs - 1 Dozen"), which split one item into several and broke the
-- how-often numbers. Aliases map every receipt name we've seen to the one item it belongs to,
-- so merged items stay merged when more receipts are imported.

create table public.grocery_item_aliases (
  id bigint generated always as identity primary key,
  family_id uuid not null default public.default_family_id() references public.families (id) on delete cascade,
  item_id bigint not null references public.grocery_items (id) on delete cascade,
  alias text not null,
  created_at timestamptz not null default now()
);
create unique index grocery_item_aliases_family_alias on public.grocery_item_aliases (family_id, lower(trim(alias)));
create index grocery_item_aliases_item on public.grocery_item_aliases (item_id);

alter table public.grocery_item_aliases enable row level security;
create policy "Family read access" on public.grocery_item_aliases for select to authenticated using (family_id in (select public.my_family_ids()));
create policy "Family insert access" on public.grocery_item_aliases for insert to authenticated with check (family_id in (select public.my_family_ids()));
create policy "Family update access" on public.grocery_item_aliases for update to authenticated using (family_id in (select public.my_family_ids())) with check (family_id in (select public.my_family_ids()));
create policy "Family delete access" on public.grocery_item_aliases for delete to authenticated using (family_id in (select public.my_family_ids()));

-- Fold `sources` into `target`: their order lines move over, their names (and aliases) become
-- aliases of target, target picks up a category/aisle it lacks, and the sources are deleted.
-- Optionally renames target (its old name is kept as an alias). Returns lines moved.
create or replace function public.merge_grocery_items(target bigint, sources bigint[], new_name text default null)
returns integer language plpgsql set search_path = '' as $$
declare
  fam uuid;
  moved integer;
  old_name text;
begin
  select family_id, name into fam, old_name from public.grocery_items where id = target;
  if fam is null then raise exception 'grocery item % not found', target; end if;
  sources := array(select s from unnest(sources) s where s <> target);
  if exists (select 1 from public.grocery_items where id = any(sources) and family_id <> fam) then
    raise exception 'can only merge items from the same family';
  end if;

  update public.grocery_order_items set item_id = target where item_id = any(sources);
  get diagnostics moved = row_count;

  update public.grocery_inventory set item_id = target where item_id = any(sources);
  update public.grocery_item_aliases set item_id = target where item_id = any(sources);
  insert into public.grocery_item_aliases (family_id, item_id, alias)
    select fam, target, name from public.grocery_items where id = any(sources)
    on conflict (family_id, lower(trim(alias))) do update set item_id = excluded.item_id;

  update public.grocery_items t set
    function = coalesce(t.function, (select s.function from public.grocery_items s where s.id = any(sources) and s.function is not null limit 1)),
    department = coalesce(t.department, (select s.department from public.grocery_items s where s.id = any(sources) and s.department is not null limit 1))
  where t.id = target;

  delete from public.grocery_items where id = any(sources);

  if new_name is not null and trim(new_name) <> '' and trim(new_name) <> old_name then
    insert into public.grocery_item_aliases (family_id, item_id, alias) values (fam, target, old_name)
      on conflict (family_id, lower(trim(alias))) do update set item_id = excluded.item_id;
    update public.grocery_items set name = trim(new_name) where id = target;
  end if;
  return moved;
end $$;
revoke execute on function public.merge_grocery_items(bigint, bigint[], text) from public, anon;
grant execute on function public.merge_grocery_items(bigint, bigint[], text) to authenticated;

-- Imports now resolve a receipt name through aliases before creating a new item.
create or replace function public.import_grocery_order(payload jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare
  fam uuid := public.default_family_id();
  oid bigint;
  it jsonb;
  item_id bigint;
  cat text;
begin
  if payload->>'external_id' is not null then
    select id into oid from public.grocery_orders where family_id = fam and external_id = payload->>'external_id';
  end if;

  if oid is null then
    insert into public.grocery_orders (family_id, external_id, retailer, order_date, status, total, notes)
    values (fam, payload->>'external_id', payload->>'retailer', coalesce((payload->>'order_date')::date, current_date),
            'delivered', (payload->>'total')::numeric, payload->>'notes')
    returning id into oid;
  else
    update public.grocery_orders set retailer = payload->>'retailer', order_date = coalesce((payload->>'order_date')::date, order_date),
      status = 'delivered', total = (payload->>'total')::numeric, notes = payload->>'notes' where id = oid;
    delete from public.grocery_order_items where order_id = oid;
  end if;

  for it in select * from jsonb_array_elements(coalesce(payload->'items', '[]'::jsonb)) loop
    cat := (select name from public.grocery_item_functions where name = it->>'category');
    select id into item_id from public.grocery_items where family_id = fam and lower(trim(name)) = lower(trim(it->>'name'));
    if item_id is null then
      select a.item_id into item_id from public.grocery_item_aliases a
        where a.family_id = fam and lower(trim(a.alias)) = lower(trim(it->>'name'));
    end if;
    if item_id is null then
      insert into public.grocery_items (family_id, name, function, department)
      values (fam, trim(it->>'name'), cat, nullif(it->>'department', '')) returning id into item_id;
    else
      update public.grocery_items set function = coalesce(function, cat),
        department = coalesce(department, nullif(it->>'department', '')) where id = item_id;
    end if;
    insert into public.grocery_order_items (family_id, order_id, item_id, quantity, product_name, size, unit_price, line_total)
    values (fam, oid, item_id, coalesce((it->>'quantity')::numeric, 1), it->>'product_name', it->>'size',
            (it->>'unit_price')::numeric, (it->>'line_total')::numeric);
  end loop;
  return oid;
end $$;
