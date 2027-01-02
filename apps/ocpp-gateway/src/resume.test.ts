import { describe, expect, it } from "vitest";
import {
  connectorHasCable,
  connectorIsFree,
  effectiveSegmentStart,
  holdReason,
  offsetAfterSegment,
  resumeDecision,
  resumeProbeMs,
  resumeWindowEnd,
  resumeWindowMinutes,
  sessionEndMeterWh,
  sessionEnergyWh,
  shouldHoldStop,
} from "./resume.js";

// Cenario base: uma recarga paga comecou com o registro em 1.000.000 Wh e o medidor marcava
// 1.004.000 Wh quando a energia caiu (4 kWh entregues).
const base = { startMeterWh: 1_000_000, segmentStartMeterWh: 1_000_000, meterOffsetWh: 0 };

describe("retomada: parada no meio da recarga", () => {
  it("segura a sessao numa parada por queda de energia", () => {
    expect(shouldHoldStop({ reason: "PowerLoss", connectionAgeMs: 900_000 })).toBe(true);
    expect(shouldHoldStop({ reason: "Reboot", connectionAgeMs: 900_000 })).toBe(true);
    expect(shouldHoldStop({ reason: "HardReset", connectionAgeMs: 900_000 })).toBe(true);
    expect(shouldHoldStop({ reason: "SoftReset", connectionAgeMs: 900_000 })).toBe(true);
  });

  it("encerra na hora quando o motorista ou o sistema pararam", () => {
    for (const reason of ["Local", "Remote", "EVDisconnected", "UnlockCommand", "DeAuthorized", "EmergencyStop"]) {
      expect(shouldHoldStop({ reason, connectionAgeMs: 5_000 })).toBe(false);
    }
  });

  it("trata parada sem motivo como queda quando chega logo depois de reconectar", () => {
    expect(shouldHoldStop({ reason: undefined, connectionAgeMs: 20_000 })).toBe(true);
    expect(shouldHoldStop({ reason: "Other", connectionAgeMs: 90_000 })).toBe(true);
    // Numa conexao antiga, parada sem motivo e parada normal do motorista.
    expect(shouldHoldStop({ reason: undefined, connectionAgeMs: 3_600_000 })).toBe(false);
    expect(shouldHoldStop({ reason: "Other", connectionAgeMs: 600_000 })).toBe(false);
  });

  it("guarda um motivo fixo, sem texto livre do carregador", () => {
    expect(holdReason("PowerLoss")).toBe("power_loss");
    expect(holdReason("Reboot")).toBe("reboot");
    expect(holdReason("SoftReset")).toBe("reset");
    expect(holdReason(undefined)).toBe("connection_lost");
    expect(holdReason("qualquer coisa")).toBe("connection_lost");
  });
});

