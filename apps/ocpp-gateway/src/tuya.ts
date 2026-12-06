// Driver Tuya Cloud para disjuntores Wi-Fi sem OCPP (ex.: YQ-82 / Tongou TO-Q-SY1, categoria dlq).
// Assinatura conforme a API oficial Tuya (DC Western America, https://openapi.tuyaus.com):
//   token:     sign = HMAC_SHA256(client_id + t + METODO + "\n" + sha256(corpo) + "\n\n" + path_com_query, secret) em maiusculas
//   chamadas:  sign = HMAC_SHA256(client_id + access_token + t + METODO + "\n" + sha256(corpo) + "\n\n" + path_com_query, secret) em maiusculas
// O Client Secret NUNCA vai para o banco nem para o codigo: entra por env (TUYA_CLIENT_SECRET) no gateway.
import { createHash, createHmac } from "node:crypto";

export type BreakerMeter = {
  volts: number | null;
  amps: number | null;
  watts: number | null;
  kwhTotal: number | null;
  online: boolean;
  relayOn: boolean | null;
  ts: string;
};

export interface BreakerDriver {
  on(externalId: string): Promise<void>;
  off(externalId: string): Promise<void>;
  readMeter(externalId: string): Promise<BreakerMeter>;
}

type TuyaOptions = {
  baseUrl?: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

type TuyaStatusItem = { code?: string; value?: unknown };

function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function hmacUpper(content: string, secret: string): string {
  return createHmac("sha256", secret).update(content, "utf8").digest("hex").toUpperCase();
}

// Conversoes dos DPs da bancada "WIFI Smart Meter Pro" (categoria dlq), validadas em 05/12:
// cur_voltage 0,1 V -> /10; cur_current 1 mA -> /1000; cur_power 0,1 W -> /10.
// add_ele: hipotese 0,001 kWh -> /1000 (CONFIRMACAO PENDENTE: se a escala real for outra,
// o kWh cobrado muda proporcionalmente; o delta sessao usa a mesma escala nos dois lados).
export function tuyaStatusToMeter(items: TuyaStatusItem[], now: () => number = Date.now): BreakerMeter {
  const map = new Map<string, unknown>();
  for (const item of items) if (typeof item?.code === "string") map.set(item.code, item.value);
  const num = (code: string): number | null => {
    const value = map.get(code);
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const voltsRaw = num("cur_voltage");
  const ampsRaw = num("cur_current");
  const wattsRaw = num("cur_power");
  const kwhRaw = num("add_ele");
  const onlineRaw = map.get("online_state");
  const switchRaw = map.get("switch");
  return {
    volts: voltsRaw === null ? null : voltsRaw / 10,
    amps: ampsRaw === null ? null : ampsRaw / 1000,
    watts: wattsRaw === null ? null : wattsRaw / 10,
    kwhTotal: kwhRaw === null ? null : kwhRaw / 1000,
    online: onlineRaw === undefined || onlineRaw === null ? true : String(onlineRaw) === "online" || onlineRaw === true,
    relayOn: typeof switchRaw === "boolean" ? switchRaw : switchRaw === undefined ? null : String(switchRaw) === "true",
    ts: new Date(now()).toISOString(),
  };
}

export class TuyaError extends Error {
  constructor(message: string, readonly tuyaCode?: number) {
    super(message);
    this.name = "TuyaError";
  }
}

export function createTuyaCloudDriver(options: TuyaOptions): BreakerDriver {
  const baseUrl = (options.baseUrl ?? "https://openapi.tuyaus.com").replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 10_000;
  let cachedToken: { accessToken: string; expiresAtMs: number } | null = null;

  async function tuyaFetch(path: string, method: "GET" | "POST", body?: unknown, withToken = true): Promise<unknown> {
    const t = String(now());
    const bodyText = body === undefined ? "" : JSON.stringify(body);
    const headers: Record<string, string> = {
      client_id: options.clientId,
      t,
      sign_method: "HMAC-SHA256",
    };
    if (withToken) {
      const token = await accessToken();
      headers.access_token = token;
      const stringToSign = options.clientId + token + t + method + "\n" + sha256Hex(bodyText) + "\n\n" + path;
      headers.sign = hmacUpper(stringToSign, options.clientSecret);
    } else {
      const stringToSign = method + "\n" + sha256Hex(bodyText) + "\n\n" + path;
      headers.sign = hmacUpper(options.clientId + t + stringToSign, options.clientSecret);
    }
    if (bodyText) headers["content-type"] = "application/json";
    const response = await doFetch(`${baseUrl}${path}`, { method, headers, body: bodyText || undefined, signal: AbortSignal.timeout(timeoutMs) });
    type TuyaPayload = { success?: boolean; code?: number; msg?: string; result?: unknown };
    let payload: TuyaPayload | null = null;
    try { payload = await response.json() as TuyaPayload; } catch { payload = null; }
    if (!response.ok || payload?.success === false) {
      throw new TuyaError(`tuya_http_${response.status}${payload?.msg ? `:${String(payload.msg).slice(0, 80)}` : ""}`, payload?.code);
    }
    return payload?.result;
  }

  async function accessToken(): Promise<string> {
    // Token dura ~2 h; renova com 10 min de margem.
    if (cachedToken && cachedToken.expiresAtMs - 600_000 > now()) return cachedToken.accessToken;
    const result = await tuyaFetch("/v1.0/token?grant_type=1", "GET", undefined, false) as { access_token?: string; expire_time?: number } | undefined;
    if (!result?.access_token) throw new TuyaError("tuya_token_missing");
    cachedToken = { accessToken: result.access_token, expiresAtMs: now() + Number(result.expire_time ?? 3600) * 1000 };
    return cachedToken.accessToken;
  }

  async function command(externalId: string, code: string, value: unknown): Promise<void> {
    await tuyaFetch(`/v1.0/iot-03/devices/${encodeURIComponent(externalId)}/commands`, "POST", { commands: [{ code, value }] });
  }

  return {
    on: (externalId) => command(externalId, "switch", true),
    off: (externalId) => command(externalId, "switch", false),
    async readMeter(externalId) {
      const result = await tuyaFetch(`/v1.0/iot-03/devices/${encodeURIComponent(externalId)}/status`, "GET");
      return tuyaStatusToMeter(Array.isArray(result) ? result as TuyaStatusItem[] : [], now);
    },
  };
}

// Encaixe para drivers futuros (MQTT/OpenBeken): registrar aqui sem mudar o loop.
export function createBreakerDriver(kind: string, env: NodeJS.ProcessEnv = process.env): BreakerDriver | null {
  if (kind === "tuya") {
    const clientId = env.TUYA_CLIENT_ID;
    const clientSecret = env.TUYA_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;
    return createTuyaCloudDriver({ clientId, clientSecret, baseUrl: env.TUYA_BASE_URL });
  }
  return null; // mqtt: futuro
}
