// Loop dos disjuntores Wi-Fi (carregadores/cargas sem OCPP): vigia a fila `commands`
// dos carregadores que tem um disjuntor cadastrado e executa RemoteStart/RemoteStop
// via driver (Tuya Cloud hoje; MQTT/OpenBeken no futuro). Grava `sessions` e
// `meter_values` no MESMO formato do fluxo OCPP, entao cobranca, estorno da sobra,
// parada no limite pago e a pagina do cliente funcionam sem mudanca (triggers do banco).
import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBreakerDriver, type BreakerDriver, type BreakerMeter } from "./tuya.js";
import { createPollGate, readMsEnv } from "./polling.js";
import { gateStartByCapacity, sweepQueue } from "./capacity.js";

type BreakerRow = {
  id: string;
  organization_id: string;
  charger_id: string;
  driver: string;
  external_id: string;
  label: string | null;
  rated_amps: number | null;
  relay_on: boolean | null;
  billing_enabled: boolean;
};

type CommandRow = {
  id: string;
  organization_id: string;
  charger_id: string;
  action: string;
  payload: Record<string, unknown> | null;
  requested_by: string | null;
};

type SessionRow = { id: string; connector_id: number; ocpp_transaction_id: number | null; start_meter_wh: number | null };

type Log = (event: string, data?: Record<string, unknown>) => void;

export type BreakerRuntimeOptions = {
  registry: SupabaseClient;
  settlement: { request(): void };
  isChargerConnected?: (chargerId: string) => boolean;
  log?: Log;
  env?: NodeJS.ProcessEnv;
  driverFactory?: (kind: string) => BreakerDriver | null;
  now?: () => number;
};

// Cadencia do poll fora de sessao: rele ligado = consumo quase em tempo real (activePollMs);
// rele desligado = so presenca/heartbeat (idlePollMs, mais lento).
export function idlePollIntervalMs(breaker: { relay_on: boolean | null }, idlePollMs: number, activePollMs: number): number {
  return breaker.relay_on ? activePollMs : idlePollMs;
}

const RETRY_DELAYS_MS = [2_000, 4_000];

// Modo do disjuntor: CONTROLE (padrao, billing_enabled=false) = rele fica ligado, o gateway
// so mede o consumo e obedece ao liga/desliga manual; COBRANCA (billing_enabled=true) = rele
// ligado sem sessao ativa e desligado pela reconciliacao (ninguem carrega sem pagar).
// LOCAL COM LIMITE DE POTENCIA (gestao de carga, siteLimited=true) segue a mesma regra
// mesmo no modo controle: rele sob demanda, ligado so com sessao autorizada — senao a
// rede do condominio fica sem protecao. Local sem limite + modo controle = rele fica
// como esta, so medicao.
export function shouldForceOff(breaker: { billing_enabled: boolean }, meter: BreakerMeter, hasSession: boolean, siteLimited = false): boolean {
  return (breaker.billing_enabled || siteLimited) && meter.relayOn === true && meter.online && !hasSession;
}

const SITE_LIMIT_CACHE_MS = 300_000;

