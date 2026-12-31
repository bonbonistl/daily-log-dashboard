-- CRM: free-form tags on people (e.g. "Community Group"). Covered by the existing owner-only policies.
alter table public.people add column tags text[] not null default '{}';
