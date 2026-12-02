-- Recipe Box organization: what kind of dish (type), its cuisine/flavor (styles),
-- and the job it does for the family (functions: weeknight, slow cooker, store-bought…).
alter table public.recipes add column meal_type text
  check (meal_type in ('main','side','bread','breakfast','soup','dessert','snack'));
alter table public.recipes add column styles text[] not null default '{}';
alter table public.recipes add column functions text[] not null default '{}';
