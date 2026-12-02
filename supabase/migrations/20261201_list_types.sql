-- Lists: each list has a type (generic, articles, books, music, movies, tv, restaurants, places)
-- that decides its icon default, the extra fields its items get, and the "done" word.
alter table public.lists add column list_type text not null default 'generic'
  check (list_type in ('generic','articles','books','music','movies','tv','restaurants','places'));
-- Type-specific item fields (author, artist, where to watch, cuisine, area…) and a 1–5 rating once done.
alter table public.list_items add column details jsonb not null default '{}'::jsonb;
alter table public.list_items add column rating smallint check (rating between 1 and 5);

-- Best guess for lists that already exist.
update public.lists set list_type = case
  when name ~* 'movie|film' then 'movies'
  when name ~* 'music|album|song' then 'music'
  when name ~* 'restaurant|eat|food' then 'restaurants'
  when name ~* 'book|read' then 'books'
  when name ~* 'show|tv|series' then 'tv'
  when name ~* 'article' then 'articles'
  when name ~* 'place|travel|visit' then 'places'
  else 'generic' end;
