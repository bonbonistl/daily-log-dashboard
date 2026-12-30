-- Health -> Strength: movements, workouts, and the sets done in each workout.
-- Personal (owner_email). Volume is never stored; it is worked out from the sets.
create table public.strength_movements (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  name text not null check (length(name) between 1 and 80),
  pattern text not null default 'Other' check (pattern in ('Squat', 'Hinge', 'Lunge', 'Push', 'Pull', 'Core', 'Other')),
  weight_type text not null default 'total' check (weight_type in ('total', 'each', 'bodyweight')),
  archived_at timestamptz,
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  unique (owner_email, id)
);
create unique index strength_movements_name on public.strength_movements (owner_email, lower(name));

create table public.strength_workouts (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  workout_date date not null default (now() at time zone 'America/Chicago')::date,
  name text not null default 'Strength' check (length(name) between 1 and 120),
  notes text,
  -- Apple Watch workout, filled in later by Claude from Apple Health
  apple_workout_id text,
  apple_started_at timestamptz,
  apple_ended_at timestamptz,
  apple_duration_min numeric check (apple_duration_min >= 0),
  apple_active_calories numeric check (apple_active_calories >= 0),
  apple_total_calories numeric check (apple_total_calories >= 0),
  apple_avg_hr numeric check (apple_avg_hr > 0),
  apple_max_hr numeric check (apple_max_hr > 0),
  apple_raw jsonb,
  apple_synced_at timestamptz,
  daily_log_id bigint unique references public.daily_log (id) on delete set null,
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  unique (owner_email, id),
  unique (owner_email, apple_workout_id)
);
create index strength_workouts_date on public.strength_workouts (owner_email, workout_date desc);

create table public.strength_sets (
  id bigint generated always as identity primary key,
  owner_email text not null default coalesce(public.current_email(), 'jthorp@gmail.com'),
  workout_id bigint not null,
  movement_id bigint not null,
  position integer not null default 1,    -- order of the movement within the workout
  set_number integer not null default 1,  -- order of the set within the movement
  weight_lb numeric check (weight_lb >= 0),
  reps integer check (reps >= 0),
  created_by text default public.current_email(),
  created_at timestamptz not null default now(),
  -- Composite so a set can only join a workout and movement with the same owner.
  foreign key (owner_email, workout_id) references public.strength_workouts (owner_email, id) on delete cascade,
  foreign key (owner_email, movement_id) references public.strength_movements (owner_email, id)
);
create index strength_sets_workout on public.strength_sets (owner_email, workout_id);
create index strength_sets_movement on public.strength_sets (owner_email, movement_id);

-- Read by Claude when it syncs a watch workout, so keep these accurate.
comment on table public.strength_workouts is
  'One strength workout. To sync an Apple Watch strength workout: log it to daily_log as an Exercise row as usual (that is what counts toward exercise minutes and calories), then find the strength_workouts row with the same workout_date (create one if there is none), fill in the apple_* columns, set apple_synced_at = now(), and set daily_log_id to the daily_log row. Never add a second daily_log row for the same workout.';
comment on column public.strength_workouts.apple_workout_id is 'Apple Health workout UUID if available; prevents syncing the same workout twice.';
comment on column public.strength_workouts.apple_raw is 'Any other Apple Health fields worth keeping (HR zones, effort rating, etc.).';
comment on column public.strength_movements.weight_type is
  'What strength_sets.weight_lb means. total: whole load (barbell incl. bar, machine, one dumbbell). each: per dumbbell with two in use, so volume counts it twice. bodyweight: weight_lb is only added weight, usually null.';
comment on table public.strength_sets is
  'One set. Volume = weight_lb * reps, doubled when the movement weight_type is each. reps is null until the set has been done.';

create trigger stamp_created before insert or update on public.strength_movements for each row execute function public.stamp_created();
create trigger stamp_created before insert or update on public.strength_workouts for each row execute function public.stamp_created();
create trigger stamp_created before insert or update on public.strength_sets for each row execute function public.stamp_created();

do $$
declare t text;
begin
  foreach t in array array['strength_movements', 'strength_workouts', 'strength_sets'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "Owner read access" on public.%I for select to authenticated using (owner_email = (select public.current_email()))', t);
    execute format('create policy "Owner insert access" on public.%I for insert to authenticated with check (owner_email = (select public.current_email()))', t);
    execute format('create policy "Owner update access" on public.%I for update to authenticated using (owner_email = (select public.current_email())) with check (owner_email = (select public.current_email()))', t);
    execute format('create policy "Owner delete access" on public.%I for delete to authenticated using (owner_email = (select public.current_email()))', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

insert into public.strength_movements (name, pattern, weight_type) values
  ('Back Squat', 'Squat', 'total'),
  ('Goblet Squat', 'Squat', 'total'),
  ('Deadlift', 'Hinge', 'total'),
  ('Dumbbell Romanian Deadlift', 'Hinge', 'each'),
  ('Hip Thrust', 'Hinge', 'total'),
  ('Dumbbell Lunge', 'Lunge', 'each'),
  ('Bench Press', 'Push', 'total'),
  ('Dumbbell Bench Press', 'Push', 'each'),
  ('Dumbbell Shoulder Press', 'Push', 'each'),
  ('Push-Up', 'Push', 'bodyweight'),
  ('Triceps Extension', 'Push', 'total'),
  ('Barbell Row', 'Pull', 'total'),
  ('Dumbbell Row', 'Pull', 'each'),
  ('Lat Pulldown', 'Pull', 'total'),
  ('Pull-Up', 'Pull', 'bodyweight'),
  ('Dumbbell Biceps Curl', 'Pull', 'each'),
  ('Sit-Up', 'Core', 'bodyweight');
