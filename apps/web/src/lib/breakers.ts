// Chamadas internas do painel ao gateway para os disjuntores Wi-Fi (testes e rele manual).
// O gateway valida o mesmo CRON_SECRET da varredura de pagamentos; o segredo nunca sai do servidor.
export type BreakerGatewayMeter = {
  volts: number | null;
  amps: number | null;
  watts: number | null;
  kwhTotal: number | null;
  online: boolean;
  relayOn: boolean | null;
  ts: string;
};

export type BreakerGatewayResult = { ok: boolean; error?: string; meter?: BreakerGatewayMeter };

export function breakerGatewayConfigured(): boolean {
  return Boolean(process.env.GATEWAY_INTERNAL_URL && process.env.CRON_SECRET);
}

export async function callBreakerGateway(path: string, body: Record<string, unknown>): Promise<BreakerGatewayResult> {
  const baseUrl = process.env.GATEWAY_INTERNAL_URL?.replace(/\/+$/, "");
  const secret = process.env.CRON_SECRET;
  if (!baseUrl || !secret) return { ok: false, error: "gateway_not_configured" };
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
      cache: "no-store",
    });
    const payload = await response.json().catch(() => null) as { ok?: boolean; error?: string; meter?: BreakerGatewayMeter } | null;
    if (!payload || payload.ok !== true) return { ok: false, error: payload?.error ?? `gateway_http_${response.status}` };
    return { ok: true, meter: payload.meter };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "gateway_timeout" : "gateway_unreachable" };
  }
}
