"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { CreditCard, Info, Lock, Mail, Phone, User } from "lucide-react";
import type { CardDecline } from "@/lib/eletroposto-card-errors";
import { cpfDigits, formatCpf, isValidCpf } from "@/lib/eletroposto-cpf";
import { startEletropostoCard, startEletropostoPayment, type StartState } from "@/app/carregar/actions";

const brl = (value: number) => `R$ ${value.toFixed(2).replace(".", ",")}`;

type BrickController = { unmount: () => void };
type MercadoPagoCtor = new (key: string, options?: { locale: string }) => { bricks: () => { create: (name: string, container: string, settings: unknown) => Promise<BrickController> } };
declare global { interface Window { MercadoPago?: MercadoPagoCtor; MP_DEVICE_SESSION_ID?: string } }

// O Brick do Mercado Pago carrega os campos do cartao em iframes proprios. Se ele nao avisar que esta
// pronto nesse tempo, o cliente fica com um formulario que nunca valida: melhor voltar pro Pix.
const BRICK_READY_TIMEOUT_MS = 12_000;

function loadSdk(): Promise<void> {
  if (window.MercadoPago) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://sdk.mercadopago.com/js/v2";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("sdk"));
    document.head.appendChild(script);
  });
}

export function StartForm({ code, min, max, pricePerKwh, cardPublicKey }: { code: string; min: number; max: number; pricePerKwh: number; cardPublicKey: string | null }) {
  const [state, action, pending] = useActionState(startEletropostoPayment.bind(null, code), {} as StartState);
  const presets = [10, 20, 30, 50].filter((value) => value >= min && value <= max);
  const [amount, setAmount] = useState(String(presets[0] ?? min));
  const [cardOpen, setCardOpen] = useState(false);
  const [method, setMethod] = useState<"pix" | "card">("pix");
  const [cardError, setCardError] = useState("");
  const [cardNotice, setCardNotice] = useState("");
  const [cpf, setCpf] = useState("");
  const [decline, setDecline] = useState<CardDecline | null>(null);
  const [cardWaiting, setCardWaiting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const pixShortcut = useRef<HTMLButtonElement>(null);
  const pixSubmit = useRef<HTMLButtonElement>(null);
  const focusPix = useRef(false);
  const cardBusy = useRef(false);
  const riskDeclined = useRef(false);
  const brickRef = useRef<BrickController | null>(null);
  const brickReady = useRef(false);
  const readyTimer = useRef<number | null>(null);
  const recovered = useRef(false);
  const cardOpenRef = useRef(false);
  const value = Number(amount.replace(",", "."));
  const kwh = Number.isFinite(value) && value > 0 ? value / pricePerKwh : 0;

  useEffect(() => { cardOpenRef.current = cardOpen; }, [cardOpen]);
  useEffect(() => () => { clearReadyTimer(); brickRef.current?.unmount(); }, []);

  useEffect(() => { if (decline === "risk") pixShortcut.current?.focus(); }, [decline]);
  useEffect(() => {
    if (method === "pix" && focusPix.current) {
      focusPix.current = false;
      pixSubmit.current?.focus();
    }
  }, [method]);

  function clearReadyTimer() {
    if (readyTimer.current !== null) { window.clearTimeout(readyTimer.current); readyTimer.current = null; }
  }

  function brickFailed() {
    clearReadyTimer();
    brickRef.current?.unmount();
    brickRef.current = null;
    brickReady.current = false;
    setCardOpen(false);
    setCardError("Não foi possível carregar o formulário do cartão. Use o Pix.");
  }

  function leaveCard(usePix = false) {
    if (cardBusy.current) return;
    clearReadyTimer();
    brickRef.current?.unmount();
    brickRef.current = null;
    brickReady.current = false;
    recovered.current = false;
    setCardOpen(false);
    setCardError("");
    setCardNotice("");
    setDecline(null);
    if (usePix) {
      focusPix.current = true;
      setMethod("pix");
    }
  }

  // Monta (ou remonta) o Brick. O CPF vai em initialization.payer.identification para o Mercado Pago
  // preencher o documento do titular sozinho: assim o campo nunca fica "preenchido mas vazio" quando o
  // autofill do celular escreve por fora do Brick.
  async function mountBrick(parsed: number) {
    const form = formRef.current;
    if (!form || !cardPublicKey) return;
    clearReadyTimer();
    brickReady.current = false;
    brickRef.current?.unmount();
    brickRef.current = null;
    const digits = cpfDigits(cpf);
    const payer = { email: String(new FormData(form).get("email") ?? ""), ...(digits.length === 11 ? { identification: { type: "CPF", number: digits } } : {}) };
    try {
      await loadSdk();
      const mp = new window.MercadoPago!(cardPublicKey, { locale: "pt-BR" });
      brickRef.current = await mp.bricks().create("cardPayment", "ep-card-brick", {
        initialization: { amount: parsed, payer },
        customization: { paymentMethods: { maxInstallments: 1, minInstallments: 1, types: { excluded: ["debit_card"] } }, visual: { hidePaymentButton: false } },
        callbacks: {
          onReady: () => {
            brickReady.current = true;
            clearReadyTimer();
            // Os campos do cartao vivem em iframes do Mercado Pago. Sem nenhum iframe o formulario nunca valida.
            window.setTimeout(() => { if (cardOpenRef.current && !document.querySelector("#ep-card-brick iframe")) brickFailed(); }, 4000);
          },
          onError: () => setCardError((current) => current || "Não foi possível carregar o formulário do cartão. Use o Pix."),
          onSubmit: async (data: { token: string; payment_method_id: string; issuer_id?: string | number }) => {
            if (cardBusy.current || riskDeclined.current) throw new Error("card_not_available");
            cardBusy.current = true;
            setCardWaiting(true);
            setCardError("");
            setCardNotice("");
            setDecline(null);
            try {
              const fd = new FormData(form);
              const result = await startEletropostoCard(code, {
                amount, name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? ""), phone: String(fd.get("phone") ?? ""), consent: fd.get("consent") === "on",
                token: data.token, paymentMethodId: data.payment_method_id, issuerId: data.issuer_id ? String(data.issuer_id) : null, deviceId: window.MP_DEVICE_SESSION_ID ?? null,
              });
              if ("error" in result) {
                riskDeclined.current = result.cardDecline === "risk";
                setDecline(result.cardDecline ?? null);
                setCardError(result.error);
                throw new Error("card_failed");
              }
              window.location.href = `/carregar/pagamento/${result.token}`;
            } finally {
              cardBusy.current = false;
              setCardWaiting(false);
            }
          },
        },
      });
      if (!brickReady.current) readyTimer.current = window.setTimeout(() => { if (!brickReady.current) brickFailed(); }, BRICK_READY_TIMEOUT_MS);
    } catch {
      brickFailed();
    }
  }

  async function openCard() {
    if (cardBusy.current) return;
    setCardError("");
    setCardNotice("");
    setDecline(null);
    riskDeclined.current = false;
    recovered.current = false;
    const form = formRef.current;
    if (!form || !cardPublicKey) return;
    if (!form.reportValidity()) return;
    const parsed = Number(amount.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) { setCardError(`Informe um valor entre ${brl(min)} e ${brl(max)}.`); return; }
    if (!isValidCpf(cpf)) { setCardError("Confira o CPF do titular do cartão."); return; }
    setCardOpen(true);
    cardBusy.current = true;
    setCardWaiting(true);
    try {
      await mountBrick(parsed);
    } finally {
      cardBusy.current = false;
      setCardWaiting(false);
    }
  }

  // Rede de seguranca: o Brick as vezes mostra "Dado obrigatorio" em nome/documento que estao preenchidos
  // na tela (valor entrou por autofill/restauracao do navegador, fora do estado interno dele). Remonta o
  // Brick uma vez, com o CPF ja preenchido por initialization, e avisa o motorista.
  function checkStuck() {
    if (recovered.current || !cardOpenRef.current) return;
    const container = document.getElementById("ep-card-brick");
    if (!container) return;
    if (!(container.textContent ?? "").includes("Dado obrigatório")) return;
    const filled = ["HOLDER_NAME", "DOCUMENT"].some((name) => {
      const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      return Boolean(input && input.value.trim().length > 1);
    });
    if (!filled) return;
    recovered.current = true;
    setCardNotice("Recarregamos o formulário do cartão. Confira os dados e toque em Pagar de novo. Se o erro voltar, pague no Pix.");
    const parsed = Number(amount.replace(",", "."));
    if (Number.isFinite(parsed)) void mountBrick(parsed);
  }

  const isCard = method === "card";
  const clean = Number.isFinite(value) ? value : 0;
  return <form ref={formRef} action={action} className="ep-form">
    <section className="ep-card">
      <h2>Quanto deseja {isCard ? "reservar" : "carregar"}?</h2>
      <p className="ep-sub">{isCard ? "Esse valor fica reservado no cartão. Você paga apenas o consumo realizado." : "Esse é o valor máximo da recarga, pago agora no Pix. Você paga apenas o consumo realizado."}</p>
      <div className="ep-amount"><span>R$</span>
        <input name="amount" inputMode="decimal" aria-label="Valor máximo da recarga em reais" value={amount} onChange={(event) => setAmount(event.target.value)} required aria-describedby="amount-help" readOnly={cardOpen}/>
      </div>
      <div className="ep-chips">{presets.map((preset) => <button key={preset} type="button" className={clean === preset ? "ep-chip on" : "ep-chip"} aria-pressed={clean === preset} disabled={cardOpen} onClick={() => setAmount(String(preset))}>R$ {preset}</button>)}</div>
      <small id="amount-help" className="ep-range">Entre {brl(min)} e {brl(max)}. Dá cerca de {kwh.toFixed(1).replace(".", ",")} kWh.</small>
      <div className="ep-info"><Info size={18} aria-hidden="true"/><p><strong>Você paga apenas o consumo realizado.</strong> {isCard ? "O saldo não utilizado é liberado no cartão." : "O saldo não utilizado volta no mesmo Pix."}</p></div>
    </section>
    <section className="ep-card">
      <h2>Seus dados</h2>
      <label className="ep-field"><User size={16} aria-hidden="true"/><input name="name" placeholder="Seu nome" aria-label="Seu nome" autoComplete="name" required minLength={2} maxLength={120}/></label>
      <label className="ep-field"><Mail size={16} aria-hidden="true"/><input name="email" type="email" placeholder="E-mail para o recibo" aria-label="E-mail para o recibo" autoComplete="email" required maxLength={200}/></label>
      <label className="ep-field"><Phone size={16} aria-hidden="true"/><input name="phone" type="tel" placeholder="Celular (opcional)" aria-label="Celular (opcional)" autoComplete="tel" maxLength={30}/></label>
      {isCard && <label className="ep-field"><User size={16} aria-hidden="true"/><input value={cpf} onChange={(event) => setCpf(formatCpf(event.target.value))} placeholder="CPF do titular do cartão" aria-label="CPF do titular do cartão" inputMode="numeric" autoComplete="off" maxLength={14} required/></label>}
    </section>
    <section className="ep-card">
      <h2>Forma de pagamento</h2>
      <div role="radiogroup" aria-label="Forma de pagamento" className="ep-methods">
        <label className={`ep-method${!isCard ? " on" : ""}`}><input type="radio" name="method" value="pix" checked={!isCard} disabled={cardOpen} onChange={() => setMethod("pix")}/>
          <span className="ep-pix" aria-hidden="true">◆</span><span><strong>Pix</strong><small>Pague agora; a sobra volta no mesmo Pix</small></span></label>
        {cardPublicKey && <label className={`ep-method${isCard ? " on" : ""}`}><input type="radio" name="method" value="card" checked={isCard} disabled={cardOpen} onChange={() => setMethod("card")}/>
          <CreditCard size={22} aria-hidden="true"/><span><strong>Cartão de crédito</strong><small>Reserva no cartão; só o consumo é cobrado</small></span></label>}
      </div>
      <label className="ep-consent"><input key={method} name="consent" type="checkbox" required/> <span>{isCard
        ? "Concordo em reservar no cartão o valor máximo escolhido. Será cobrado só o consumo medido e o resto da reserva é liberado."
        : "Concordo em pagar antecipadamente, via Pix, o valor máximo escolhido. Será cobrado só o consumo medido e a sobra volta ao mesmo Pix."} Usaremos meus dados apenas para esta recarga e o recibo.</span></label>
    </section>
    {state.error && <p className="login-error" role="alert">{state.error}</p>}
    {!cardOpen && (isCard
      ? <button className="ep-primary" type="button" onClick={openCard}>Continuar para pagar com cartão →</button>
      : <button ref={pixSubmit} className="ep-primary" type="submit" disabled={pending}>{pending ? "Gerando Pix..." : "Continuar para pagar com Pix →"}</button>)}
    {cardOpen && <section className="ep-card">
      <div hidden={decline === "risk"} onClickCapture={() => window.setTimeout(checkStuck, 400)}>
        <small className="ep-range">Reservamos {brl(value)} no cartão e cobramos só o consumo medido, em 1x.</small>
        <div id="ep-card-brick"/>
      </div>
      {cardNotice && <p className="ep-range" role="status">{cardNotice}</p>}
      {cardError && <p className="ep-card-error" role="alert">{cardError}</p>}
      {(cardError || cardNotice) && <button ref={pixShortcut} className={decline === "risk" ? "ep-primary" : "ep-secondary"} type="button" disabled={cardWaiting} onClick={() => leaveCard(true)}>Voltar para Pix</button>}
      {decline !== "risk" && <button className="ep-secondary" type="button" disabled={cardWaiting} onClick={() => leaveCard()}>Voltar</button>}
    </section>}
    {!cardOpen && cardError && <p className="ep-card-error" role="alert">{cardError}</p>}
    {!cardOpen && cardError && <button className="ep-secondary" type="button" onClick={() => leaveCard(true)}>Pagar com Pix</button>}
    <p className="ep-secure"><Lock size={13} aria-hidden="true"/> Pagamento seguro · Acompanhe sua recarga nesta página</p>
    <small className="ep-legal">Processado pelo Mercado Pago. Os dados do cartão não passam pelos nossos servidores.</small>
  </form>;
}
