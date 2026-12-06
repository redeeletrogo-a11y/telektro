// Gestao de carga por local: mede a potencia em uso (sessoes ativas do local,
// mais disjuntores ligados sem sessao, que e o caso do modo controle), testa se
// uma nova carga cabe no limite (sites.max_power_kw) e mantem a fila automatica
// (charge_queue). O motor NAO cria um executor novo: o comando segue "pending" e
// os loops que ja existem (poll OCPP e poll dos disjuntores) reavaliam a cada
// ciclo; quando sobra capacidade o mesmo fluxo normal inicia a carga e a entrada
// da fila e marcada como started. Local sem max_power_kw nunca fila.
import type { SupabaseClient } from "@supabase/supabase-js";

// Carregador sem potencia nominal cadastrada: assume 7 kW (wallbox comum) para nao
// subestimar a reserva. Conservador de proposito: prefere enfileirar a estourar o limite.
export const DEFAULT_SESSION_W = 7000;
// Entrada esperando ha mais que isso expira e o comando e rejeitado (queue_expired).
export const QUEUE_EXPIRY_MS = 6 * 60 * 60 * 1000;

export type CapacityDecision = {
  ok: boolean;
  unlimited: boolean;
  limitW: number | null;
  loadW: number;
  neededW: number;
};

export type GateResult = {
  result: "proceed" | "queued";
  enqueued: boolean;
  decision: CapacityDecision;
};

const kwToW = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
};

export async function siteLimitW(registry: SupabaseClient, siteId: string): Promise<number | null> {
  const { data, error } = await registry.from("sites").select("max_power_kw").eq("id", siteId).maybeSingle();
  if (error) throw error;
  return kwToW(data?.max_power_kw);
}

// Potencia reservada para uma carga nova: nominal do conector, senao do carregador, senao o padrao.
export async function neededW(registry: SupabaseClient, chargerId: string, connectorId: number | null): Promise<number> {
  if (connectorId !== null) {
    const { data: connector, error } = await registry.from("connectors")
      .select("max_power_kw").eq("charger_id", chargerId).eq("connector_id", connectorId).maybeSingle();
    if (error) throw error;
    const connectorW = kwToW(connector?.max_power_kw);
    if (connectorW) return connectorW;
  }
  const { data: charger, error } = await registry.from("chargers").select("max_power_kw").eq("id", chargerId).maybeSingle();
  if (error) throw error;
  return kwToW(charger?.max_power_kw) ?? DEFAULT_SESSION_W;
}

type ActiveSession = { id: string; charger_id: string; connector_id: number | null };

// Potencia atual de uma sessao: medicao ao vivo se houver, senao a nominal reservada.
async function sessionPowerW(registry: SupabaseClient, session: ActiveSession): Promise<number> {
  const { data: breaker, error: breakerError } = await registry.from("breakers")
    .select("last_watts").eq("charger_id", session.charger_id).maybeSingle();
  if (breakerError) throw breakerError;
  if (breaker && breaker.last_watts !== null && breaker.last_watts !== undefined) return Number(breaker.last_watts);
  const { data: sample, error: sampleError } = await registry.from("meter_values")
    .select("value").eq("session_id", session.id).eq("measurand", "Power.Active.Import")
    .order("sampled_at", { ascending: false }).limit(1).maybeSingle();
  if (sampleError) throw sampleError;
  if (sample && sample.value !== null && sample.value !== undefined) return Number(sample.value);
  // Sessao recem-iniciada ainda sem medicao: reserva a nominal ate o carro assinar a curva.
  return neededW(registry, session.charger_id, session.connector_id);
}

// Carga atual do local em watts: sessoes ativas (medida ou nominal) + disjuntores
// ligados sem sessao (modo controle, onde o consumo real nao passa por sessao).
export async function siteLoadW(registry: SupabaseClient, siteId: string): Promise<number> {
  const { data: sessions, error } = await registry.from("sessions")
    .select("id, charger_id, connector_id").eq("site_id", siteId).is("ended_at", null);
  if (error) throw error;
  const active = (sessions ?? []) as ActiveSession[];
  let total = 0;
  for (const session of active) total += await sessionPowerW(registry, session);
  const sessionChargers = new Set(active.map((session) => session.charger_id));
  const { data: siteChargers, error: chargersError } = await registry.from("chargers")
    .select("id").eq("site_id", siteId);
  if (chargersError) throw chargersError;
  const siteChargerIds = new Set((siteChargers ?? []).map((charger: { id: string }) => charger.id));
  const { data: breakers, error: breakersError } = await registry.from("breakers")
    .select("charger_id, last_watts").eq("relay_on", true);
  if (breakersError) throw breakersError;
  for (const breaker of breakers ?? []) {
    // So conta rele ligado DESTE local e sem sessao (com sessao ja entrou acima).
    if (!siteChargerIds.has(breaker.charger_id) || sessionChargers.has(breaker.charger_id)) continue;
    total += breaker.last_watts !== null && breaker.last_watts !== undefined ? Number(breaker.last_watts) : 0;
  }
  return total;
}

