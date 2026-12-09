-- Add "Didn't Apply" and "Gone Quiet" job opening statuses (both archived in the UI).
alter table public.job_openings drop constraint job_openings_status_check;
alter table public.job_openings add constraint job_openings_status_check CHECK (status = ANY (ARRAY['watching','applied','heard_back','interviewing','offered','auto_declined','declined','not_a_match','didnt_apply','gone_quiet']));
