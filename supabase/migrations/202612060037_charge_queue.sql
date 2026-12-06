-- Gestao de carga: fila automatica por local (charge_queue).
-- Quando a soma das sessoes ativas de um local passa do limite (sites.max_power_kw,
-- coluna ja existente), o gateway NAO inicia a nova carga: cria uma entrada "waiting"
-- aqui e inicia automaticamente (promove para "started") quando sobra capacidade —
-- seja porque outra sessao terminou, seja porque a potencia medida caiu.
-- Vale igual para carregador OCPP e disjuntor Tuya: os dois iniciam via commands,
-- entao command_id aponta para o comando aguardando. Inicio walk-up por RFID (sem
-- comando) entra com command_id nulo e id_tag preenchido.
-- Local sem max_power_kw definido nunca fila: comportamento atual preservado.
-- Idempotente: pode rodar mais de uma vez.

begin;

create table if not exists public.charge_queue (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  site_id uuid not null,
  charger_id uuid not null,
  connector_id integer,
  command_id uuid references public.commands(id) on delete set null,
  id_tag text,
  requested_by uuid references auth.users(id) on delete set null,
  status text not null default 'waiting' check (status in ('waiting', 'started', 'canceled', 'expired')),
  needed_w numeric(10, 1),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  foreign key (site_id, organization_id) references public.sites(id, organization_id) on delete cascade,
  foreign key (charger_id, organization_id) references public.chargers(id, organization_id) on delete cascade,
  unique (id, organization_id)
);

-- No maximo uma entrada "waiting" por comando (reenfileirar = nova linha).
create unique index if not exists charge_queue_waiting_command_idx
  on public.charge_queue(command_id) where status = 'waiting' and command_id is not null;

-- Ordem da fila de um local: primeiro a chegar, primeiro a sair.
create index if not exists charge_queue_site_waiting_idx
  on public.charge_queue(site_id, created_at) where status = 'waiting';

comment on table public.charge_queue is 'Fila de gestao de carga por local: entradas waiting aguardam capacidade (sites.max_power_kw) e sao promovidas a started pelo gateway quando sobra potencia.';
comment on column public.charge_queue.needed_w is 'Potencia estimada que a sessao precisa (W): nominal do carregador/conector quando conhecida; usada no teste de capacidade.';

alter table public.charge_queue enable row level security;

drop policy if exists charge_queue_member_read on public.charge_queue;
create policy charge_queue_member_read on public.charge_queue
  for select to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin', 'operator', 'technician']::public.organization_role[]));

drop policy if exists charge_queue_manage on public.charge_queue;
create policy charge_queue_manage on public.charge_queue
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner', 'admin', 'technician']::public.organization_role[]))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'technician']::public.organization_role[]));

grant select, insert, update, delete on public.charge_queue to authenticated;
grant all on public.charge_queue to service_role;

commit;
