-- Check-ins become a feelings log: each check-in names one or more feelings (feelings[]) and
-- the tags are what's causing it in that moment (causes[]), per check-in instead of per day.
-- mood (1–5) stays, derived from the feelings in the app, so the week strip keeps working.
-- The old "what's playing into it" areas were already causes, so they carry over.
alter table public.checkins
  add column feelings text[] not null default '{}',
  add column causes text[] not null default '{}';

update public.checkins set causes = areas where areas is not null and array_length(areas, 1) > 0;
