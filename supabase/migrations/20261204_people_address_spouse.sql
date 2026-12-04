-- CRM: mailing addresses, a spouse link, and a Christmas card list.
-- city/state/country already exist on people; this adds the street + postal code.
alter table public.people
  add column address_line1 text,
  add column address_line2 text,
  add column postal_code text,
  add column spouse_id bigint references public.people (id) on delete set null,
  add column christmas_card boolean not null default false,
  -- Same trick as birthday_celebrated_year: "sent this year" resets itself each new year.
  add column christmas_card_sent_year integer,
  add constraint people_spouse_not_self check (spouse_id is null or spouse_id <> id);

create index people_spouse_id on public.people (spouse_id);

-- Keep the spouse link two-way: setting A.spouse_id = B also sets B.spouse_id = A,
-- unlinks whoever either of them was married to before, and clearing it clears both sides.
-- Security invoker, so RLS still limits it to the caller's own people.
create or replace function public.people_sync_spouse() returns trigger
language plpgsql set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then return new; end if;
  if tg_op = 'UPDATE' and old.spouse_id is not distinct from new.spouse_id then return new; end if;

  if tg_op = 'UPDATE' and old.spouse_id is not null then
    update public.people set spouse_id = null where id = old.spouse_id and spouse_id = old.id;
  end if;
  if new.spouse_id is not null then
    update public.people set spouse_id = null where spouse_id = new.spouse_id and id <> new.id;
    update public.people set spouse_id = new.id where id = new.spouse_id;
  end if;
  return new;
end $$;

create trigger people_sync_spouse after insert or update of spouse_id on public.people
  for each row execute function public.people_sync_spouse();
