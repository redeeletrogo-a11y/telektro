-- Correcao da 202612060038: chargers usa grant por coluna para "authenticated".
-- Sem este grant, as policies que leem chargers.owner_user_id falham com
-- "permission denied for table chargers" (conectores e painel do admin).
begin;
grant select (owner_user_id) on public.chargers to authenticated;
commit;
