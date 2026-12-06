"use client";

// Painel dos disjuntores Wi-Fi (carregadores/cargas sem OCPP, hoje via Tuya Cloud).
// O cadastro testa a conexao com o dispositivo antes de salvar. A chave liga/desliga no topo
// alterna o rele na hora; o modo controle (padrao) mantem o rele ligado e so mede, e o modo
// cobranca faz o gateway desligar o rele fora de sessoes pagas.
import { useActionState, useState, useTransition } from "react";
import { ArrowRight, PlugZap, RefreshCw, Trash2 } from "lucide-react";
import { registerBreaker, removeBreaker, setBreakerBillingMode, setBreakerRelay, testBreakerConnection, type BreakerState } from "@/app/breaker-actions";

export type BreakerInfo = {
  id: string;
  charger_id: string;
  driver: string;
  external_id: string;
  label: string | null;
  rated_amps: number | null;
  status: string;
  relay_on: boolean | null;
  billing_enabled: boolean;
  last_seen_at: string | null;
  last_volts: number | null;
  last_amps: number | null;
  last_watts: number | null;
  last_kwh_total: number | null;
};

type ChargerOption = { id: string; charge_point_id: string; model: string | null; site_id: string };

const driverLabel: Record<string, string> = { tuya: "Tuya (nuvem)", mqtt: "MQTT (em breve)" };

function reading(breaker: BreakerInfo): string {
  const parts = [
    breaker.last_volts !== null ? `${Number(breaker.last_volts).toFixed(1)} V` : null,
    breaker.last_amps !== null ? `${Number(breaker.last_amps).toFixed(2)} A` : null,
    breaker.last_watts !== null ? `${Number(breaker.last_watts).toFixed(0)} W` : null,
    breaker.last_kwh_total !== null ? `${Number(breaker.last_kwh_total).toFixed(3)} kWh` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

function seenLabel(lastSeenAt: string | null): string {
  if (!lastSeenAt) return "nunca visto";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(lastSeenAt).getTime()) / 1000));
  if (seconds < 60) return `visto há ${seconds} s`;
  if (seconds < 3600) return `visto há ${Math.floor(seconds / 60)} min`;
  return `visto há ${Math.floor(seconds / 3600)} h`;
}

function BreakerForm({ organizationId, chargers, siteNames }: { organizationId: string; chargers: ChargerOption[]; siteNames: Map<string, string> }) {
  const [state, action, pending] = useActionState(registerBreaker.bind(null, organizationId), {} as BreakerState);
  if (!chargers.length) {
    return <p className="section-subtitle">Todos os carregadores já têm disjuntor. Para cadastrar outro, crie antes um carregador novo na aba Carregadores.</p>;
  }
  return <form action={action} className="site-form">
    <label htmlFor="breaker-charger">Carregador ou carga controlada</label>
    <select id="breaker-charger" name="charger_id" required defaultValue="">
      <option value="" disabled>Escolha…</option>
      {chargers.map((charger) => <option key={charger.id} value={charger.id}>{charger.charge_point_id}{charger.model ? ` · ${charger.model}` : ""} · {siteNames.get(charger.site_id) ?? "local"}</option>)}
    </select>
    <label htmlFor="breaker-driver">Tipo do disjuntor</label>
    <select id="breaker-driver" name="driver" defaultValue="tuya">
      <option value="tuya">Tuya (nuvem) — Wi-Fi Smart Meter Pro</option>
      <option value="mqtt" disabled>MQTT / OpenBeken (em breve)</option>
    </select>
    <label htmlFor="breaker-billing">Modo do disjuntor</label>
    <select id="breaker-billing" name="billing_enabled" defaultValue="control">
      <option value="control">Controle (padrão) — relé fica ligado; medição e pausa manual</option>
      <option value="billing">Cobrança por sessão — relé só fica ligado em sessão paga</option>
    </select>
    <label htmlFor="breaker-external-id">ID do dispositivo <span>Device ID do app Tuya</span></label>
    <input id="breaker-external-id" name="external_id" placeholder="Ex.: ebf080e8e41d843ec19myt" minLength={4} maxLength={128} required autoComplete="off"/>
    <div className="site-form-row">
      <div><label htmlFor="breaker-label">Nome <span>opcional</span></label><input id="breaker-label" name="label" placeholder="Ex.: Disjuntor da garagem" maxLength={120}/></div>
      <div><label htmlFor="breaker-amps">Corrente nominal <span>A · opcional</span></label><input id="breaker-amps" name="rated_amps" type="number" min="1" max="1000" step="1" placeholder="Ex.: 63"/></div>
    </div>
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    {state.success && <p className="form-success" role="status">{state.success}</p>}
    <button className="primary-button" disabled={pending}>{pending ? "Testando e salvando…" : "Adicionar disjuntor"}<ArrowRight size={14}/></button>
  </form>;
}

