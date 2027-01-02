-- Retomada de recarga depois de queda de energia ou de internet (2027-01-02).
-- Ideia: em vez de encerrar e liquidar quando o carregador some, a sessao fica PAUSADA por uma janela
-- (padrao 60 min, OCPP_RESUME_WINDOW_MINUTES no gateway) e tenta continuar de onde parou, no mesmo
-- pagamento. So liquida quando a janela vence, quando o cabo sai ou quando o cliente desiste.
-- Pode rodar uma vez; e idempotente (add column if not exists + create or replace).

begin;

-- 1) Colunas de pausa e de trecho de medicao na sessao.
--    segment_start_meter_wh: registro no inicio do trecho atual (muda quando o medidor reinicia no reboot).
--    meter_offset_wh: energia ja somada nos trechos anteriores (Wh).
alter table public.sessions
  add column if not exists pause_started_at timestamptz,
  add column if not exists pause_reason text,
  add column if not exists resume_window_until timestamptz,
  add column if not exists segment_start_meter_wh numeric(14, 3),
  add column if not exists segment_started_at timestamptz,
  add column if not exists meter_offset_wh numeric(14, 3) not null default 0,
  add column if not exists resume_attempts integer not null default 0,
  add column if not exists last_resume_command_id uuid,
  add column if not exists last_resume_at timestamptz;

create index if not exists sessions_resume_window_idx
  on public.sessions (resume_window_until)
  where ended_at is null and resume_window_until is not null;

-- 2) Fim de sessao somando os trechos. Devolve o valor no mesmo padrao do StartTransaction
--    (registro acumulado), que e o que a liquidacao sabe ler: energia = end_meter_wh - start_meter_wh.
create or replace function public.telektro_session_end_wh(p_session_id uuid)
returns numeric language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions%rowtype;
  v_segment numeric;
  v_last numeric;
  v_unit text;
begin
  select * into s from public.sessions where id = p_session_id;
  if not found or s.start_meter_wh is null then return null; end if;
  v_segment := coalesce(s.segment_start_meter_wh, s.start_meter_wh);
  select m.value, m.unit into v_last, v_unit
    from public.meter_values m
    where m.session_id = s.id
      and m.measurand = 'Energy.Active.Import.Register'
      and (s.segment_started_at is null or m.sampled_at >= s.segment_started_at)
    order by m.sampled_at desc, m.id desc
    limit 1;
  if v_last is null then return s.start_meter_wh + coalesce(s.meter_offset_wh, 0); end if;
  if lower(coalesce(v_unit, 'wh')) = 'kwh' then v_last := v_last * 1000; end if;
  return s.start_meter_wh + coalesce(s.meter_offset_wh, 0) + greatest(0, v_last - v_segment);
end $$;

revoke all on function public.telektro_session_end_wh(uuid) from public, anon, authenticated;
grant execute on function public.telektro_session_end_wh(uuid) to service_role;

-- 3) Fechamento de sessoes orfas agora respeita a janela de retomada.
--    - janela aberta: nao e orfa, o carregador pode voltar e continuar;
--    - janela vencida: fecha com stop_reason 'ResumeTimeout' e liquida normal (cobra o medido, devolve a sobra);
--    - sem janela: comportamento antigo (inatividade de p_minutes ou reboot do carregador), 'OrphanTimeout'.
create or replace function public.telektro_close_orphan_sessions(p_minutes integer default 20)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions%rowtype;
  v_last_hb timestamptz;
  v_boot timestamptz;
  v_mv_at timestamptz;
  v_activity timestamptz;
  v_end_wh numeric;
  v_ended timestamptz;
  v_reason text;
  v_n integer := 0;
  v_pid uuid;
