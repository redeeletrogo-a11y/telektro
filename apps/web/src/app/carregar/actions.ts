"use server";

import type { CardDecline } from "@/lib/eletroposto-card-errors";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createEletropostoPayment, endHold, getEletropostoCardPublicKey, getPointInfo, getPublicStatus, hashIp, isValidCode, isValidToken, parseAmount, requestResume, requestStop, type PublicStatus } from "@/lib/eletroposto";

export type StartState = { error?: string };

export async function startEletropostoPayment(code: string, _previous: StartState, formData: FormData): Promise<StartState> {
  void _previous;
  if (!isValidCode(code)) return { error: "Ponto de recarga inválido." };
  if (!formData.get("consent")) return { error: "Aceite os termos para continuar." };
  const amount = parseAmount(String(formData.get("amount") ?? ""));
  if (amount === null) return { error: "Informe um valor válido em reais." };
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const email = String(formData.get("email") ?? "").trim().slice(0, 200);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 30);
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  if (!host) return { error: "Não foi possível iniciar o pagamento." };
  const ip = (requestHeaders.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const result = await createEletropostoPayment({ code, name, email, phone, amount, ipHash: hashIp(ip), origin: `https://${host}` });
  if ("error" in result) return { error: result.error };
  redirect(`/carregar/pagamento/${result.token}`);
}

export type CardPayload = { amount: string; name: string; email: string; phone: string; consent: boolean; token: string; paymentMethodId: string; issuerId?: string | null; deviceId?: string | null };
export type CardResult = { error: string; cardDecline?: CardDecline } | { token: string };

// Cartao: o navegador so envia o token do cartao (gerado pelo Mercado Pago); o valor e validado de novo no servidor/banco.
export async function startEletropostoCard(code: string, input: CardPayload): Promise<CardResult> {
  if (!isValidCode(code)) return { error: "Ponto de recarga inválido." };
  if (!input.consent) return { error: "Aceite os termos para continuar." };
  const amount = parseAmount(String(input.amount ?? ""));
  if (amount === null) return { error: "Informe um valor válido em reais." };
  const info = await getPointInfo(code).catch(() => null);
  const cardPublicKey = info ? await getEletropostoCardPublicKey(info.organizationId).catch(() => null) : null;
  if (!info || !cardPublicKey) return { error: "Cartão indisponível para este ponto. Use o Pix." };
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  if (!host) return { error: "Não foi possível iniciar o pagamento." };
  const ip = (requestHeaders.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const result = await createEletropostoPayment({
    code, amount, ipHash: hashIp(ip), origin: `https://${host}`,
    name: String(input.name ?? "").trim().slice(0, 120), email: String(input.email ?? "").trim().slice(0, 200), phone: String(input.phone ?? "").trim().slice(0, 30),
    card: { token: String(input.token ?? ""), paymentMethodId: String(input.paymentMethodId ?? ""), issuerId: input.issuerId ? String(input.issuerId) : null, deviceId: input.deviceId ? String(input.deviceId) : null },
  });
  return result;
}

export async function eletropostoStatus(token: string): Promise<PublicStatus | null> {
  if (!isValidToken(token)) return null;
  return getPublicStatus(token);
}

export async function eletropostoStop(token: string): Promise<{ result: string }> {
  if (!isValidToken(token)) return { result: "not_charging" };
  return { result: await requestStop(token) };
}

// Recarga pausada (queda de energia ou internet): o cliente manda continuar de onde parou.
export async function eletropostoResume(token: string): Promise<{ result: string }> {
  if (!isValidToken(token)) return { result: "not_charging" };
  return { result: await requestResume(token) };
}

// Recarga pausada: o cliente desiste de esperar e recebe a sobra agora.
export async function eletropostoEndHold(token: string): Promise<{ result: string }> {
  if (!isValidToken(token)) return { result: "not_charging" };
  return { result: await endHold(token) };
}