function BreakerCard({ organizationId, breaker, chargerLabel }: { organizationId: string; breaker: BreakerInfo; chargerLabel: string }) {
  const [feedback, setFeedback] = useState<BreakerState>({});
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<BreakerState>) => startTransition(async () => { setFeedback(await fn()); });
  const online = breaker.status === "online";
  const relayOn = breaker.relay_on === true;
  return <article className="management-card">
    <header className="management-card-header">
      <div>
        <h3>{breaker.label ?? "Disjuntor Wi-Fi"}</h3>
        <p className="management-card-subtitle">{chargerLabel} · {driverLabel[breaker.driver] ?? breaker.driver}{breaker.rated_amps ? ` · ${Number(breaker.rated_amps)} A` : ""}</p>
      </div>
      <span className={`status-pill ${online ? "status-pill-online" : ""}`}>{online ? "online" : breaker.status === "error" ? "erro" : "offline"}</span>
    </header>
    <div className="relay-switch-row">
      <span className="relay-switch-label">
        Relé <strong>{breaker.relay_on === null ? "desconhecido" : relayOn ? "ligado" : "desligado"}</strong>
        <span className="relay-switch-note">{breaker.billing_enabled
          ? "Modo cobrança: o relé só fica ligado durante sessões pagas."
          : "Modo controle: o relé fica ligado; o Telektro mede o consumo."}</span>
      </span>
      <button type="button" role="switch" aria-checked={relayOn} aria-label="Ligar ou desligar o relé"
        className={`relay-switch${relayOn ? " relay-switch-on" : ""}`}
        disabled={pending || breaker.relay_on === null}
        onClick={() => run(() => setBreakerRelay(organizationId, breaker.id, !relayOn))}>
        <span className="relay-switch-thumb"/>
      </button>
    </div>
    <p className="management-card-subtitle">
      {seenLabel(breaker.last_seen_at)}
      {reading(breaker) ? <><br/>{reading(breaker)}</> : null}
    </p>
    <div className="command-confirm-actions">
      <button type="button" className="secondary-button" disabled={pending} onClick={() => run(() => testBreakerConnection(organizationId, breaker.id))}><RefreshCw size={13}/>Testar conexão</button>
      <button type="button" className="secondary-button" disabled={pending} onClick={() => run(() => setBreakerBillingMode(organizationId, breaker.id, !breaker.billing_enabled))}>{breaker.billing_enabled ? "Voltar ao modo controle" : "Ativar cobrança"}</button>
      <button type="button" className="secondary-button" disabled={pending} onClick={() => setConfirmRemove(true)}><Trash2 size={13}/>Remover</button>
    </div>
    {confirmRemove && <div className="command-confirm-backdrop"><section className="command-confirm-dialog" role="alertdialog" aria-modal="true">
      <h2>Remover este disjuntor?</h2>
      <p>O carregador deixa de ser controlado por Wi-Fi e volta a responder só por OCPP, se aplicável.</p>
      <div className="command-confirm-actions">
        <button type="button" className="secondary-button" autoFocus onClick={() => setConfirmRemove(false)}>Cancelar</button>
        <button type="button" className="primary-button" disabled={pending} onClick={() => { setConfirmRemove(false); run(() => removeBreaker(organizationId, breaker.id, true)); }}>{pending ? "Removendo…" : "Confirmar remoção"}</button>
      </div>
    </section></div>}
    {feedback.error && <p className="form-error" role="alert">{feedback.error}</p>}
    {feedback.success && <p className="form-success" role="status">{feedback.success}</p>}
  </article>;
}

export function BreakersPanel({ organizationId, breakers, chargers, sites }: {
  organizationId: string;
  breakers: BreakerInfo[];
  chargers: ChargerOption[];
  sites: { id: string; name: string }[];
}) {
  const siteNames = new Map(sites.map((site) => [site.id, site.name]));
  const chargerLabels = new Map(chargers.map((charger) => [charger.id, `${charger.charge_point_id}${charger.model ? ` · ${charger.model}` : ""}`]));
  const withBreaker = new Set(breakers.map((breaker) => breaker.charger_id));
  const available = chargers.filter((charger) => !withBreaker.has(charger.id));
  return <div className="site-management">
    <div className="section-row"><div>
      <h2 className="section-title">Disjuntores Wi-Fi</h2>
      <p className="section-subtitle">Controlam carregadores e cargas sem OCPP: ligam, desligam e medem a energia da sessão como um carregador comum.</p>
    </div></div>
    {breakers.length > 0 && <div className="management-grid">
      {breakers.map((breaker) => <BreakerCard key={breaker.id} organizationId={organizationId} breaker={breaker} chargerLabel={chargerLabels.get(breaker.charger_id) ?? "carregador"}/>)}
    </div>}
    <section className="management-card">
      <header className="management-card-header"><div>
        <h3><PlugZap size={15}/> Adicionar disjuntor</h3>
        <p className="management-card-subtitle">O cadastro testa a conexão com o dispositivo antes de salvar.</p>
      </div></header>
      <BreakerForm organizationId={organizationId} chargers={available} siteNames={siteNames}/>
    </section>
  </div>;
}
