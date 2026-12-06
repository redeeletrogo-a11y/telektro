import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_SESSION_W, canStart, enqueue, gateStartByCapacity, neededW, siteLoadW, sweepQueue } from "./capacity.js";

type Query = { method: string; args: unknown[] };
type Result = { data?: unknown; error?: { code?: string; message: string } | null };
type Call = { table: string; method: string; args: unknown[] };

// Registro Supabase encadeavel como o dos testes de breakers, mas o resultado
// depende da tabela E da consulta (select/filtros), pra simular cenarios reais.
function mockRegistry(handler: (table: string, query: Query[]) => Result) {
  const calls: Call[] = [];
  function chain(table: string): Record<string, unknown> {
    const query: Query[] = [];
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "is", "not", "lt", "lte", "order", "limit", "update", "insert"]) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        query.push({ method, args });
        return builder;
      };
    }
    const result = () => {
      const r = handler(table, query);
      return { data: r.data ?? null, error: r.error ?? null };
    };
    builder.maybeSingle = async () => result();
    builder.then = (resolve: (value: unknown) => unknown) => resolve(result());
    return builder;
  }
  return { calls, registry: { from: (table: string) => chain(table) } as unknown as SupabaseClient };
}

const selectArg = (query: Query[]) => String((query.find((q) => q.method === "select")?.args ?? [""])[0]);

describe("neededW (potencia reservada da carga nova)", () => {
  it("usa a nominal do conector quando cadastrada", async () => {
    const { registry } = mockRegistry((table) => ({ data: table === "connectors" ? { max_power_kw: 11 } : null }));
    expect(await neededW(registry, "c1", 1)).toBe(11000);
  });
  it("cai pra nominal do carregador sem conector cadastrado", async () => {
    const { registry } = mockRegistry((table) => ({ data: table === "chargers" ? { max_power_kw: 7.4 } : null }));
    expect(await neededW(registry, "c1", 1)).toBe(7400);
  });
  it(`sem nominal nenhuma reserva o padrao (${DEFAULT_SESSION_W} W)`, async () => {
    const { registry } = mockRegistry(() => ({ data: null }));
    expect(await neededW(registry, "c1", 1)).toBe(DEFAULT_SESSION_W);
    expect(await neededW(registry, "c1", null)).toBe(DEFAULT_SESSION_W);
  });
});

describe("siteLoadW (carga atual do local)", () => {
  it("soma sessao com medicao ao vivo do disjuntor", async () => {
    const { registry } = mockRegistry((table, query) => {
      if (table === "sessions") return { data: [{ id: "s1", charger_id: "c1", connector_id: 1 }] };
      if (table === "breakers" && selectArg(query) === "last_watts") return { data: { last_watts: 4000 } };
      if (table === "breakers") return { data: [] }; // varredura de rele ligado sem sessao
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }] };
      return { data: null };
    });
    expect(await siteLoadW(registry, "site1")).toBe(4000);
  });
  it("sessao sem medicao reserva a nominal do carregador", async () => {
    const { registry } = mockRegistry((table, query) => {
      if (table === "sessions") return { data: [{ id: "s1", charger_id: "c1", connector_id: 1 }] };
      if (table === "breakers" && selectArg(query) === "last_watts") return { data: { last_watts: null } };
      if (table === "breakers") return { data: [] };
      if (table === "meter_values") return { data: null };
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }] };
      if (table === "chargers") return { data: { max_power_kw: 7.4 } };
      return { data: null };
    });
    expect(await siteLoadW(registry, "site1")).toBe(7400);
  });
  it("rele ligado sem sessao (modo controle) entra como consumo do local", async () => {
    const { registry } = mockRegistry((table, query) => {
      if (table === "sessions") return { data: [] };
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c9" }] };
      if (table === "breakers") return { data: [{ charger_id: "c9", last_watts: 2500 }] };
      return { data: null };
    });
    expect(await siteLoadW(registry, "site1")).toBe(2500);
  });
  it("rele ligado de OUTRO local nao entra na conta", async () => {
    const { registry } = mockRegistry((table, query) => {
      if (table === "sessions") return { data: [] };
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }] };
      if (table === "breakers") return { data: [{ charger_id: "c9", last_watts: 2500 }] };
      return { data: null };
    });
    expect(await siteLoadW(registry, "site1")).toBe(0);
  });
  it("rele ligado do carregador que JA tem sessao nao conta em dobro", async () => {
    const { registry } = mockRegistry((table, query) => {
      if (table === "sessions") return { data: [{ id: "s1", charger_id: "c1", connector_id: 1 }] };
      if (table === "breakers" && selectArg(query) === "last_watts") return { data: { last_watts: 4000 } };
      if (table === "breakers") return { data: [{ charger_id: "c1", last_watts: 4000 }] };
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }] };
      return { data: null };
    });
    expect(await siteLoadW(registry, "site1")).toBe(4000);
  });
});