begin
  if p_minutes is null or p_minutes < 5 or p_minutes > 240 then raise exception 'INVALID_MINUTES'; end if;
  for s in select * from public.sessions where ended_at is null and started_at is not null order by started_at for update skip locked loop
    -- Dentro da janela: segura (o gateway tenta retomar quando o carregador voltar).
    if s.resume_window_until is not null and s.resume_window_until > now() then continue; end if;
    select c.last_heartbeat_at, c.last_boot_at into v_last_hb, v_boot from public.chargers c where c.id = s.charger_id;
    select m.sampled_at into v_mv_at
      from public.meter_values m
      where m.session_id = s.id and m.measurand = 'Energy.Active.Import.Register'
      order by m.sampled_at desc, m.id desc limit 1;
    v_activity := greatest(s.started_at, coalesce(v_last_hb, s.started_at), coalesce(v_mv_at, s.started_at),
      coalesce((select max(m2.created_at) from public.meter_values m2 where m2.session_id = s.id), s.started_at));
    if s.resume_window_until is null
       and not (v_activity < now() - make_interval(mins => p_minutes)
                or (v_boot is not null and v_boot > s.started_at and v_boot < now() - interval '3 minutes')) then
      continue;
    end if;
    v_reason := case when s.resume_window_until is not null then 'ResumeTimeout' else 'OrphanTimeout' end;
    v_end_wh := public.telektro_session_end_wh(s.id);
    v_ended := least(now(), greatest(s.started_at, coalesce(v_mv_at, v_activity)));
    update public.sessions
      set ended_at = v_ended, end_meter_wh = v_end_wh, stop_reason = v_reason,
          pause_started_at = null, pause_reason = null, resume_window_until = null
      where id = s.id and ended_at is null;
    -- Na retomada vencida a transacao ja terminou no carregador: nao manda parada de novo.
    if v_reason = 'OrphanTimeout' then
      insert into public.commands (organization_id, charger_id, action, payload, operation_key, requested_by)
      select s.organization_id, s.charger_id, 'RemoteStopTransaction', jsonb_build_object('transactionId', s.ocpp_transaction_id), 'stop:' || s.ocpp_transaction_id, null
      where s.ocpp_transaction_id is not null and s.ocpp_transaction_id > 0
        and not exists (select 1 from public.commands x where x.charger_id = s.charger_id and x.operation_key = 'stop:' || s.ocpp_transaction_id and x.status in ('pending', 'sent', 'accepted'));
    end if;
    select p.id into v_pid from public.eletroposto_payments p where p.session_id = s.id and p.status = 'charging' for update;
    if v_pid is not null then
      if v_reason = 'OrphanTimeout' then
        update public.eletroposto_payments set needs_attention = true, attention_reason = 'orphan_session_closed', updated_at = now() where id = v_pid;
      end if;
      perform public.eletroposto_advance(v_pid);
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

revoke all on function public.telektro_close_orphan_sessions(integer) from public, anon, authenticated;
grant execute on function public.telektro_close_orphan_sessions(integer) to service_role;

