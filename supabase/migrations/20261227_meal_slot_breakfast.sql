-- House → Meals: a planned meal can also be breakfast.
alter table public.meal_plan drop constraint meal_plan_meal_slot_check;
alter table public.meal_plan
  add constraint meal_plan_meal_slot_check check (meal_slot in ('breakfast', 'lunch', 'dinner'));
