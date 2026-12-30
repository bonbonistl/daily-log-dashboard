-- Justin only has dumbbells: hide the barbell/machine/bar movements and add dumbbell ones.
update public.strength_movements set archived_at = now()
where owner_email = 'jthorp@gmail.com' and archived_at is null
  and name in ('Back Squat', 'Deadlift', 'Bench Press', 'Barbell Row', 'Lat Pulldown', 'Pull-Up');

update public.strength_movements set name = 'Dumbbell ' || name
where owner_email = 'jthorp@gmail.com' and name in ('Hip Thrust', 'Triceps Extension');

insert into public.strength_movements (name, pattern, weight_type) values
  ('Dumbbell Front Squat', 'Squat', 'each'),
  ('Dumbbell Deadlift', 'Hinge', 'each'),
  ('Dumbbell Split Squat', 'Lunge', 'each'),
  ('Dumbbell Step-Up', 'Lunge', 'each'),
  ('Dumbbell Floor Press', 'Push', 'each'),
  ('Dumbbell Lateral Raise', 'Push', 'each'),
  ('Dumbbell Hammer Curl', 'Pull', 'each'),
  ('Dumbbell Reverse Fly', 'Pull', 'each'),
  ('Dumbbell Russian Twist', 'Core', 'total')
on conflict do nothing;
