-- RicoCraft migration 0003_client_grants
-- Tables created via direct SQL (postgres role) must grant DML to the
-- PostgREST client roles explicitly; RLS remains the security boundary
-- (anon sees nothing because auth.uid() is null; service_role bypasses RLS
-- for the privileged server paths the book describes in 10.2).

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete on all tables in schema public
  to anon, authenticated, service_role;

-- future tables created via direct SQL inherit the same grants
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to anon, authenticated;

alter default privileges for role postgres in schema public
  grant usage on sequences to anon, authenticated, service_role;

grant execute on all functions in schema public to anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;
