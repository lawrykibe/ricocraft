-- RicoCraft migration 0004_owner_defaults
-- Owner is derived from the request JWT, never supplied by clients.
-- The 10.1 schema required clients to send owner explicitly; deriving it
-- from auth.uid() is safer and keeps the RLS with-check trivially true.

alter table public.projects alter column owner set default auth.uid();
alter table public.api_keys alter column owner set default auth.uid();
