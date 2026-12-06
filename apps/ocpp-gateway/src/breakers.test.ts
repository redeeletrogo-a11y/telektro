import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBreakerRuntime, shouldForceOff, idlePollIntervalMs } from "./breakers.js";
import type { BreakerDriver, BreakerMeter } from "./tuya.js";

const meterOn: BreakerMeter = { volts: 220, amps: 0.5, watts: 110, kwhTotal: 1.5, online: true, relayOn: true, ts: "2026-12-06T00:00:00.000Z" };
const meterOff: BreakerMeter = { ...meterOn, watts: 0, relayOn: false };

describe("idlePollIntervalMs (cadencia fora de sessao)", () => {
  it("rele ligado usa a cadencia ativa (consumo quase em tempo real)", () => {
    expect(idlePollIntervalMs({ relay_on: true }, 60_000, 20_000)).toBe(20_000);
  });
  it("rele desligado ou desconhecido usa a cadencia lenta de repouso", () => {
    expect(idlePollIntervalMs({ relay_on: false }, 60_000, 20_000)).toBe(60_000);
    expect(idlePollIntervalMs({ relay_on: null }, 60_000, 20_000)).toBe(60_000);
  });
});

describe("shouldForceOff (modo controle x cobranca)", () => {
  it("modo controle (padrao): nunca forca desligamento, mesmo com rele ligado sem sessao", () => {
    expect(shouldForceOff({ billing_enabled: false }, meterOn, false)).toBe(false);
  });
  it("modo cobranca: rele ligado sem sessao = desliga", () => {
    expect(shouldForceOff({ billing_enabled: true }, meterOn, false)).toBe(true);
  });
  it("modo cobranca: com sessao ativa nao desliga", () => {
    expect(shouldForceOff({ billing_enabled: true }, meterOn, true)).toBe(false);
  });
  it("modo cobranca: rele ja desligado ou dispositivo offline = nada a fazer", () => {
    expect(shouldForceOff({ billing_enabled: true }, meterOff, false)).toBe(false);
    expect(shouldForceOff({ billing_enabled: true }, { ...meterOn, online: false }, false)).toBe(false);
  });
  it("rele desconhecido (null) nao e desligado em nenhum modo", () => {
    expect(shouldForceOff({ billing_enabled: true }, { ...meterOn, relayOn: null }, false)).toBe(false);
  });
  it("local com limite de potencia: rele sob demanda mesmo no modo controle", () => {
    // rele ligado sem sessao = desliga, como no modo cobranca
    expect(shouldForceOff({ billing_enabled: false }, meterOn, false, true)).toBe(true);
    // com sessao autorizada (passou pela fila) o rele fica ligado
    expect(shouldForceOff({ billing_enabled: false }, meterOn, true, true)).toBe(false);
    // rele ja desligado ou offline = nada a fazer
    expect(shouldForceOff({ billing_enabled: false }, meterOff, false, true)).toBe(false);
    expect(shouldForceOff({ billing_enabled: false }, { ...meterOn, online: false }, false, true)).toBe(false);
  });
  it("local sem limite e modo controle (padrao): rele sempre fica ligado", () => {
    expect(shouldForceOff({ billing_enabled: false }, meterOn, false, false)).toBe(false);
  });
});

type Call = { table: string; method: string; args: unknown[] };

// Registro Supabase minimo: encadeia qualquer metodo e resolve em `rows` no maybeSingle/await.
function mockRegistry(rows: unknown) {
  const calls: Call[] = [];
  function chain(table: string): Record<string, unknown> {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "order", "limit", "update", "insert", "upsert", "delete"]) {
      builder[method] = (...args: unknown[]) => { calls.push({ table, method, args }); return builder; };
    }
    builder.maybeSingle = async () => ({ data: rows, error: null });
    builder.then = (resolve: (value: unknown) => unknown) => resolve({ data: rows, error: null });
    return builder;
  }
  return { calls, registry: { from: (table: string) => chain(table) } as unknown as SupabaseClient };
}

function mockDriver() {
  const calls: string[] = [];
  const driver: BreakerDriver = {
    async on() { calls.push("on"); },
    async off() { calls.push("off"); },
    async readMeter() { calls.push("readMeter"); return meterOn; },
  };
  return { calls, driver };
}

const breakerRow = {
  id: "b1", organization_id: "o1", charger_id: "c1", driver: "tuya",
  external_id: "dev1", label: null, rated_amps: null, relay_on: false, billing_enabled: false,
};

describe("manualRelay", () => {
  it("liga o rele via driver, sincroniza leitura e grava evento manual_relay", async () => {
    const { calls, registry } = mockRegistry(breakerRow);
    const driver = mockDriver();
    const runtime = createBreakerRuntime({ registry, settlement: { request() {} }, driverFactory: () => driver.driver });
    const result = await runtime.manualRelay("b1", true);
    expect(result.ok).toBe(true);
    expect(driver.calls).toEqual(["on", "readMeter"]);
    const events = calls.filter((call) => call.table === "breaker_events" && call.method === "insert");
    expect(events.length).toBe(1);
    expect((events[0].args[0] as { kind: string }).kind).toBe("manual_relay");
    // Nenhuma escrita mexe no modo do disjuntor: o modo controle/cobranca so muda pelo painel.
    const updates = calls.filter((call) => call.table === "breakers" && call.method === "update");
    for (const update of updates) expect(update.args[0]).not.toHaveProperty("billing_enabled");
  });
  it("desliga o rele via driver", async () => {
    const { registry } = mockRegistry(breakerRow);
    const driver = mockDriver();
    const runtime = createBreakerRuntime({ registry, settlement: { request() {} }, driverFactory: () => driver.driver });
    const result = await runtime.manualRelay("b1", false);
    expect(result.ok).toBe(true);
    expect(driver.calls[0]).toBe("off");
  });
  it("retorna breaker_not_found para id inexistente", async () => {
    const { registry } = mockRegistry(null);
    const runtime = createBreakerRuntime({ registry, settlement: { request() {} }, driverFactory: () => mockDriver().driver });
    const result = await runtime.manualRelay("bX", true);
    expect(result).toEqual({ ok: false, error: "breaker_not_found" });
  });
});