describe("retomada: medidor e energia", () => {
  it("soma o trecho que acabou antes da pausa", () => {
    const offset = offsetAfterSegment({ ...base, meterStopWh: 1_004_000 });
    expect(offset).toBe(4_000);
    // Durante a pausa o trecho atual esta fechado (sem leitura corrente): vale so o que ja foi somado.
    expect(sessionEnergyWh({ ...base, meterOffsetWh: offset, lastRegisterWh: null })).toBe(4_000);
  });

  it("continua somando quando o medidor acumula entre trechos", () => {
    const offset = offsetAfterSegment({ ...base, meterStopWh: 1_004_000 });
    // Voltou e o carregador abriu um trecho novo a partir de 1.004.000 Wh; depois chegou a 1.006.500.
    const resumed = { startMeterWh: 1_000_000, segmentStartMeterWh: 1_004_000, meterOffsetWh: offset };
    expect(sessionEnergyWh({ ...resumed, lastRegisterWh: 1_006_500 })).toBe(6_500);
    expect(sessionEndMeterWh({ ...resumed, lastRegisterWh: 1_006_500 })).toBe(1_006_500);
  });

  it("continua somando quando o medidor reinicia do zero no reboot", () => {
    const offset = offsetAfterSegment({ ...base, meterStopWh: 1_004_000 });
    const resumed = { startMeterWh: 1_000_000, segmentStartMeterWh: 0, meterOffsetWh: offset };
    expect(sessionEnergyWh({ ...resumed, lastRegisterWh: 2_500 })).toBe(6_500);
    // O fim de sessao sai no mesmo padrao do inicio, que e o que a liquidacao sabe ler.
    expect(sessionEndMeterWh({ ...resumed, lastRegisterWh: 2_500 })).toBe(1_006_500);
  });

  it("nunca devolve energia negativa quando a leitura volta atras", () => {
    const resumed = { startMeterWh: 1_000_000, segmentStartMeterWh: 5_000, meterOffsetWh: 4_000 };
    expect(sessionEnergyWh({ ...resumed, lastRegisterWh: 4_000 })).toBe(4_000);
    expect(sessionEndMeterWh({ ...resumed, lastRegisterWh: 4_000 })).toBe(1_004_000);
  });

  it("usa o inicio do segmento atual para validar leituras", () => {
    expect(effectiveSegmentStart(1_000_000, 0)).toBe(0);
    expect(effectiveSegmentStart(1_000_000, null)).toBe(1_000_000);
    expect(effectiveSegmentStart(null, null)).toBeNull();
  });

  it("sem leitura nenhuma devolve o que ja tinha somado", () => {
    expect(sessionEndMeterWh({ ...base, meterOffsetWh: 4_000, lastRegisterWh: null })).toBe(1_004_000);
    expect(sessionEndMeterWh({ startMeterWh: null, segmentStartMeterWh: null, meterOffsetWh: 0, lastRegisterWh: 5 })).toBeNull();
  });
});

describe("retomada: o que fazer quando o carregador volta", () => {
  it("manda iniciar de novo quando o cabo continua plugado", () => {
    expect(resumeDecision({ connectorStatus: "Preparing", resumeAttempts: 0, windowOpen: true })).toBe("resume");
    expect(resumeDecision({ connectorStatus: "SuspendedEV", resumeAttempts: 2, windowOpen: true })).toBe("resume");
    expect(resumeDecision({ connectorStatus: "Charging", resumeAttempts: 0, windowOpen: true })).toBe("resume");
  });

  it("encerra e devolve a sobra quando o conector ficou livre", () => {
    expect(resumeDecision({ connectorStatus: "Available", resumeAttempts: 0, windowOpen: true })).toBe("close");
    expect(connectorIsFree("Available")).toBe(true);
    expect(connectorHasCable("Available")).toBe(false);
  });

  it("para de tentar depois do limite e espera a janela", () => {
    expect(resumeDecision({ connectorStatus: "Preparing", resumeAttempts: 3, windowOpen: true })).toBe("wait");
    expect(resumeDecision({ connectorStatus: null, resumeAttempts: 0, windowOpen: true })).toBe("wait");
    expect(resumeDecision({ connectorStatus: "Preparing", resumeAttempts: 0, windowOpen: false })).toBe("wait");
  });
});

describe("retomada: janela", () => {
  it("usa 60 minutos por padrao e respeita os limites", () => {
    expect(resumeWindowMinutes(undefined)).toBe(60);
    expect(resumeWindowMinutes("30")).toBe(30);
    expect(resumeWindowMinutes("1")).toBe(5);
    expect(resumeWindowMinutes("999")).toBe(240);
    expect(resumeWindowMinutes("abc")).toBe(60);
  });

  it("calcula o fim da janela", () => {
    expect(resumeWindowEnd(Date.parse("2027-01-02T12:00:00Z"), 60)).toBe("2027-01-02T13:00:00.000Z");
  });

  it("espera 30 s por padrao antes de tentar o comando", () => {
    expect(resumeProbeMs(undefined)).toBe(30_000);
    expect(resumeProbeMs("1000")).toBe(5_000);
    expect(resumeProbeMs("999999")).toBe(120_000);
  });
});
