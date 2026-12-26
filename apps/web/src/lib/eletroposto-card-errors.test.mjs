import assert from "node:assert/strict";
import test from "node:test";
import { cardDeclineFeedback } from "./eletroposto-card-errors.ts";

test("security-code rejection directs the driver to review that field", () => {
  assert.deepEqual(cardDeclineFeedback("cc_rejected_bad_filled_security_code"), {
    error: "Revise o código de segurança do cartão.", cardDecline: "security_code",
  });
});
test("risk rejection directs the driver to another payment method", () => {
  assert.deepEqual(cardDeclineFeedback("cc_rejected_high_risk"), {
    error: "Não foi possível autorizar este cartão. Use Pix ou outra forma de pagamento.", cardDecline: "risk",
  });
});
test("other codes keep the generic fallback without leaking provider details", () => {
  for (const detail of ["unknown_provider_detail", null, {}, "__proto__"]) {
    assert.deepEqual(cardDeclineFeedback(detail), {
      error: "O cartão foi recusado. Confira os dados ou tente outro cartão.",
    });
  }
});