-- 4) Fila a retomada: RemoteStartTransaction com a MESMA idTag do pagamento, em chave propria
--    ('resume:<sessao>'), para nao colidir com o start original ('start:<conector>').
create or replace function public.telektro_resume_session(p_session_id uuid, p_force boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_s public.sessions%rowtype;
  v_p public.eletroposto_payments%rowtype;
  v_cmd uuid;
begin
  select * into v_s from public.sessions where id = p_session_id for update;
  if not found or v_s.ended_at is not null then return 'session_closed'; end if;
  if v_s.resume_window_until is not null and v_s.resume_window_until <= now() then return 'window_expired'; end if;
  select * into v_p from public.eletroposto_payments where session_id = v_s.id and status = 'charging' for update;
  if not found then return 'no_payment'; end if;
  if v_p.id_tag is null then return 'no_tag'; end if;
  if not coalesce(p_force, false) and coalesce(v_s.resume_attempts, 0) >= 3 then return 'attempts_exhausted'; end if;
  -- Uma tentativa a cada 60 s, mesmo quando o cliente aperta o botao varias vezes.
  if v_s.last_resume_at is not null and v_s.last_resume_at > now() - interval '60 seconds' then return 'throttled'; end if;
  if exists (select 1 from public.commands c where c.charger_id = v_s.charger_id and c.action = 'RemoteStartTransaction'
             and c.operation_key = 'resume:' || v_s.id::text and c.status in ('pending', 'sent', 'accepted', 'unknown')) then
    return 'already_queued';
  end if;
  insert into public.commands (organization_id, charger_id, action, payload, operation_key, requested_by)
  values (v_s.organization_id, v_s.charger_id, 'RemoteStartTransaction',
          jsonb_build_object('idTag', v_p.id_tag, 'connectorId', v_s.connector_id),
          'resume:' || v_s.id::text, null)
  returning id into v_cmd;
  update public.sessions
    set resume_attempts = coalesce(resume_attempts, 0) + 1, last_resume_command_id = v_cmd, last_resume_at = now()
    where id = v_s.id;
  return 'queued';
end $$;

revoke all on function public.telektro_resume_session(uuid, boolean) from public, anon, authenticated;
grant execute on function public.telektro_resume_session(uuid, boolean) to service_role;

-- 5) Botoes do cliente na pagina da recarga.
--    Continuar: retoma agora (o cliente voltou e o automatico nao conseguiu).
create or replace function public.eletroposto_request_resume(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_p public.eletroposto_payments%rowtype;
  v_s public.sessions%rowtype;
begin
  select * into v_p from public.eletroposto_payments where public_token = p_token;
  if not found or v_p.status <> 'charging' or v_p.session_id is null then return 'not_charging'; end if;
  select * into v_s from public.sessions where id = v_p.session_id;
  if not found or v_s.ended_at is not null then return 'not_charging'; end if;
  if v_s.pause_started_at is null then return 'not_paused'; end if;
  return public.telektro_resume_session(v_p.session_id, true);
end $$;

revoke all on function public.eletroposto_request_resume(text) from public, anon, authenticated;
grant execute on function public.eletroposto_request_resume(text) to service_role;

--    Nao vou continuar: encerra agora e devolve a sobra, sem esperar a janela.
create or replace function public.eletroposto_end_hold(p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_p public.eletroposto_payments%rowtype;
  v_s public.sessions%rowtype;
  v_end numeric;
begin
  select * into v_p from public.eletroposto_payments where public_token = p_token;
  if not found or v_p.status <> 'charging' or v_p.session_id is null then return 'not_charging'; end if;
  select * into v_s from public.sessions where id = v_p.session_id and ended_at is null for update;
  if not found then return 'not_charging'; end if;
  v_end := public.telektro_session_end_wh(v_s.id);
  update public.sessions
    set ended_at = now(), end_meter_wh = v_end, stop_reason = 'DriverEnded',
        pause_started_at = null, pause_reason = null, resume_window_until = null
    where id = v_s.id;
  perform public.eletroposto_advance(v_p.id);
  return 'ended';
end $$;

revoke all on function public.eletroposto_end_hold(text) from public, anon, authenticated;
grant execute on function public.eletroposto_end_hold(text) to service_role;

-- 6) Consumo ao vivo e teto do valor pago somando os trechos (offset + trecho atual).
create or replace function public.eletroposto_on_meter_value() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_p public.eletroposto_payments%rowtype;
  v_s public.sessions%rowtype;
  v_wh numeric;
  v_energy numeric;
  v_cost numeric;
begin
  if new.session_id is null or new.measurand <> 'Energy.Active.Import.Register' or coalesce(new.requires_review, false) then return new; end if;
  begin
    select * into v_p from public.eletroposto_payments where session_id = new.session_id and status = 'charging';
    if not found then return new; end if;
    select * into v_s from public.sessions where id = new.session_id;
    if v_s.start_meter_wh is null or v_s.ended_at is not null then return new; end if;
    v_wh := case when lower(coalesce(new.unit, 'wh')) = 'kwh' then new.value * 1000 else new.value end;
    v_energy := coalesce(v_s.meter_offset_wh, 0) + greatest(0, v_wh - coalesce(v_s.segment_start_meter_wh, v_s.start_meter_wh));
    update public.eletroposto_payments set energy_wh = v_energy, updated_at = now() where id = v_p.id;
    v_cost := v_energy / 1000.0 * v_p.price_per_kwh + v_p.session_fee;
    if v_cost >= v_p.cap_amount * (1 - v_p.stop_margin_pct / 100.0) and v_s.ocpp_transaction_id is not null and v_s.ocpp_transaction_id > 0
       and not exists (select 1 from public.commands c where c.charger_id = v_s.charger_id and c.action = 'RemoteStopTransaction'
                       and c.payload ->> 'transactionId' = v_s.ocpp_transaction_id::text and c.status in ('pending', 'sent', 'accepted', 'unknown')) then
      insert into public.commands (organization_id, charger_id, action, payload, operation_key, requested_by)
      values (v_s.organization_id, v_s.charger_id, 'RemoteStopTransaction', jsonb_build_object('transactionId', v_s.ocpp_transaction_id), 'stop:' || v_s.ocpp_transaction_id, null);
    end if;
  exception when others then
    raise warning 'eletroposto_on_meter_value: %', sqlerrm;
  end;
  return new;
end $$;

revoke all on function public.eletroposto_on_meter_value() from public, anon, authenticated;

-- 7) Sessao que esta CONTINUANDO um pagamento ativo nao pode ser derrubada pelo gatilho de inicio.
create or replace function public.eletroposto_on_session_start() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_p public.eletroposto_payments%rowtype;
begin
  if new.id_tag is null or new.id_tag not like 'TP%' then return new; end if;
  begin
    select * into v_p from public.eletroposto_payments where id_tag = new.id_tag and charger_id = new.charger_id for update;
    if found and v_p.status = 'starting' then
      update public.eletroposto_payments set status = 'charging', session_id = new.id, updated_at = now() where id = v_p.id;
    elsif found and v_p.status = 'charging' then
      -- Retomada: o gateway responde com a mesma transacao e nao cria sessao nova. Se chegar aqui, nao mata.
      return new;
    elsif new.ocpp_transaction_id is not null and new.ocpp_transaction_id > 0 then
      insert into public.commands (organization_id, charger_id, action, payload, operation_key, requested_by)
      values (new.organization_id, new.charger_id, 'RemoteStopTransaction', jsonb_build_object('transactionId', new.ocpp_transaction_id), 'stop:' || new.ocpp_transaction_id, null);
    end if;
  exception when others then
    raise warning 'eletroposto_on_session_start: %', sqlerrm;
  end;
  return new;
