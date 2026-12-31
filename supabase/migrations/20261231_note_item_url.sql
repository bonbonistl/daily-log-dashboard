alter table public.note_items add column url text check (url ~* '^https?://');
-- Items whose last line is just a link: move that link into the new column.
update public.note_items
   set url = substring(body from '\n(https?://\S+)\s*$'),
       body = regexp_replace(body, '\n\s*https?://\S+\s*$', '')
 where body ~ '\S.*\nhttps?://\S+\s*$';
