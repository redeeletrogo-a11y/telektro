import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBreakerDriver, createTuyaCloudDriver, TuyaError, tuyaStatusToMeter } from "./tuya.js";

const CLIENT_ID = "k5tfh4fvmwp3aauqg3rj";
const SECRET = "test-secret";

function hmac(content: string): string {
  return createHmac("sha256", SECRET).update(content, "utf8").digest("hex").toUpperCase();
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

describe("tuyaStatusToMeter", () => {
  it("converte os DPs da categoria dlq com as escalas da bancada", () => {
    const meter = tuyaStatusToMeter([
      { code: "switch", value: true },
      { code: "cur_voltage", value: 2205 },
      { code: "cur_current", value: 4500 },
      { code: "cur_power", value: 9870 },
      { code: "add_ele", value: 12345 },
      { code: "online_state", value: "online" },
    ], () => 1_764_000_000_000);
    expect(meter.volts).toBeCloseTo(220.5);
    expect(meter.amps).toBeCloseTo(4.5);
    expect(meter.watts).toBeCloseTo(987);
    expect(meter.kwhTotal).toBeCloseTo(12.345);
    expect(meter.online).toBe(true);
    expect(meter.relayOn).toBe(true);
  });

  it("tolera DPs ausentes e dispositivo offline", () => {
    const meter = tuyaStatusToMeter([{ code: "online_state", value: "offline" }]);
    expect(meter.volts).toBeNull();
    expect(meter.amps).toBeNull();
    expect(meter.watts).toBeNull();
    expect(meter.kwhTotal).toBeNull();
    expect(meter.relayOn).toBeNull();
    expect(meter.online).toBe(false);
  });

  it("sem online_state assume online", () => {
    expect(tuyaStatusToMeter([{ code: "switch", value: false }]).online).toBe(true);
  });
});

describe("createTuyaCloudDriver", () => {
  it("pede token com a receita de assinatura do token e reaproveita o cache", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({ url: String(url), headers });
      if (String(url).includes("/v1.0/token")) {
        return jsonResponse({ success: true, result: { access_token: "tok-1", expire_time: 7200 } });
      }
      return jsonResponse({ success: true, result: [] });
    }) as typeof fetch;
    const driver = createTuyaCloudDriver({ clientId: CLIENT_ID, clientSecret: SECRET, fetchImpl, now: () => 1_700_000_000_000 });
    await driver.readMeter("dev-1");
    await driver.readMeter("dev-1");
    const tokenCalls = calls.filter((call) => call.url.includes("/v1.0/token"));
    expect(tokenCalls).toHaveLength(1); // segunda leitura usou o cache
    const emptyHash = createHash("sha256").update("").digest("hex");
    expect(tokenCalls[0].headers.sign).toBe(hmac(`${CLIENT_ID}1700000000000GET\n${emptyHash}\n\n/v1.0/token?grant_type=1`));
    expect(tokenCalls[0].headers.client_id).toBe(CLIENT_ID);
    expect(tokenCalls[0].headers.access_token).toBeUndefined();
  });

  it("renova o token quando faltam menos de 10 min para expirar", async () => {
    let tokenCalls = 0;
    let current = 1_700_000_000_000;
    const fetchImpl = (async (url: string | URL) => {
      if (String(url).includes("/v1.0/token")) {
        tokenCalls += 1;
        return jsonResponse({ success: true, result: { access_token: `tok-${tokenCalls}`, expire_time: 500 } });
      }
      return jsonResponse({ success: true, result: [] });
    }) as typeof fetch;
    const driver = createTuyaCloudDriver({ clientId: CLIENT_ID, clientSecret: SECRET, fetchImpl, now: () => current });
    await driver.readMeter("dev-1");
    current += 500_000; // restam 0 s (margem de 600 s estourada)
    await driver.readMeter("dev-1");
    expect(tokenCalls).toBe(2);
  });

  it("assina chamadas com access_token + metodo + sha256(corpo) + path", async () => {
    const calls: { url: string; headers: Record<string, string>; body?: string }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (String(url).includes("/v1.0/token")) {
        return jsonResponse({ success: true, result: { access_token: "tok-1", expire_time: 7200 } });
      }
      return jsonResponse({ success: true, result: {} });
    }) as typeof fetch;
    const driver = createTuyaCloudDriver({ clientId: CLIENT_ID, clientSecret: SECRET, fetchImpl, now: () => 1_700_000_000_000 });
    await driver.on("dev-1");
    const commandCall = calls.find((call) => call.url.includes("/commands"));
    expect(commandCall).toBeDefined();
    const path = "/v1.0/iot-03/devices/dev-1/commands";
    const bodyText = JSON.stringify({ commands: [{ code: "switch", value: true }] });
    const bodyHash = createHash("sha256").update(bodyText, "utf8").digest("hex");
    const expected = hmac(`${CLIENT_ID}tok-11700000000000POST\n${bodyHash}\n\n${path}`);
    expect(commandCall!.headers.sign).toBe(expected);
    expect(commandCall!.headers.access_token).toBe("tok-1");
    expect(commandCall!.body).toBe(bodyText);
  });

  it("inclui a query string no path assinado", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      if (String(url).includes("/v1.0/token")) {
        return jsonResponse({ success: true, result: { access_token: "tok-1", expire_time: 7200 } });
      }
      return jsonResponse({ success: true, result: [] });
    }) as typeof fetch;
    const driver = createTuyaCloudDriver({ clientId: CLIENT_ID, clientSecret: SECRET, fetchImpl, now: () => 1_700_000_000_000 });
    await driver.readMeter("dev 1");
    const statusCall = calls.find((call) => call.url.includes("/status"));
    const path = `/v1.0/iot-03/devices/${encodeURIComponent("dev 1")}/status`;
    const bodyHash = createHash("sha256").update("", "utf8").digest("hex");
    expect(statusCall!.url).toBe(`https://openapi.tuyaus.com${path}`);
    expect(statusCall!.headers.sign).toBe(hmac(`${CLIENT_ID}tok-11700000000000GET\n${bodyHash}\n\n${path}`));
  });

  it("lanca TuyaError quando a API devolve success:false", async () => {
    const fetchImpl = (async (url: string | URL) => {
      if (String(url).includes("/v1.0/token")) {
        return jsonResponse({ success: true, result: { access_token: "tok-1", expire_time: 7200 } });
      }
      return jsonResponse({ success: false, code: 1100, msg: "device offline" });
    }) as typeof fetch;
    const driver = createTuyaCloudDriver({ clientId: CLIENT_ID, clientSecret: SECRET, fetchImpl });
    await expect(driver.readMeter("dev-1")).rejects.toBeInstanceOf(TuyaError);
    await expect(driver.readMeter("dev-1")).rejects.toMatchObject({ tuyaCode: 1100 });
  });
});

describe("createBreakerDriver", () => {
  it("retorna null para tuya sem credenciais e para kinds desconhecidos", () => {
    expect(createBreakerDriver("tuya", {} as NodeJS.ProcessEnv)).toBeNull();
    expect(createBreakerDriver("mqtt", {} as NodeJS.ProcessEnv)).toBeNull();
  });

  it("cria o driver tuya com credenciais nas envs", () => {
    const driver = createBreakerDriver("tuya", { TUYA_CLIENT_ID: "id", TUYA_CLIENT_SECRET: "secret" } as NodeJS.ProcessEnv);
    expect(driver).not.toBeNull();
    expect(typeof driver!.on).toBe("function");
    expect(typeof driver!.off).toBe("function");
    expect(typeof driver!.readMeter).toBe("function");
  });
});