export async function canStart(
  registry: SupabaseClient,
  args: { siteId: string; chargerId: string; connectorId: number | null },
): Promise<CapacityDecision> {
  const limitW = await siteLimitW(registry, args.siteId);
  if (limitW === null) return { ok: true, unlimited: true, limitW: null, loadW: 0, neededW: 0 };
  const loadW = await siteLoadW(registry, args.siteId);
  const needed = await neededW(registry, args.chargerId, args.connectorId);
  return { ok: loadW + needed <= limitW, unlimited: false, limitW, loadW, neededW: needed };
}

// Insere na fila; a restricao unica (um waiting por comando) torna a reavaliacao
// do loop idempotente. Retorna true quando a linha e nova.
export async function enqueue(
  registry: SupabaseClient,
  args: { organizationId: string; siteId: string; chargerId: string; connectorId: number | null; commandId: string; neededW: number },
): Promise<boolean> {
  const { error } = await registry.from("charge_queue").insert({
    organization_id: args.organizationId,
    site_id: args.siteId,
    charger_id: args.chargerId,
    connector_id: args.connectorId,
    command_id: args.commandId,
    needed_w: args.neededW,
  });
  if (!error) return true;
  if (error.code === "23505") return false;
  throw error;
}

export async function markStartedByCommand(registry: SupabaseClient, commandId: string): Promise<void> {
  const { error } = await registry.from("charge_queue")
    .update({ status: "started", started_at: new Date().toISOString() })
    .eq("command_id", commandId).eq("status", "waiting");
  if (error) throw error;
}

// Portao unico dos dois fluxos de inicio (OCPP e disjuntor): cabe -> proceed (e a
// entrada da fila, se havia, vira started); nao cabe -> queued (comando segue pending).
export async function gateStartByCapacity(
  registry: SupabaseClient,
  args: { organizationId: string; siteId: string; chargerId: string; connectorId: number | null; commandId: string },
): Promise<GateResult> {
  const decision = await canStart(registry, { siteId: args.siteId, chargerId: args.chargerId, connectorId: args.connectorId });
  if (decision.ok) {
    await markStartedByCommand(registry, args.commandId);
    return { result: "proceed", enqueued: false, decision };
  }
  const enqueued = await enqueue(registry, { ...args, neededW: decision.neededW });
  return { result: "queued", enqueued, decision };
}

// Manutencao da fila: expira esperas antigas (rejeitando o comando, para o pagante
// receber a recusa/estorno do fluxo normal) e cancela entradas cujo comando ja
// saiu de pending por outro caminho (cancelado, falhou, carregador offline).
export async function sweepQueue(registry: SupabaseClient, now: Date = new Date()): Promise<{ expired: number; canceled: number }> {
  const cutoff = new Date(now.getTime() - QUEUE_EXPIRY_MS).toISOString();
  const { data: stale, error: staleError } = await registry.from("charge_queue")
    .select("id, command_id").eq("status", "waiting").lt("created_at", cutoff);
  if (staleError) throw staleError;
  let expired = 0;
  for (const entry of stale ?? []) {
    const { error } = await registry.from("charge_queue")
      .update({ status: "expired" }).eq("id", entry.id).eq("status", "waiting");
    if (error) throw error;
    if (entry.command_id) {
      const { error: commandError } = await registry.from("commands")
        .update({ status: "failed", result: { error: "queue_expired" }, completed_at: now.toISOString() })
        .eq("id", entry.command_id).eq("status", "pending");
      if (commandError) throw commandError;
    }
    expired += 1;
  }
  const { data: waiting, error: waitingError } = await registry.from("charge_queue")
    .select("id, command_id").eq("status", "waiting").not("command_id", "is", null);
  if (waitingError) throw waitingError;
  let canceled = 0;
  for (const entry of waiting ?? []) {
    const { data: command, error: commandError } = await registry.from("commands")
      .select("status").eq("id", entry.command_id).maybeSingle();
    if (commandError) throw commandError;
    if (command && command.status === "pending") continue;
    const { error } = await registry.from("charge_queue")
      .update({ status: "canceled" }).eq("id", entry.id).eq("status", "waiting");
    if (error) throw error;
    canceled += 1;
  }
  return { expired, canceled };
}
