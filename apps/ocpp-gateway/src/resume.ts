// Retomada de recarga depois de queda de energia ou de internet.
//
// OCPP 1.6 nao tem retomada de transacao: quando o carregador reinicia ele manda StopTransaction
// (reason PowerLoss/Reboot) ou simplesmente some. Em vez de encerrar e liquidar na hora, o gateway
// segura a sessao por uma janela e tenta continuar de onde parou. Este modulo guarda so as decisoes
// puras (sem banco, sem rede) para poder testar cada cenario no simulador.

// Motivos de parada que podem ser retomados: o carro nao foi desligado pelo motorista nem pelo sistema.
const RECOVERABLE_REASONS = new Set(["PowerLoss", "Reboot", "HardReset", "SoftReset"]);

// Motivos que encerram na hora: o cabo saiu, o motorista parou, o sistema parou ou a autorizacao caiu.
const FINAL_REASONS = new Set(["Local", "Remote", "EVDisconnected", "UnlockCommand", "DeAuthorized", "EmergencyStop"]);

export type StopHoldInput = {
  // reason do StopTransaction, como veio do carregador (pode faltar).
  reason?: string | null;
  // Ha quanto tempo a conexao atual do carregador foi aberta, em ms. Uma parada ambigua logo
  // depois de reconectar e o carregador despejando a fila de mensagens do reboot.
  connectionAgeMs: number;
  // Tolerancia para tratar uma parada ambigua como fila de reboot (2 min).
  ambiguousGraceMs?: number;
};

// Decide se a parada vira pausa (segura a sessao) ou encerramento normal (liquida).
export function shouldHoldStop(input: StopHoldInput): boolean {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (RECOVERABLE_REASONS.has(reason)) return true;
  if (FINAL_REASONS.has(reason)) return false;
  // Sem reason o OCPP manda assumir Local, mas na pratica varios firmwares omitem o motivo numa queda.
  // Nesse caso a conexao nova e o sinal: parada recebida nos primeiros minutos do reboot e queda.
  const grace = input.ambiguousGraceMs ?? 120_000;
  return input.connectionAgeMs >= 0 && input.connectionAgeMs <= grace;
}

// Motivo guardado na sessao pausada (texto fixo, sem dado pessoal).
export function holdReason(reason?: string | null): string {
  const value = typeof reason === "string" ? reason.trim() : "";
  if (value === "PowerLoss") return "power_loss";
  if (value === "Reboot") return "reboot";
  if (value === "HardReset" || value === "SoftReset") return "reset";
  return "connection_lost";
}

// Janela de retomada em minutos (padrao 60, limites 5 a 240).
export function resumeWindowMinutes(raw?: string | number | null): number {
  const value = Number(raw ?? 60);
  if (!Number.isFinite(value)) return 60;
  return Math.min(240, Math.max(5, Math.round(value)));
}

// Quanto tempo esperar depois da reconexao antes de tentar o comando de reinicio (30 s, 5 s a 120 s).
export function resumeProbeMs(raw?: string | number | null): number {
  const value = Number(raw ?? 30_000);
  if (!Number.isFinite(value)) return 30_000;
  return Math.min(120_000, Math.max(5_000, Math.round(value)));
}

// Fim da janela a partir de agora.
export function resumeWindowEnd(now: number, minutes: number): string {
  return new Date(now + minutes * 60_000).toISOString();
}

// Registro de inicio do trecho atual: o do segmento, se ja houve reboot, senao o do inicio da sessao.
export function effectiveSegmentStart(startMeterWh: number | null | undefined, segmentStartMeterWh: number | null | undefined): number | null {
  const segment = segmentStartMeterWh === null || segmentStartMeterWh === undefined ? null : Number(segmentStartMeterWh);
  if (segment !== null && Number.isFinite(segment)) return segment;
  const start = startMeterWh === null || startMeterWh === undefined ? null : Number(startMeterWh);
  return start !== null && Number.isFinite(start) ? start : null;
}

// Energia ja somada antes do trecho atual (Wh). Sempre >= 0.
export function meterOffsetWh(offset: number | null | undefined): number {
  const value = Number(offset ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// Valor de fim de sessao no mesmo padrao do StartTransaction (registro acumulado), somando os trechos.
// E o numero que a liquidacao ja sabe ler: energia = end_meter_wh - start_meter_wh.
export function sessionEndMeterWh(input: {
  startMeterWh: number | null | undefined;
  segmentStartMeterWh: number | null | undefined;
  meterOffsetWh: number | null | undefined;
  lastRegisterWh: number | null | undefined;
}): number | null {
  const start = input.startMeterWh === null || input.startMeterWh === undefined ? null : Number(input.startMeterWh);
  if (start === null || !Number.isFinite(start)) return null;
  const offset = meterOffsetWh(input.meterOffsetWh);
  const segmentStart = effectiveSegmentStart(start, input.segmentStartMeterWh) ?? start;
  const last = input.lastRegisterWh === null || input.lastRegisterWh === undefined ? null : Number(input.lastRegisterWh);
  if (last === null || !Number.isFinite(last)) return start + offset;
  return start + offset + Math.max(0, last - segmentStart);
}

// Energia total medida na sessao (Wh).
export function sessionEnergyWh(input: {
  startMeterWh: number | null | undefined;
  segmentStartMeterWh: number | null | undefined;
  meterOffsetWh: number | null | undefined;
  lastRegisterWh: number | null | undefined;
}): number | null {
  const end = sessionEndMeterWh(input);
  const start = input.startMeterWh === null || input.startMeterWh === undefined ? null : Number(input.startMeterWh);
  if (end === null || start === null) return null;
  return Math.max(0, end - start);
}

// Offset novo quando o carregador para no meio: soma o trecho que acabou.
export function offsetAfterSegment(input: {
  startMeterWh: number | null | undefined;
  segmentStartMeterWh: number | null | undefined;
  meterOffsetWh: number | null | undefined;
  meterStopWh: number | null | undefined;
}): number {
  const offset = meterOffsetWh(input.meterOffsetWh);
  const segmentStart = effectiveSegmentStart(input.startMeterWh, input.segmentStartMeterWh);
  const stop = input.meterStopWh === null || input.meterStopWh === undefined ? null : Number(input.meterStopWh);
  if (segmentStart === null || stop === null || !Number.isFinite(stop)) return offset;
  return offset + Math.max(0, stop - segmentStart);
}

// Status de conector que mostram cabo plugado (pode retomar).
const CABLE_STATUSES = new Set(["Preparing", "SuspendedEV", "SuspendedEVSE", "Charging", "Finishing"]);

// Status de conector que mostram cabo fora (nao pode retomar).
const FREE_STATUSES = new Set(["Available"]);

export type ResumeDecision = "resume" | "wait" | "close";

// O que fazer com a sessao segurada quando o carregador reconecta.
export function resumeDecision(input: {
  connectorStatus?: string | null;
  resumeAttempts: number;
  windowOpen: boolean;
  maxAttempts?: number;
}): ResumeDecision {
  if (!input.windowOpen) return "wait";
  const status = typeof input.connectorStatus === "string" ? input.connectorStatus : "";
  if (FREE_STATUSES.has(status)) return "close";
  if (CABLE_STATUSES.has(status) && input.resumeAttempts < (input.maxAttempts ?? 3)) return "resume";
  return "wait";
}

export function connectorHasCable(status?: string | null): boolean {
  return typeof status === "string" && CABLE_STATUSES.has(status);
}

export function connectorIsFree(status?: string | null): boolean {
  return typeof status === "string" && FREE_STATUSES.has(status);
}
