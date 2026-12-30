-- Weekly / monthly habits. They have no time slot: check-offs are logged with
-- time_of_day = 'Anytime' and count toward the week (Mon-Sun) or month they fall in.
alter table public.rule_of_life_practices
  add column cadence text not null default 'daily' check (cadence in ('daily', 'weekly', 'monthly')),
  add column target smallint not null default 1 check (target between 1 and 31); -- times per week/month; unused for daily

alter table public.rule_of_life_log drop constraint rule_of_life_log_time_of_day_check;
alter table public.rule_of_life_log add constraint rule_of_life_log_time_of_day_check
  check (time_of_day = any (array['Morning', 'Mid Morning', 'Noon', 'After Work', 'Night', 'Anytime']));

-- OKRs: big one-time goals (objectives), each with key results to check off. Personal (owner_email).
create table public.okr_objectives (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  title text not null,
  target_date date,
  sort_order integer not null default 0,
  done_at timestamptz,
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  unique (owner_email, id)
);
create table public.okr_key_results (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  objective_id bigint not null,
  title text not null,
  due_date date,
  sort_order integer not null default 0,
  done_at timestamptz,
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  -- Composite so a key result can only hang off an objective with the same owner.
  foreign key (owner_email, objective_id) references public.okr_objectives (owner_email, id) on delete cascade
);
create index okr_key_results_objective on public.okr_key_results (owner_email, objective_id);

create trigger stamp_created before insert or update on public.okr_objectives for each row execute function public.stamp_created();
create trigger stamp_created before insert or update on public.okr_key_results for each row execute function public.stamp_created();

alter table public.okr_objectives enable row level security;
create policy "Owner read access" on public.okr_objectives for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.okr_objectives for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.okr_objectives for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.okr_objectives for delete to authenticated using (owner_email = (select public.current_email()));

alter table public.okr_key_results enable row level security;
create policy "Owner read access" on public.okr_key_results for select to authenticated using (owner_email = (select public.current_email()));
create policy "Owner insert access" on public.okr_key_results for insert to authenticated with check (owner_email = (select public.current_email()));
create policy "Owner update access" on public.okr_key_results for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()));
create policy "Owner delete access" on public.okr_key_results for delete to authenticated using (owner_email = (select public.current_email()));

revoke all on public.okr_objectives, public.okr_key_results from anon;
grant select, insert, update, delete on public.okr_objectives, public.okr_key_results to authenticated;