export function createBreakerRuntime(options: BreakerRuntimeOptions) {
  const { registry, settlement } = options;
  const env = options.env ?? process.env;
  const log: Log = options.log ?? ((event, data) => console.warn(JSON.stringify({ event, ...data })));
  const driverFactory = options.driverFactory ?? ((kind: string) => createBreakerDriver(kind, env));
  const isChargerConnected = options.isChargerConnected ?? (() => false);
  const commandPollMs = readMsEnv(env.BREAKER_COMMAND_POLL_MS, 10_000, 2_000, 120_000);
  const meterPollMs = readMsEnv(env.BREAKER_METER_POLL_MS, 30_000, 10_000, 300_000);
  const idlePollMs = readMsEnv(env.BREAKER_IDLE_POLL_MS, 60_000, 20_000, 600_000);
  // Com o rele ligado a leitura precisa acompanhar o consumo quase em tempo real;
  // em repouso (rele desligado) basta o poll mais lento para presenca/heartbeat.
  const activePollMs = readMsEnv(env.BREAKER_ACTIVE_POLL_MS, 20_000, 10_000, 120_000);
  const startConfirmMs = readMsEnv(env.BREAKER_START_CONFIRM_MS, 15_000, 5_000, 60_000);
  const startMinWatts = Number(env.BREAKER_START_MIN_WATTS ?? 50);
  const zeroWatts = Number(env.BREAKER_ZERO_WATTS ?? 5);
  const zeroStreakStop = Math.max(3, Number(env.BREAKER_ZERO_STREAK_STOP ?? 10));
  const heartbeatPersistMs = 60_000;

  const commandGate = createPollGate({ idleMs: commandPollMs });
  const drivers = new Map<string, BreakerDriver>();
  const processing = new Set<string>();
  const zeroStreak = new Map<string, number>();
  const needsOff = new Set<string>(); // sessionId com desligamento pendente (off falhou)
  const lastHeartbeatWrite = new Map<string, number>();
  const lastIdleRead = new Map<string, number>();
  const timers: NodeJS.Timeout[] = [];
  let breakers: BreakerRow[] = [];
  let breakersLoadedAt = 0;

  function driverFor(kind: string): BreakerDriver | null {
    const cached = drivers.get(kind);
    if (cached) return cached;
    const created = driverFactory(kind);
    if (created) drivers.set(kind, created);
    return created;
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref(); });
  }

  async function refreshBreakers(force = false): Promise<BreakerRow[]> {
    if (!force && Date.now() - breakersLoadedAt < 60_000) return breakers;
    const { data, error } = await registry.from("breakers")
      .select("id, organization_id, charger_id, driver, external_id, label, rated_amps, relay_on, billing_enabled");
    if (error) { log("breaker.list_failed", { error: error.message.slice(0, 120) }); return breakers; }
    breakers = (data ?? []) as BreakerRow[];
    breakersLoadedAt = Date.now();
    return breakers;
  }

  async function recordEvent(breakerId: string, sessionId: string | null, kind: string, payload: Record<string, unknown>) {
    const { error } = await registry.from("breaker_events").insert({ breaker_id: breakerId, session_id: sessionId, kind, payload });
    if (error) log("breaker.event_failed", { breakerId, kind, error: error.message.slice(0, 120) });
  }

  async function finishCommand(commandId: string, status: "accepted" | "rejected" | "failed", result: Record<string, unknown>) {
    const { error } = await registry.from("commands")
      .update({ status, result, completed_at: new Date().toISOString() })
      .eq("id", commandId).eq("status", "sent");
    if (error) log("breaker.command_finish_failed", { commandId, status, error: error.message.slice(0, 120) });
  }

  async function syncChargerPresence(breaker: BreakerRow, meter: BreakerMeter, sessionActive: boolean) {
    const nowIso = new Date().toISOString();
    const { error } = await registry.from("breakers").update({
      status: meter.online ? "online" : "offline",
      relay_on: meter.relayOn,
      last_seen_at: nowIso,
      last_volts: meter.volts,
      last_amps: meter.amps,
      last_watts: meter.watts,
      last_kwh_total: meter.kwhTotal,
      updated_at: nowIso,
    }).eq("id", breaker.id);
    if (error) log("breaker.state_write_failed", { breakerId: breaker.id, error: error.message.slice(0, 120) });
    // O disjuntor e a "conectividade" do carregador burro: mantem o heartbeat que o fluxo pre-pago exige (<180 s).
    if (!meter.online) {
      await registry.from("chargers").update({ online: false, status: "Offline" }).eq("id", breaker.charger_id);
      return;
    }
    const lastWrite = lastHeartbeatWrite.get(breaker.charger_id) ?? 0;
    if (Date.now() - lastWrite < heartbeatPersistMs) return;
    lastHeartbeatWrite.set(breaker.charger_id, Date.now());
    const status = sessionActive ? "Charging" : "Available";
    const { error: chargerError } = await registry.from("chargers")
      .update({ online: true, status, last_heartbeat_at: nowIso }).eq("id", breaker.charger_id);
    if (chargerError) log("breaker.heartbeat_failed", { chargerId: breaker.charger_id, error: chargerError.message.slice(0, 120) });
    await registry.from("connectors").upsert({
      organization_id: breaker.organization_id,
      charger_id: breaker.charger_id,
      connector_id: 1,
      status,
      updated_at: nowIso,
    }, { onConflict: "charger_id,connector_id" });
  }

  async function readMeterSafe(breaker: BreakerRow): Promise<BreakerMeter | null> {
    const driver = driverFor(breaker.driver);
    if (!driver) { log("breaker.driver_unavailable", { breakerId: breaker.id, driver: breaker.driver }); return null; }
    try {
      return await driver.readMeter(breaker.external_id);
    } catch (error) {
      log("breaker.read_failed", { breakerId: breaker.id, error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      return null;
    }
  }

  async function relayWithRetries(breaker: BreakerRow, turnOn: boolean): Promise<boolean> {
    const driver = driverFor(breaker.driver);
    if (!driver) return false;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        if (turnOn) await driver.on(breaker.external_id); else await driver.off(breaker.external_id);
        return true;
      } catch (error) {
        log("breaker.relay_retry", { breakerId: breaker.id, turnOn, attempt, error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
        if (attempt < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
    return false;
  }

  async function activeSession(chargerId: string): Promise<SessionRow | null> {
    const { data, error } = await registry.from("sessions")
      .select("id, connector_id, ocpp_transaction_id, start_meter_wh")
      .eq("charger_id", chargerId).is("ended_at", null)
      .order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (error) { log("breaker.session_lookup_failed", { chargerId, error: error.message.slice(0, 120) }); return null; }
    return (data as SessionRow | null) ?? null;
  }

  async function processStart(breaker: BreakerRow, command: CommandRow) {
    const idTag = typeof command.payload?.idTag === "string" ? command.payload.idTag : null;
    const connectorId = typeof command.payload?.connectorId === "number" ? command.payload.connectorId : 1;
    if (!idTag) return finishCommand(command.id, "rejected", { error: "missing_id_tag" });
    const existing = await activeSession(breaker.charger_id);
    if (existing) return finishCommand(command.id, "rejected", { error: "connector_busy" });
    const { data: charger, error: chargerError } = await registry.from("chargers")
      .select("id, organization_id, site_id").eq("id", breaker.charger_id).is("removed_at", null).maybeSingle();
    if (chargerError || !charger) return finishCommand(command.id, "rejected", { error: "charger_not_found" });

    if (!await relayWithRetries(breaker, true)) {
      await recordEvent(breaker.id, null, "start_failed", { commandId: command.id, reason: "relay_on_failed" });
      return finishCommand(command.id, "rejected", { error: "relay_on_failed" });
    }

    // Confirma carga real: potencia acima do minimo dentro da janela (o carro pode demorar alguns segundos).
    const deadline = Date.now() + startConfirmMs;
    let meter: BreakerMeter | null = null;
    let confirmed = false;
    while (Date.now() < deadline) {
      await sleep(3_000);
      meter = await readMeterSafe(breaker);
      if (meter && meter.watts !== null && meter.watts >= startMinWatts) { confirmed = true; break; }
      if (meter && !meter.online) break;
    }
    if (!confirmed) {
      await relayWithRetries(breaker, false);
      await recordEvent(breaker.id, null, "start_no_power", { commandId: command.id, minWatts: startMinWatts, meter });
      return finishCommand(command.id, "rejected", { error: "no_power_after_relay_on" });
    }

    const transactionId = randomInt(1, 2_147_483_647);
    const { error: sessionError } = await registry.from("sessions").insert({
      organization_id: charger.organization_id,
      site_id: charger.site_id,
      charger_id: breaker.charger_id,
      connector_id: connectorId,
      gateway_guarded: true,
      ocpp_transaction_id: transactionId,
      id_tag: idTag,
      authorization_type: idTag.startsWith("TP") ? "QR" : "REMOTE",
      authorized_user_id: command.requested_by,
      started_at: new Date().toISOString(),
      start_meter_wh: meter?.kwhTotal !== null && meter?.kwhTotal !== undefined ? Math.round(meter.kwhTotal * 1000) : null,
    });
    if (sessionError) {
      log("breaker.session_insert_failed", { breakerId: breaker.id, error: sessionError.message.slice(0, 160) });
      await relayWithRetries(breaker, false);
      await recordEvent(breaker.id, null, "start_failed", { commandId: command.id, reason: "session_insert_failed" });
      return finishCommand(command.id, "rejected", { error: "session_insert_failed" });
    }
    await recordEvent(breaker.id, null, "session_start", { commandId: command.id, transactionId, meter });
    await syncChargerPresence(breaker, meter!, true);
    commandGate.boost();
    return finishCommand(command.id, "accepted", { status: "Accepted", transactionId, driver: breaker.driver });
  }

  async function closeSession(breaker: BreakerRow, session: SessionRow, reason: string) {
    const meter = await readMeterSafe(breaker);
    const endWh = meter?.kwhTotal !== null && meter?.kwhTotal !== undefined ? Math.round(meter.kwhTotal * 1000) : null;
    const startWh = session.start_meter_wh === null ? null : Number(session.start_meter_wh);
    const { error } = await registry.from("sessions").update({
      ended_at: new Date().toISOString(),
      end_meter_wh: endWh !== null && startWh !== null && endWh < startWh ? startWh : endWh,
      stop_reason: reason,
    }).eq("id", session.id).is("ended_at", null);
    if (error) log("breaker.session_close_failed", { sessionId: session.id, error: error.message.slice(0, 160) });
    zeroStreak.delete(session.id);
    needsOff.delete(session.id);
    settlement.request(); // liquida logo (cobra o consumo e devolve a sobra)
    if (meter) await syncChargerPresence(breaker, meter, false);
  }

  async function processStop(breaker: BreakerRow, command: CommandRow) {
    const transactionId = Number(command.payload?.transactionId);
    if (!Number.isFinite(transactionId)) return finishCommand(command.id, "rejected", { error: "missing_transaction_id" });
    const { data: session, error } = await registry.from("sessions")
      .select("id, connector_id, ocpp_transaction_id, start_meter_wh")
      .eq("charger_id", breaker.charger_id).eq("ocpp_transaction_id", transactionId).is("ended_at", null)
      .maybeSingle();
    if (error || !session) return finishCommand(command.id, "rejected", { error: "session_not_found" });
    if (!await relayWithRetries(breaker, false)) {
      // ALERTA: relé não desligou. Mantem a sessao aberta e o loop tenta de novo a cada leitura.
      needsOff.add((session as SessionRow).id);
      await recordEvent(breaker.id, (session as SessionRow).id, "off_failed", { commandId: command.id });
      log("breaker.off_failed", { breakerId: breaker.id, sessionId: (session as SessionRow).id });
      return finishCommand(command.id, "failed", { error: "relay_off_failed" });
    }
    await recordEvent(breaker.id, (session as SessionRow).id, "session_stop", { commandId: command.id, transactionId });
    await closeSession(breaker, session as SessionRow, "Remote");
    return finishCommand(command.id, "accepted", { status: "Accepted", transactionId });
  }

  async function pollCommands() {
    const list = await refreshBreakers();
    if (!list.length) return;
    const chargerIds = list.map((breaker) => breaker.charger_id);
    const { data: commands, error } = await registry.from("commands")
      .select("id, organization_id, charger_id, action, payload, requested_by")
      .in("charger_id", chargerIds)
      .in("action", ["RemoteStartTransaction", "RemoteStopTransaction"])
      .eq("status", "pending")
      .order("requested_at", { ascending: true })
      .limit(10);
    if (error) { log("breaker.commands_poll_failed", { error: error.message.slice(0, 120) }); return; }
    for (const command of (commands ?? []) as CommandRow[]) {
      if (processing.has(command.id)) continue;
      const breaker = list.find((item) => item.charger_id === command.charger_id);
      if (!breaker) continue;
      if (isChargerConnected(command.charger_id)) continue; // carregador fala OCPP por WS: o fluxo OCPP despacha
      if (command.action === "RemoteStartTransaction") {
        // Portao de capacidade ANTES de reivindicar: se nao couber no limite do
        // local, o comando segue pending na fila e este mesmo loop reavalia no
        // proximo ciclo (promocao automatica quando sobra potencia).
        const { data: charger } = await registry.from("chargers")
          .select("id, organization_id, site_id").eq("id", breaker.charger_id).is("removed_at", null).maybeSingle();
        if (charger) {
          const connectorId = typeof command.payload?.connectorId === "number" ? command.payload.connectorId : 1;
          const gate = await gateStartByCapacity(registry, {
            organizationId: charger.organization_id, siteId: charger.site_id,
            chargerId: breaker.charger_id, connectorId, commandId: command.id,
          });
          if (gate.result === "queued") {
            if (gate.enqueued) {
              log("breaker.queued_capacity", { breakerId: breaker.id, commandId: command.id, loadW: gate.decision.loadW, limitW: gate.decision.limitW, neededW: gate.decision.neededW });
              await recordEvent(breaker.id, null, "queued_capacity", { commandId: command.id, loadW: gate.decision.loadW, limitW: gate.decision.limitW, neededW: gate.decision.neededW });
            }
            continue;
          }
        }
      }
      processing.add(command.id);
      try {
        // Reivindica o comando para nao processar em dobro.
        const { data: claimed } = await registry.from("commands")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", command.id).eq("status", "pending").select("id").maybeSingle();
        if (!claimed) continue;
        if (command.action === "RemoteStartTransaction") await processStart(breaker, command);
        else await processStop(breaker, command);
      } catch (error) {
        log("breaker.command_failed", { commandId: command.id, error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      } finally {
        processing.delete(command.id);
      }
    }
  }

  async function pollSessionMeters() {
    const list = await refreshBreakers();
    for (const breaker of list) {
      if (isChargerConnected(breaker.charger_id)) continue;
      const session = await activeSession(breaker.charger_id);
      if (!session) continue;
      const meter = await readMeterSafe(breaker);
      if (!meter) continue;
      await syncChargerPresence(breaker, meter, true);
      // Desligamento pendente (off falhou antes): tenta de novo a cada leitura ate conseguir.
      if (needsOff.has(session.id)) {
        if (await relayWithRetries(breaker, false)) {
          await recordEvent(breaker.id, session.id, "off_recovered", {});
          await closeSession(breaker, session, "Remote");
        }
        continue;
      }
      if (meter.kwhTotal !== null && meter.online) {
        const valueWh = Math.round(meter.kwhTotal * 1000);
        const startWh = session.start_meter_wh === null ? null : Number(session.start_meter_wh);
        const regression = startWh !== null && valueWh < startWh;
        const { error } = await registry.from("meter_values").insert({
          organization_id: breaker.organization_id,
          session_id: session.id,
          charger_id: breaker.charger_id,
          connector_id: session.connector_id,
          sampled_at: new Date().toISOString(),
          measurand: "Energy.Active.Import.Register",
          value: valueWh,
          unit: "Wh",
          requires_review: regression,
          review_reason: regression ? "energy_regression" : null,
        });
        if (error) log("breaker.meter_insert_failed", { sessionId: session.id, error: error.message.slice(0, 120) });
      }
      // Fim por corrente ~0 sustentada (carregador burro nao avisa que terminou).
      const drawing = meter.watts !== null && meter.watts >= zeroWatts;
      const streak = drawing || !meter.online ? 0 : (zeroStreak.get(session.id) ?? 0) + 1;
      zeroStreak.set(session.id, streak);
      if (streak >= zeroStreakStop) {
        log("breaker.auto_stop_zero_current", { breakerId: breaker.id, sessionId: session.id, streak });
        await relayWithRetries(breaker, false);
        await recordEvent(breaker.id, session.id, "auto_stop_zero_current", { streak });
        await closeSession(breaker, session, "NoCurrent");
      }
    }
  }

  // Se o local do carregador tem limite de potencia definido (gestao de carga).
  // Cache de 5 min por carregador: muda raramente e evita 2 consultas por ciclo.
  const siteLimitCache = new Map<string, { limited: boolean; at: number }>();
  async function siteHasLimit(chargerId: string): Promise<boolean> {
    const cached = siteLimitCache.get(chargerId);
    if (cached && Date.now() - cached.at < SITE_LIMIT_CACHE_MS) return cached.limited;
    let limited = false;
    try {
      const { data: charger } = await registry.from("chargers").select("site_id").eq("id", chargerId).maybeSingle();
      if (charger?.site_id) {
        const { data: site } = await registry.from("sites").select("max_power_kw").eq("id", charger.site_id).maybeSingle();
        limited = site?.max_power_kw !== null && site?.max_power_kw !== undefined && Number(site.max_power_kw) > 0;
      }
    } catch (error) {
      log("breaker.site_limit_check_failed", { chargerId, error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
    }
    siteLimitCache.set(chargerId, { limited, at: Date.now() });
    return limited;
  }

  async function pollIdleBreakers() {
    const list = await refreshBreakers();
    for (const breaker of list) {
      if (isChargerConnected(breaker.charger_id)) continue;
      const last = lastIdleRead.get(breaker.id) ?? 0;
      const pollMs = idlePollIntervalMs(breaker, idlePollMs, activePollMs);
      if (Date.now() - last < pollMs) continue;
      lastIdleRead.set(breaker.id, Date.now());
      if (await activeSession(breaker.charger_id)) continue; // em sessao o poll de medicao ja atualiza
      const meter = await readMeterSafe(breaker);
      if (!meter) {
        await registry.from("breakers").update({ status: "offline", updated_at: new Date().toISOString() }).eq("id", breaker.id);
        continue;
      }
      await syncChargerPresence(breaker, meter, false);
      // Reconciliacao continua: rele ligado sem sessao ativa = desliga no modo
      // cobranca OU em local com limite de potencia (rele sob demanda). No modo
      // controle sem limite (padrao) o rele fica como esta e o loop so mede.
      if (shouldForceOff(breaker, meter, false, await siteHasLimit(breaker.charger_id))) {
        log("breaker.reconcile_orphan_relay", { breakerId: breaker.id });
        if (await relayWithRetries(breaker, false)) await recordEvent(breaker.id, null, "reconcile_off", { meter });
      }
    }
  }

  async function reconcileOnBoot() {
    const list = await refreshBreakers(true);
    for (const breaker of list) {
      if (isChargerConnected(breaker.charger_id)) continue;
      const meter = await readMeterSafe(breaker);
      if (!meter) continue;
      const session = await activeSession(breaker.charger_id);
      await syncChargerPresence(breaker, meter, Boolean(session));
      // No boot vale a mesma regra: modo cobranca ou local com limite = sob demanda.
      if (shouldForceOff(breaker, meter, Boolean(session), await siteHasLimit(breaker.charger_id))) {
        log("breaker.boot_reconcile_off", { breakerId: breaker.id });
        if (await relayWithRetries(breaker, false)) await recordEvent(breaker.id, null, "reconcile_off", { boot: true, meter });
      }
    }
  }

  // Chamadas do painel (endpoints HTTP internos): teste e liga/desliga manual.
  async function manualRelay(breakerId: string, turnOn: boolean): Promise<{ ok: boolean; error?: string }> {
    const { data: breaker, error } = await registry.from("breakers")
      .select("id, organization_id, charger_id, driver, external_id, label, rated_amps, relay_on, billing_enabled")
      .eq("id", breakerId).maybeSingle();
    if (error || !breaker) return { ok: false, error: "breaker_not_found" };
    if (isChargerConnected((breaker as BreakerRow).charger_id)) return { ok: false, error: "charger_on_ocpp" };
    if (!await relayWithRetries(breaker as BreakerRow, turnOn)) return { ok: false, error: "relay_command_failed" };
    const meter = await readMeterSafe(breaker as BreakerRow);
    if (meter) await syncChargerPresence(breaker as BreakerRow, meter, false);
    await recordEvent(breakerId, null, "manual_relay", { on: turnOn });
    return { ok: true };
  }

  async function sweepChargeQueue() {
    try {
      const { expired, canceled } = await sweepQueue(registry);
      if (expired || canceled) log("breaker.queue_sweep", { expired, canceled });
    } catch (error) {
      log("breaker.queue_sweep_failed", { error: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
    }
  }

  return {
    start() {
      void reconcileOnBoot();
      timers.push(setInterval(() => { if (commandGate.due()) void pollCommands(); }, 1_000));
      timers.push(setInterval(() => void pollSessionMeters(), meterPollMs));
      timers.push(setInterval(() => void pollIdleBreakers(), Math.min(activePollMs, idlePollMs, 30_000)));
      // Manutencao da fila de carga (expira esperas antigas, cancela orfas): cobre
      // todos os sites, inclusive os sem disjuntor, porque o registro e global.
      timers.push(setInterval(() => void sweepChargeQueue(), 60_000));
      for (const timer of timers) timer.unref();
      log("breaker.runtime_started", { commandPollMs, meterPollMs, idlePollMs, activePollMs });
    },
    stop() { for (const timer of timers) clearInterval(timer); },
    manualRelay,
    driverFor,
  };
}
