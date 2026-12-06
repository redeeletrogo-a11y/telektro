-- Disjuntores Wi-Fi (carregadores/cargas sem OCPP): cadastro por carregador e trilha de eventos.
-- O gateway (service_role) grava leituras e sessoes; o painel (authenticated) le e gerencia.
-- O segredo do driver (ex.: Client Secret da Tuya) NUNCA fica aqui: so o identificador externo do dispositivo.
-- Idempotente: pode rodar mais de uma vez.

begin;

create table if not exists public.breakers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  charger_id uuid not null references public.chargers(id) on delete cascade,
  driver text not null check (driver in ('tuya', 'mqtt')),
  external_id text not null check (char_length(external_id) between 1 and 128),
  label text check (label is null or char_length(label) between 1 and 120),
  rated_amps numeric check (rated_amps is null or (rated_amps > 0 and rated_amps <= 1000)),
  status text not null default 'unknown' check (status in ('unknown', 'online', 'offline', 'error')),
  relay_on boolean,
  last_seen_at timestamptz,
  last_volts numeric,
  last_amps numeric,
  last_watts numeric,
  last_kwh_total numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (charger_id),
  unique (organization_id, driver, external_id)
);

create index if not exists breakers_org_idx on public.breakers (organization_id);

create table if not exists public.breaker_events (
  id bigint generated always as identity primary key,
  breaker_id uuid not null references public.breakers(id) on delete cascade,
  session_id uuid references public.sessions(id) on delete set null,
  kind text not null check (kind in (
    'registered', 'removed',
    'session_start', 'session_stop', 'start_failed', 'start_no_power',
    'off_failed', 'off_recovered', 'auto_stop_zero_current',
    'reconcile_off', 'manual_relay', 'test_connection', 'test_relay'
  )),
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists breaker_events_breaker_idx on public.breaker_events (breaker_id, occurred_at desc);

alter table public.breakers enable row level security;
alter table public.breaker_events enable row level security;

drop policy if exists breakers_member_read on public.breakers;
create policy breakers_member_read on public.breakers
  for select to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin', 'operator', 'technician']::public.organization_role[]));

drop policy if exists breakers_manage on public.breakers;
create policy breakers_manage on public.breakers
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin', 'technician']::public.organization_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'technician']::public.organization_role[]));

drop policy if exists breaker_events_member_read on public.breaker_events;
create policy breaker_events_member_read on public.breaker_events
  for select to authenticated
  using (exists (
    select 1 from public.breakers b
    where b.id = breaker_id
      and public.has_org_role(b.organization_id, array['owner', 'admin', 'operator', 'technician']::public.organization_role[])
  ));

grant select, insert, update, delete on public.breakers to authenticated;
grant select on public.breaker_events to authenticated;
grant all on public.breakers, public.breaker_events to service_role;
grant all on sequence public.breaker_events_id_seq to service_role;

commit;
