"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { serviceClient } from "@/lib/pix";
import { callBreakerGateway, breakerGatewayConfigured, type BreakerGatewayMeter } from "@/lib/breakers";
import type { FormState } from "@/app/workspace-actions";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BreakerState = FormState & { meter?: BreakerGatewayMeter };

// Quem gerencia disjuntores: dono, admin ou tecnico (mesma regra do RLS da tabela breakers).
async function requireManager(organizationId: string) {
  if (!uuidPattern.test(organizationId)) return { error: "Conta inválida." } as const;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Sessão expirada. Entre novamente." } as const;
  const { data: membership } = await supabase.from("memberships").select("role")
    .eq("organization_id", organizationId).eq("user_id", user.id).maybeSingle();
  if (!membership || !["owner", "admin", "technician"].includes(membership.role)) {
    return { error: "Seu perfil não pode gerenciar disjuntores aqui." } as const;
  }
  return { supabase } as const;
}

function meterSummary(meter?: BreakerGatewayMeter): string {
  if (!meter) return "";
  const parts = [
    meter.volts !== null ? `${meter.volts.toFixed(1)} V` : null,
    meter.amps !== null ? `${meter.amps.toFixed(2)} A` : null,
    meter.watts !== null ? `${meter.watts.toFixed(0)} W` : null,
    meter.kwhTotal !== null ? `${meter.kwhTotal.toFixed(3)} kWh` : null,
  ].filter(Boolean);
  return parts.length ? ` Leitura: ${parts.join(" · ")}.` : "";
}

