-- AI-estimated fiber, alongside est_calories / est_protein_g. Nullable everywhere:
-- null means "not estimated yet", 0 means "estimated, none".
alter table public.daily_log add column est_fiber_g numeric check (est_fiber_g >= 0);
alter table public.food_plan add column est_fiber_g numeric check (est_fiber_g >= 0);
alter table public.food_favorites add column est_fiber_g numeric check (est_fiber_g >= 0);
