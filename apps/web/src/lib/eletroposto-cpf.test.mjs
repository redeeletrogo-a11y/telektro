import assert from "node:assert/strict";
import test from "node:test";
import { cpfDigits, formatCpf, isValidCpf } from "./eletroposto-cpf.ts";

test("keeps only digits and caps at 11", () => {
  assert.equal(cpfDigits("071.911.134-05"), "07191113405");
  assert.equal(cpfDigits("071911134059999"), "07191113405");
  assert.equal(cpfDigits("abc"), "");
});

test("masks progressively while typing", () => {
  assert.equal(formatCpf("071"), "071");
  assert.equal(formatCpf("071911"), "071.911");
  assert.equal(formatCpf("071911134"), "071.911.134");
  assert.equal(formatCpf("07191113405"), "071.911.134-05");
  assert.equal(formatCpf("071.911.134-05"), "071.911.134-05");
});

test("accepts a valid CPF and rejects wrong check digits or repeated digits", () => {
  assert.equal(isValidCpf("071.911.134-05"), true);
  assert.equal(isValidCpf("111.444.777-35"), true);
  assert.equal(isValidCpf("071.911.134-04"), false);
  assert.equal(isValidCpf("111.111.111-11"), false);
  assert.equal(isValidCpf("071.911.134"), false);
});