// Cadastra o disjuntor de um carregador/carga sem OCPP. Antes de salvar, testa a conexao com o
// dispositivo via gateway (assim um ID errado nao vira um disjuntor morto no painel).
export async function registerBreaker(organizationId: string, _previous: BreakerState, formData: FormData): Promise<BreakerState> {
  void _previous;
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  const chargerId = String(formData.get("charger_id") ?? "").trim();
  const driver = String(formData.get("driver") ?? "tuya").trim();
  const externalId = String(formData.get("external_id") ?? "").trim();
  const label = String(formData.get("label") ?? "").trim() || null;
  const billingEnabled = String(formData.get("billing_enabled") ?? "control").trim() === "billing";
  const ratedAmpsRaw = String(formData.get("rated_amps") ?? "").trim().replace(",", ".");
  const ratedAmps = ratedAmpsRaw ? Number(ratedAmpsRaw) : null;
  if (!uuidPattern.test(chargerId)) return { error: "Escolha o carregador." };
  if (!["tuya", "mqtt"].includes(driver)) return { error: "Escolha o tipo do disjuntor." };
  if (externalId.length < 4 || externalId.length > 128) return { error: "Informe o ID do dispositivo (ex.: o Device ID do app Tuya)." };
  if (ratedAmps !== null && (!Number.isFinite(ratedAmps) || ratedAmps <= 0 || ratedAmps > 1000)) return { error: "Corrente nominal inválida." };

  const { data: charger } = await auth.supabase.from("chargers").select("id")
    .eq("id", chargerId).eq("organization_id", organizationId).is("removed_at", null).maybeSingle();
  if (!charger) return { error: "Carregador não encontrado nesta conta." };

  if (!breakerGatewayConfigured()) return { error: "O gateway ainda não está configurado para testar disjuntores (GATEWAY_INTERNAL_URL). Cadastre depois do deploy." };
  const test = await callBreakerGateway("/breakers/test-connection", { driver, external_id: externalId });
  if (!test.ok) {
    const hint = test.error === "driver_unavailable"
      ? "O gateway não reconheceu esse tipo. Confira se as variáveis TUYA_* estão configuradas no gateway."
      : `Não consegui falar com o dispositivo (${test.error}). Confira o ID e tente de novo.`;
    return { error: hint };
  }

  const { data: inserted, error } = await auth.supabase.from("breakers").insert({
    organization_id: organizationId,
    charger_id: chargerId,
    driver,
    external_id: externalId,
    label,
    rated_amps: ratedAmps,
    billing_enabled: billingEnabled,
    status: test.meter?.online ? "online" : "offline",
    relay_on: test.meter?.relayOn ?? null,
    last_seen_at: new Date().toISOString(),
    last_volts: test.meter?.volts ?? null,
    last_amps: test.meter?.amps ?? null,
    last_watts: test.meter?.watts ?? null,
    last_kwh_total: test.meter?.kwhTotal ?? null,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { error: "Esse carregador (ou esse dispositivo) já tem disjuntor cadastrado." };
    return { error: "Não foi possível salvar. Confira se a migration de disjuntores já foi aplicada." };
  }
  await serviceClient().from("breaker_events").insert({
    breaker_id: inserted.id, kind: "registered", payload: { driver, billing_enabled: billingEnabled, meter: test.meter ?? null },
  });
  revalidatePath("/");
  const modeHint = billingEnabled ? " Modo cobrança: o relé só fica ligado durante sessões pagas." : " Modo controle: o relé fica ligado e o Telektro mede o consumo.";
  return { success: `Disjuntor cadastrado e respondendo.${meterSummary(test.meter)}${modeHint}`, meter: test.meter };
}

export async function testBreakerConnection(organizationId: string, breakerId: string): Promise<BreakerState> {
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  if (!uuidPattern.test(breakerId)) return { error: "Disjuntor inválido." };
  const { data: breaker } = await auth.supabase.from("breakers").select("id, driver, external_id")
    .eq("id", breakerId).eq("organization_id", organizationId).maybeSingle();
  if (!breaker) return { error: "Disjuntor não encontrado." };
  const test = await callBreakerGateway("/breakers/test-connection", { driver: breaker.driver, external_id: breaker.external_id });
  if (!test.ok) return { error: `Sem resposta do dispositivo (${test.error}).` };
  await serviceClient().from("breaker_events").insert({ breaker_id: breakerId, kind: "test_connection", payload: { ok: true } });
  revalidatePath("/");
  return { success: `Dispositivo respondendo.${meterSummary(test.meter)}`, meter: test.meter };
}

// Desliga e religa o rele com 2 s de intervalo. Exige confirmacao explicita porque corta a carga.
export async function testBreakerRelay(organizationId: string, breakerId: string, confirmed: boolean): Promise<BreakerState> {
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  if (!confirmed) return { error: "Confirme o teste: ele desliga a carga por 2 segundos." };
  if (!uuidPattern.test(breakerId)) return { error: "Disjuntor inválido." };
  const { data: breaker } = await auth.supabase.from("breakers").select("id, driver, external_id")
    .eq("id", breakerId).eq("organization_id", organizationId).maybeSingle();
  if (!breaker) return { error: "Disjuntor não encontrado." };
  const test = await callBreakerGateway("/breakers/test-relay", { driver: breaker.driver, external_id: breaker.external_id, confirm: true });
  if (!test.ok) return { error: `O teste do relé falhou (${test.error}).` };
  await serviceClient().from("breaker_events").insert({ breaker_id: breakerId, kind: "test_relay", payload: { ok: true } });
  revalidatePath("/");
  return { success: "Relé testado: desligou por 2 segundos e religou." };
}

export async function setBreakerRelay(organizationId: string, breakerId: string, on: boolean): Promise<BreakerState> {
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  if (!uuidPattern.test(breakerId)) return { error: "Disjuntor inválido." };
  const { data: breaker } = await auth.supabase.from("breakers").select("id, charger_id")
    .eq("id", breakerId).eq("organization_id", organizationId).maybeSingle();
  if (!breaker) return { error: "Disjuntor não encontrado." };
  if (on) {
    const { data: session } = await auth.supabase.from("sessions").select("id")
      .eq("charger_id", breaker.charger_id).is("ended_at", null).maybeSingle();
    if (session) return { error: "Há uma sessão em andamento. Pare a sessão antes de religar pelo painel." };
  }
  const result = await callBreakerGateway("/breakers/relay", { breaker_id: breakerId, on });
  if (!result.ok) return { error: `Não consegui ${on ? "ligar" : "desligar"} o relé (${result.error}).` };
  revalidatePath("/");
  return { success: on ? "Relé ligado." : "Relé desligado." };
}

// Alterna o modo do disjuntor: controle (padrao — rele fica ligado, so medicao) ou cobranca
// por sessao (rele ligado sem sessao ativa e desligado pela reconciliacao do gateway).
export async function setBreakerBillingMode(organizationId: string, breakerId: string, enabled: boolean): Promise<BreakerState> {
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  if (!uuidPattern.test(breakerId)) return { error: "Disjuntor inválido." };
  const { error } = await auth.supabase.from("breakers")
    .update({ billing_enabled: enabled, updated_at: new Date().toISOString() })
    .eq("id", breakerId).eq("organization_id", organizationId);
  if (error) return { error: "Não foi possível mudar o modo agora. Confira se a migration de modo dos disjuntores já foi aplicada." };
  revalidatePath("/");
  return { success: enabled
    ? "Modo cobrança ativado: o relé só fica ligado durante sessões pagas."
    : "Modo controle ativado: o relé fica ligado e o Telektro mede o consumo." };
}

export async function removeBreaker(organizationId: string, breakerId: string, confirmed: boolean): Promise<BreakerState> {
  const auth = await requireManager(organizationId);
  if ("error" in auth) return { error: auth.error };
  if (!confirmed) return { error: "Confirme a remoção do disjuntor." };
  if (!uuidPattern.test(breakerId)) return { error: "Disjuntor inválido." };
  const { data: breaker } = await auth.supabase.from("breakers").select("id, charger_id")
    .eq("id", breakerId).eq("organization_id", organizationId).maybeSingle();
  if (!breaker) return { error: "Disjuntor não encontrado." };
  const { data: session } = await auth.supabase.from("sessions").select("id")
    .eq("charger_id", breaker.charger_id).is("ended_at", null).maybeSingle();
  if (session) return { error: "Há uma sessão em andamento neste carregador. Pare a sessão antes de remover." };
  const { error } = await auth.supabase.from("breakers").delete().eq("id", breakerId).eq("organization_id", organizationId);
  if (error) return { error: "Não foi possível remover agora." };
  revalidatePath("/");
  return { success: "Disjuntor removido. O carregador volta a funcionar só por OCPP, se aplicável." };
}
