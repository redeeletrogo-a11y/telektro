export type CardDecline = "security_code" | "risk";

export function cardDeclineFeedback(detail: unknown): { error: string; cardDecline?: CardDecline } {
  switch (detail) {
    case "cc_rejected_bad_filled_security_code":
      return { error: "Revise o código de segurança do cartão.", cardDecline: "security_code" };
    case "cc_rejected_high_risk":
      return { error: "Não foi possível autorizar este cartão. Use Pix ou outra forma de pagamento.", cardDecline: "risk" };
    default:
      return { error: "O cartão foi recusado. Confira os dados ou tente outro cartão." };
  }
}
