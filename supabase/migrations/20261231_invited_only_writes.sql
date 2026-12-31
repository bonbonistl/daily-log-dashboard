-- current_email() now returns an email only for people in the app: the admin, or someone with a
-- family_members row (invited or active). Every personal table's policy and my_family_ids() go
-- through it, so a Google account that was never invited can no longer store rows of its own.
-- SECURITY DEFINER so it can read family_members without going through that table's own policies.
create or replace function public.current_email()
 returns text
 language sql
 stable security definer
 set search_path to ''
as $function$
  select e from (
    select case when auth.jwt() -> 'app_metadata' ->> 'provider' = 'google'
                then lower(auth.jwt() ->> 'email') end as e
  ) j
  where e = 'jthorp@gmail.com' or exists (select 1 from public.family_members m where m.email = e)
$function$;

revoke execute on function public.current_email() from public, anon;
grant execute on function public.current_email() to authenticated, service_role;

-- These two grocery tables still checked only the email in the token, not that it came from Google.
alter policy "Owner read access"   on public.grocery_inventory using ((select public.is_app_admin()));
alter policy "Owner insert access" on public.grocery_inventory with check ((select public.is_app_admin()));
alter policy "Owner update access" on public.grocery_inventory using ((select public.is_app_admin())) with check ((select public.is_app_admin()));
alter policy "Owner delete access" on public.grocery_inventory using ((select public.is_app_admin()));

alter policy "Owner insert access" on public.grocery_item_functions with check ((select public.is_app_admin()));
alter policy "Owner update access" on public.grocery_item_functions using ((select public.is_app_admin())) with check ((select public.is_app_admin()));
alter policy "Owner delete access" on public.grocery_item_functions using ((select public.is_app_admin()));
alter policy "Signed-in read access" on public.grocery_item_functions using ((select public.current_email()) is not null);