describe("canStart (teste de capacidade)", () => {
  it("local sem limite definido sempre inicia (comportamento atual)", async () => {
    const { registry } = mockRegistry(() => ({ data: { max_power_kw: null } }));
    const decision = await canStart(registry, { siteId: "site1", chargerId: "c1", connectorId: 1 });
    expect(decision.ok).toBe(true);
    expect(decision.unlimited).toBe(true);
  });
  const comLimite = (chargerKw: number) => mockRegistry((table, query) => {
    if (table === "sites") return { data: { max_power_kw: 10 } };
    if (table === "sessions") return { data: [{ id: "s1", charger_id: "c1", connector_id: 1 }] };
    if (table === "breakers" && selectArg(query) === "last_watts") return { data: { last_watts: 4000 } };
    if (table === "breakers") return { data: [] };
    if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }, { id: "c2" }] };
    if (table === "chargers") return { data: { max_power_kw: chargerKw } };
    return { data: null };
  });
  it("nao coube (4 kW em uso + 7 kW novo > 10 kW) bloqueia", async () => {
    const { registry } = comLimite(7);
    const decision = await canStart(registry, { siteId: "site1", chargerId: "c2", connectorId: 1 });
    expect(decision.ok).toBe(false);
    expect(decision.loadW).toBe(4000);
    expect(decision.neededW).toBe(7000);
    expect(decision.limitW).toBe(10000);
  });
  it("coube (4 kW em uso + 5 kW novo <= 10 kW) libera", async () => {
    const { registry } = comLimite(5);
    const decision = await canStart(registry, { siteId: "site1", chargerId: "c2", connectorId: 1 });
    expect(decision.ok).toBe(true);
  });
});

describe("enqueue (fila)", () => {
  const args = { organizationId: "o1", siteId: "site1", chargerId: "c1", connectorId: 1, commandId: "cmd1", neededW: 7000 };
  it("insere a entrada waiting", async () => {
    const { calls, registry } = mockRegistry(() => ({}));
    expect(await enqueue(registry, args)).toBe(true);
    const insert = calls.find((c) => c.table === "charge_queue" && c.method === "insert");
    expect((insert?.args[0] as { command_id: string }).command_id).toBe("cmd1");
  });
  it("conflito de unico (ja estava na fila) nao e erro", async () => {
    const { registry } = mockRegistry(() => ({ error: { code: "23505", message: "duplicate" } }));
    expect(await enqueue(registry, args)).toBe(false);
  });
  it("outro erro de banco propaga", async () => {
    const { registry } = mockRegistry(() => ({ error: { code: "XX000", message: "boom" } }));
    await expect(enqueue(registry, args)).rejects.toMatchObject({ code: "XX000" });
  });
});

describe("gateStartByCapacity (portao unico dos inicios)", () => {
  it("sem limite: proceed e marca a entrada (se havia) como started", async () => {
    const { calls, registry } = mockRegistry(() => ({ data: { max_power_kw: null } }));
    const gate = await gateStartByCapacity(registry, { organizationId: "o1", siteId: "site1", chargerId: "c1", connectorId: 1, commandId: "cmd1" });
    expect(gate.result).toBe("proceed");
    const started = calls.find((c) => c.table === "charge_queue" && c.method === "update");
    expect((started?.args[0] as { status: string }).status).toBe("started");
    expect(calls.some((c) => c.table === "charge_queue" && c.method === "insert")).toBe(false);
  });
  it("sem capacidade: queued e comando fica pendente (nao toca nele)", async () => {
    const { calls, registry } = mockRegistry((table, query) => {
      if (table === "sites") return { data: { max_power_kw: 5 } };
      if (table === "sessions") return { data: [{ id: "s1", charger_id: "c9", connector_id: 1 }] };
      if (table === "breakers" && selectArg(query) === "last_watts") return { data: { last_watts: 4000 } };
      if (table === "breakers") return { data: [] };
      if (table === "chargers" && selectArg(query) === "id") return { data: [{ id: "c1" }, { id: "c9" }] };
      if (table === "chargers") return { data: { max_power_kw: 7 } };
      return { data: null };
    });
    const gate = await gateStartByCapacity(registry, { organizationId: "o1", siteId: "site1", chargerId: "c1", connectorId: 1, commandId: "cmd1" });
    expect(gate.result).toBe("queued");
    expect(gate.enqueued).toBe(true);
    expect(calls.some((c) => c.table === "commands" && c.method === "update")).toBe(false);
  });
});

describe("sweepQueue (manutencao da fila)", () => {
  it("espera antiga expira e rejeita o comando (queue_expired)", async () => {
    const { calls, registry } = mockRegistry((table, query) => {
      if (table === "charge_queue" && query.some((q) => q.method === "lt")) return { data: [{ id: "q1", command_id: "cmd1" }] };
      return { data: [] };
    });
    const result = await sweepQueue(registry, new Date("2026-12-06T12:00:00Z"));
    expect(result.expired).toBe(1);
    const queueUpdate = calls.find((c) => c.table === "charge_queue" && c.method === "update");
    expect((queueUpdate?.args[0] as { status: string }).status).toBe("expired");
    const commandUpdate = calls.find((c) => c.table === "commands" && c.method === "update");
    expect((commandUpdate?.args[0] as { status: string }).status).toBe("failed");
  });
  it("entrada cujo comando saiu de pending e cancelada", async () => {
    const { calls, registry } = mockRegistry((table, query) => {
      if (table === "charge_queue" && query.some((q) => q.method === "not")) return { data: [{ id: "q2", command_id: "cmd2" }] };
      if (table === "charge_queue") return { data: [] };
      if (table === "commands") return { data: { status: "rejected" } };
      return { data: null };
    });
    const result = await sweepQueue(registry);
    expect(result.canceled).toBe(1);
    const queueUpdate = calls.find((c) => c.table === "charge_queue" && c.method === "update");
    expect((queueUpdate?.args[0] as { status: string }).status).toBe("canceled");
  });
  it("entrada com comando ainda pending segue esperando", async () => {
    const { calls, registry } = mockRegistry((table, query) => {
      if (table === "charge_queue" && query.some((q) => q.method === "not")) return { data: [{ id: "q3", command_id: "cmd3" }] };
      if (table === "charge_queue") return { data: [] };
      if (table === "commands") return { data: { status: "pending" } };
      return { data: null };
    });
    const result = await sweepQueue(registry);
    expect(result.canceled).toBe(0);
    expect(calls.some((c) => c.table === "charge_queue" && c.method === "update")).toBe(false);
  });
});
