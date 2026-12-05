-- Groceries, back as Home → Groceries: purchase history (Instacart receipts imported via Claude chat),
-- shared with the family like Meals and Paper. grocery_inventory stays admin-only and unused.

alter table public.grocery_items
  add column family_id uuid not null default public.default_family_id() references public.families (id) on delete cascade;
alter table public.grocery_orders
  add column family_id uuid not null default public.default_family_id() references public.families (id) on delete cascade,
  add column external_id text,          -- e.g. the Instacart order number, so re-importing an email is a no-op
  add column source text not null default 'instacart',
  add column total numeric,
  add column notes text;
alter table public.grocery_order_items
  add column family_id uuid not null default public.default_family_id() references public.families (id) on delete cascade,
  add column product_name text,         -- exactly as the receipt listed it (item name is the cleaned-up, reusable one)
  add column size text,
  add column unit_price numeric,
  add column line_total numeric;

-- Item names are unique per family now, case-insensitively.
alter table public.grocery_items drop constraint grocery_items_name_key;
create unique index grocery_items_family_name on public.grocery_items (family_id, lower(trim(name)));
create unique index grocery_orders_family_external on public.grocery_orders (family_id, external_id) where external_id is not null;
create index grocery_order_items_order on public.grocery_order_items (order_id);
create index grocery_order_items_item on public.grocery_order_items (item_id);

-- Family policies replace the old owner-only ones.
do $$
declare t text;
begin
  foreach t in array array['grocery_items','grocery_orders','grocery_order_items'] loop
    execute format('drop policy if exists "Owner read access" on public.%I', t);
    execute format('drop policy if exists "Owner insert access" on public.%I', t);
    execute format('drop policy if exists "Owner update access" on public.%I', t);
    execute format('drop policy if exists "Owner delete access" on public.%I', t);
    execute format('create policy "Family read access" on public.%I for select to authenticated using (family_id in (select public.my_family_ids()))', t);
    execute format('create policy "Family insert access" on public.%I for insert to authenticated with check (family_id in (select public.my_family_ids()))', t);
    execute format('create policy "Family update access" on public.%I for update to authenticated using (family_id in (select public.my_family_ids())) with check (family_id in (select public.my_family_ids()))', t);
    execute format('create policy "Family delete access" on public.%I for delete to authenticated using (family_id in (select public.my_family_ids()))', t);
  end loop;
end $$;

-- The category list is a fixed catalog: everyone signed in can read it.
drop policy if exists "Owner read access" on public.grocery_item_functions;
create policy "Signed-in read access" on public.grocery_item_functions for select to authenticated using (true);

-- One call per receipt. Re-importing the same external_id replaces that order's lines.
-- payload: {external_id, retailer, order_date, total, notes,
--           items: [{name, product_name, quantity, size, unit_price, line_total, category}]}
-- category must be one of grocery_item_functions.name (or null); it is only set on items that have none yet.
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
      insert into public.grocery_items (family_id, name, function) values (fam, trim(it->>'name'), cat) returning id into item_id;
    elsif cat is not null then
      update public.grocery_items set function = cat where id = item_id and function is null;
    end if;
    insert into public.grocery_order_items (family_id, order_id, item_id, quantity, product_name, size, unit_price, line_total)
    values (fam, oid, item_id, coalesce((it->>'quantity')::numeric, 1), it->>'product_name', it->>'size',
            (it->>'unit_price')::numeric, (it->>'line_total')::numeric);
  end loop;
  return oid;
end $$;

revoke execute on function public.import_grocery_order(jsonb) from public, anon;
grant execute on function public.import_grocery_order(jsonb) to authenticated;

-- Shopping lists in the Lists tab, so Groceries can send "buy again" items to one.
alter table public.lists drop constraint lists_list_type_check;
alter table public.lists add constraint lists_list_type_check
  check (list_type in ('generic','articles','books','music','movies','tv','restaurants','places','shopping'));

-- Items imported without a category show as "Uncategorized" until someone picks one.
alter table public.grocery_items alter column function drop not null;

-- Instacart's aisle (Produce, Dairy & Eggs…) per item; import_grocery_order now accepts
-- items[].department and fills it on items that don't have one yet.
alter table public.grocery_items add column department text;
-- (import_grocery_order re-created with department support — see migration grocery_items_department)
