// CPF do titular do cartao. Fica so no navegador: e enviado ao Mercado Pago pelo Brick
// (initialization.payer.identification) para ele preencher o campo de documento sozinho.
// Motivo: quando o campo de documento e preenchido fora do Brick (autofill do celular, restauracao
// de formulario, colagem), o Brick mostra o valor na tela mas valida como vazio ("Dado obrigatorio").
export function cpfDigits(value: string): string {
  return value.replace(/\D/g, "").slice(0, 11);
}

// Mascara progressiva: 123 -> 123.456.789-01 enquanto digita.
export function formatCpf(value: string): string {
  const digits = cpfDigits(value);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

// Confere os digitos verificadores (nao consulta a Receita, so evita erro de digitacao).
export function isValidCpf(value: string): boolean {
  const digits = cpfDigits(value);
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;
  const check = (length: number) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * (length + 1 - index);
    const rest = (sum * 10) % 11;
    return (rest === 10 ? 0 : rest) === Number(digits[length]);
  };
  return check(9) && check(10);
}