end $$;

revoke all on function public.eletroposto_on_session_start() from public, anon, authenticated;

-- 8) Alerta de carregador offline com sessao aberta so depois da janela (senao o painel enche de alerta falso).
create or replace function public.eletroposto_advance(p_id uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r public.eletroposto_payments%rowtype;
  v_s public.sessions%rowtype;
  v_cmd_status text;
  v_wh numeric;
  v_due numeric;
  v_charged numeric;
  v_n integer := 0;
begin
  update public.eletroposto_payments set status = 'expired', updated_at = now()
    where status = 'awaiting_payment' and expires_at < now() - interval '2 minutes' and (p_id is null or id = p_id);

  for r in select * from public.eletroposto_payments where status in ('starting', 'charging') and (p_id is null or id = p_id) order by created_at for update skip locked loop
    if r.status = 'starting' then
      select c.status into v_cmd_status from public.commands c where c.id = r.start_command_id;
      if v_cmd_status in ('rejected', 'failed') or r.paid_at < now() - interval '12 minutes' then
        update public.eletroposto_payments set status = 'settling', charged_amount = 0, refund_amount = cap_amount, energy_wh = 0,
          refund_reason = case when v_cmd_status in ('rejected', 'failed') then 'start_rejected' else 'start_timeout' end, updated_at = now() where id = r.id;
        v_n := v_n + 1;
      end if;
    else
      select * into v_s from public.sessions where id = r.session_id;
      if not found then continue; end if;
      if v_s.ended_at is null then
        -- Sessao aberta: carregador sem sinal ha muito tempo vira alerta (nao cobra nem devolve sozinho).
        -- Durante a janela de retomada e esperado ficar sem sinal: nao alarma.
        if v_s.resume_window_until is null
           and exists (select 1 from public.chargers c where c.id = r.charger_id and (not c.online or c.last_heartbeat_at is null or c.last_heartbeat_at < now() - interval '30 minutes')) then
          update public.eletroposto_payments set needs_attention = true, attention_reason = 'charger_offline_open_session' where id = r.id and not needs_attention;
        end if;
        continue;
      end if;
      if v_s.start_meter_wh is null or v_s.end_meter_wh is null or v_s.end_meter_wh < v_s.start_meter_wh then
        update public.eletroposto_payments set status = 'review', needs_attention = true, attention_reason = 'invalid_meter_readings', updated_at = now() where id = r.id;
        v_n := v_n + 1;
        continue;
      end if;
      v_wh := v_s.end_meter_wh - v_s.start_meter_wh;
      v_due := case when v_wh <= 0 then 0 else round(v_wh / 1000.0 * r.price_per_kwh + r.session_fee, 2) end;
      v_charged := least(v_due, r.cap_amount);
      update public.eletroposto_payments set status = 'settling', energy_wh = v_wh, charged_amount = v_charged, refund_amount = r.cap_amount - v_charged,
        refund_reason = coalesce(refund_reason, case when v_due > r.cap_amount then 'cap_reached' else 'leftover' end),
        needs_attention = needs_attention or v_due > r.cap_amount,
        attention_reason = case when v_due > r.cap_amount then 'consumption_above_cap_operator_absorbs' else attention_reason end,
        updated_at = now() where id = r.id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

revoke all on function public.eletroposto_advance(uuid) from public, anon, authenticated;
grant execute on function public.eletroposto_advance(uuid) to service_role;

-- 9) Leitura das colunas novas pela sessao autenticada (o painel do dono mostra a pausa; nada sensivel).
grant select (pause_started_at, pause_reason, resume_window_until) on public.sessions to authenticated;

commit;
