-- Fase 2A: carregador com dono (morador). O morador ve e aciona APENAS o proprio carregador;
-- a equipe do condominio (owner/admin/operator/technician) continua vendo e gerenciando tudo.
-- A atribuicao e feita pelo painel (Moradores), via update normal coberto pela policy de gestao.

alter table public.chargers
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null;

comment on column public.chargers.owner_user_id is
  'Morador dono do carregador (condominio). NULL = carregador sem morador atribuido: invisivel e inoperavel por moradores.';

create index if not exists chargers_owner_idx on public.chargers (organization_id, owner_user_id) where owner_user_id is not null;

-- Leitura de carregadores: equipe ve todos; morador ve so os proprios.
drop policy "Members can read chargers" on public.chargers;
create policy "Staff can read chargers" on public.chargers
  for select to authenticated using (public.is_org_staff(organization_id));
create policy "Residents can read their own chargers" on public.chargers
  for select to authenticated
  using (owner_user_id = auth.uid() and exists (
    select 1 from public.memberships m
    where m.organization_id = chargers.organization_id and m.user_id = auth.uid() and m.role::text = 'resident'));

-- Conectores acompanham o carregador: equipe ve todos; morador ve os dos proprios carregadores.
drop policy "Members can read connectors" on public.connectors;
create policy "Staff can read connectors" on public.connectors
  for select to authenticated using (public.is_org_staff(organization_id));
create policy "Residents can read connectors of their own chargers" on public.connectors
  for select to authenticated
  using (exists (
    select 1 from public.chargers ch
    where ch.id = connectors.charger_id and ch.owner_user_id = auth.uid()));

-- Fila de espera: morador ve a posicao dos proprios pedidos (carregadores dele).
create policy charge_queue_resident_read on public.charge_queue
  for select to authenticated
  using (exists (
    select 1 from public.chargers ch
    where ch.id = charge_queue.charger_id and ch.owner_user_id = auth.uid()));

-- Medicoes: morador le as das proprias sessoes (kW ao vivo da propria recarga).
create policy "Residents can read meter values of their own sessions" on public.meter_values
  for select to authenticated
  using (exists (
    select 1 from public.sessions s
    where s.id = meter_values.session_id and s.authorized_user_id = auth.uid()));

-- Atribui (ou remove, com NULL) o morador dono de um carregador. So owner/admin do condominio.
create or replace function public.assign_charger_owner(p_charger_id uuid, p_owner_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_charger public.chargers%rowtype;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  select * into v_charger from public.chargers where id = p_charger_id and removed_at is null;
  if not found then raise exception 'CHARGER_NOT_FOUND' using errcode = '22023'; end if;
  if not public.has_org_role(v_charger.organization_id, array['owner', 'admin']::public.organization_role[]) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_owner_user_id is not null and not exists (
    select 1 from public.memberships m
    where m.organization_id = v_charger.organization_id and m.user_id = p_owner_user_id and m.role::text = 'resident') then
    raise exception 'NOT_RESIDENT' using errcode = '22023';
  end if;
  update public.chargers set owner_user_id = p_owner_user_id where id = p_charger_id;
end $$;
revoke all on function public.assign_charger_owner(uuid, uuid) from public, anon;
grant execute on function public.assign_charger_owner(uuid, uuid) to authenticated;

-- Morador so inicia recarga no PROPRIO carregador (antes: qualquer carregador do condominio).
create or replace function public.resident_request_start(p_charger_id uuid, p_connector_id integer default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_charger public.chargers%rowtype;
  v_connector integer := p_connector_id;
  v_eligible integer[];
  v_cmd uuid;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  select * into v_charger from public.chargers where id = p_charger_id and removed_at is null;
  if not found then raise exception 'CHARGER_NOT_FOUND' using errcode = '22023'; end if;
  if not exists (select 1 from public.memberships m where m.organization_id = v_charger.organization_id and m.user_id = v_user and m.role::text = 'resident') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  -- O carregador precisa estar atribuido a ESTE morador.
  if v_charger.owner_user_id is distinct from v_user then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not exists (select 1 from public.organizations o where o.id = v_charger.organization_id and o.account_type = 'condominio') then
    raise exception 'NOT_CONDOMINIO' using errcode = '22023';
  end if;
  if not public.org_has_access(v_charger.organization_id) then raise exception 'ACCESS_BLOCKED' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.tariffs t
    where t.organization_id = v_charger.organization_id and t.active and t.currency = 'BRL'
      and t.valid_from <= now() and (t.valid_until is null or t.valid_until > now())
      and (t.site_id = v_charger.site_id or t.site_id is null)
  ) then raise exception 'NO_TARIFF' using errcode = '22023'; end if;
  if not v_charger.online or v_charger.last_heartbeat_at is null or v_charger.last_heartbeat_at < now() - interval '180 seconds' then
    raise exception 'CHARGER_OFFLINE' using errcode = '22023';
  end if;
  if exists (select 1 from public.sessions s where s.organization_id = v_charger.organization_id and s.authorized_user_id = v_user and s.ended_at is null)
     or exists (select 1 from public.commands c where c.organization_id = v_charger.organization_id and c.requested_by = v_user and c.action = 'RemoteStartTransaction' and c.status in ('pending', 'sent', 'accepted', 'unknown')) then
    raise exception 'ALREADY_CHARGING' using errcode = '23505';
  end if;
  select coalesce(array_agg(c.connector_id order by c.connector_id), '{}') into v_eligible
    from public.connectors c where c.charger_id = v_charger.id and c.connector_id >= 1 and c.status::text in ('Available', 'Preparing');
  if v_connector is not null then
    if v_connector < 1 or not (v_connector = any (v_eligible)) then raise exception 'CONNECTOR_UNAVAILABLE' using errcode = '22023'; end if;
  elsif coalesce(array_length(v_eligible, 1), 0) = 1 then
    v_connector := v_eligible[1];
  elsif coalesce(array_length(v_eligible, 1), 0) > 1 then
    raise exception 'CHOOSE_CONNECTOR' using errcode = '22023';
  elsif not exists (select 1 from public.connectors c where c.charger_id = v_charger.id) and v_charger.connector_count = 1 and v_charger.status::text in ('Available', 'Preparing') then
    v_connector := 1;
  else
    raise exception 'CONNECTOR_UNAVAILABLE' using errcode = '22023';
  end if;
  if exists (select 1 from public.sessions s where s.charger_id = v_charger.id and s.connector_id = v_connector and s.ended_at is null) then
    raise exception 'CONNECTOR_BUSY' using errcode = '23505';
  end if;
  if exists (select 1 from public.commands c where c.charger_id = v_charger.id and c.action = 'RemoteStartTransaction' and c.status in ('pending', 'sent', 'accepted', 'unknown')
             and (c.payload ->> 'connectorId' is null or (c.payload ->> 'connectorId')::int = v_connector)) then
    raise exception 'START_PENDING' using errcode = '23505';
  end if;
  insert into public.commands (organization_id, charger_id, action, payload, operation_key, requested_by)
  values (v_charger.organization_id, v_charger.id, 'RemoteStartTransaction',
          jsonb_build_object('idTag', 'TK' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 18), 'connectorId', v_connector),
          'start:' || v_connector, v_user)
  returning id into v_cmd;
  return v_cmd;
end $$;
revoke all on function public.resident_request_start(uuid, integer) from public, anon;
grant execute on function public.resident_request_start(uuid, integer) to authenticated;
