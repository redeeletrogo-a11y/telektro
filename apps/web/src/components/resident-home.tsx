"use client";

import { useActionState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Zap } from "lucide-react";
import { signOut, type FormState } from "@/app/workspace-actions";
import { residentStartCharge, residentStopCharge } from "@/app/resident-actions";
import { SwipeConfirm } from "@/components/swipe-confirm";

type ChargerRow = { id: string; charge_point_id: string; model: string | null; status: string; online: boolean };
type SessionRow = { id: string; charger_id: string; started_at: string | null; ended_at: string | null; start_meter_wh: number | null; end_meter_wh: number | null };
type ConnectorRow = { charger_id: string; connector_id: number; status: string };
type UsageRow = { ended_at: string; kwh: number };
type QueueRow = { charger_id: string; created_at: string };
const initialState: FormState = {};

function StartControl({ charger, connectors, busy }: { charger: ChargerRow; connectors: ConnectorRow[]; busy: boolean }) {
  const [state, action, pending] = useActionState(residentStartCharge.bind(null, charger.id), initialState);
  const formRef = useRef<HTMLFormElement>(null);
  const usable = connectors.filter((item) => item.connector_id >= 1 && ["Available", "Preparing"].includes(item.status));
  const blocked = !charger.online || pending || busy || usable.length === 0;
  return <form ref={formRef} action={action} className="resident-control">
    {usable.length > 1 && <label>Conector<select name="connector_id" defaultValue={usable[0].connector_id}>{usable.map((item) => <option key={item.connector_id} value={item.connector_id}>{item.connector_id}</option>)}</select></label>}
    <SwipeConfirm label="Deslize para iniciar a recarga" tone="start" disabled={blocked} onConfirm={() => formRef.current?.requestSubmit()}/>
    {!pending && !busy && charger.online && usable.length === 0 && <small className="field-help">Conecte o carro ao carregador para iniciar.</small>}
    {!charger.online && <small className="field-help">Carregador offline. Tente novamente em instantes.</small>}
    {state.error && <small className="form-error" role="alert">{state.error}</small>}{state.success && <small className="form-success" role="status">{state.success}</small>}
  </form>;
}

function StopControl({ session }: { session: SessionRow }) {
  const [state, action, pending] = useActionState(residentStopCharge.bind(null, session.id), initialState);
  const formRef = useRef<HTMLFormElement>(null);
  return <form ref={formRef} action={action} className="resident-control">
    <SwipeConfirm label="Deslize para parar a recarga" tone="stop" disabled={pending} onConfirm={() => formRef.current?.requestSubmit()}/>
    {state.error && <small className="form-error" role="alert">{state.error}</small>}{state.success && <small className="form-success" role="status">{state.success}</small>}
  </form>;
}

function sessionKwh(session: SessionRow): number | null {
  if (session.start_meter_wh === null || session.end_meter_wh === null) return null;
  return Math.max(0, (session.end_meter_wh - session.start_meter_wh) / 1000);
}

function UsageChart({ usage }: { usage: UsageRow[] }) {
  const byDay = new Map<string, number>();
  for (const row of usage) {
    const day = new Date(row.ended_at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    byDay.set(day, (byDay.get(day) ?? 0) + row.kwh);
  }
  const days = [...byDay.entries()].slice(-14);
  const max = Math.max(...days.map(([, kwh]) => kwh), 0.01);
  if (!days.length) return null;
  return <div className="usage-chart" role="img" aria-label="Consumo diário do mês em kWh">
    {days.map(([day, kwh]) => <div className="usage-bar" key={day}>
      <i style={{ height: `${Math.max(4, (kwh / max) * 100)}%` }} title={`${kwh.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh`}/>
      <small>{day}</small>
    </div>)}
  </div>;
}

export function ResidentHome({ email, organizationName, chargers, connectors, sessions, usage, canControl, queueWaiting = [], livePowerBySession = {} }: { email: string; organizationName: string; chargers: ChargerRow[]; connectors: ConnectorRow[]; sessions: SessionRow[]; usage: UsageRow[] | null; canControl: boolean; queueWaiting?: QueueRow[]; livePowerBySession?: Record<string, number> }) {
  const router = useRouter();
  const active = sessions.find((session) => !session.ended_at) ?? null;
  // Atualiza sozinho a cada 30s enquanto a tela esta aberta, para mostrar o inicio/fim confirmado pelo carregador.
  useEffect(() => { if (!canControl) return; const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 30000); return () => clearInterval(timer); }, [canControl, router]);

  const chargerState = (charger: ChargerRow): { label: string; cls: string } => {
    if (!charger.online) return { label: "Offline", cls: "chip-offline" };
    if (active && active.charger_id === charger.id) return { label: "Em uso", cls: "chip-active" };
    if (queueWaiting.some((entry) => entry.charger_id === charger.id)) return { label: "Na fila", cls: "chip-queue" };
    return { label: "Livre", cls: "chip-free" };
  };

  return <main className="resident-home">
    <div className="login-brand"><span className="brand-mark"><Zap size={20}/></span><span>TELEKTRO</span></div>
    <div><p className="eyebrow">MORADOR · {organizationName.toUpperCase()}</p><h1>Meu carregador</h1><p className="login-description">{email}</p></div>

    {active && <section className="panel panel-live" style={{ padding: 16 }}>
      <h2 className="panel-title">Recarga em andamento</h2>
      <p className="wallet-balance">{livePowerBySession[active.id] !== undefined ? `${(livePowerBySession[active.id] / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kW` : "—"}</p>
      <p className="field-help">{active.started_at ? `Desde ${new Date(active.started_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}{sessionKwh(active) !== null ? ` · ${sessionKwh(active)!.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh até agora` : ""}</p>
      {canControl && <StopControl session={active}/>}
    </section>}

    <section className="panel" style={{ padding: 16 }}>
      <h2 className="panel-title">{chargers.length > 1 ? "Meus carregadores" : "Meu carregador"}</h2>
      {chargers.length ? chargers.map((charger) => {
        const state = chargerState(charger);
        const queueEntry = queueWaiting.find((entry) => entry.charger_id === charger.id);
        return <div className="resident-charger" key={charger.id}>
          <div className="resident-row"><span>{charger.charge_point_id}{charger.model ? <small> · {charger.model}</small> : null}</span><span className={`chip ${state.cls}`}>{state.label}</span></div>
          {queueEntry && <small className="field-help">Seu pedido está na fila desde {new Date(queueEntry.created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}. A recarga começa sozinha quando liberar capacidade — não precisa fazer mais nada.</small>}
          {canControl && !active && !queueEntry && <StartControl charger={charger} connectors={connectors.filter((item) => item.charger_id === charger.id)} busy={Boolean(active)}/>}
        </div>;
      }) : <p className="field-help">Nenhum carregador atribuído a você ainda. Fale com a pessoa responsável pelo condomínio.</p>}
    </section>

    {usage && <section className="panel" style={{ padding: 16 }}>
      <h2 className="panel-title">Meu consumo neste mês</h2>
      <p className="wallet-balance">{usage.reduce((sum, row) => sum + row.kwh, 0).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh</p>
      <p className="field-help">{usage.length} recarga(s) no mês. O consumo aparece no relatório do condomínio.</p>
      <UsageChart usage={usage}/>
      {usage.map((row) => <div className="resident-row" key={row.ended_at}><span>{new Date(row.ended_at).toLocaleString("pt-BR")}</span><span>{row.kwh.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh</span></div>)}
    </section>}

    <section className="panel" style={{ padding: 16 }}>
      <h2 className="panel-title">Minhas recargas</h2>
      {sessions.length ? sessions.map((session) => <div className="resident-row" key={session.id}><span>{session.started_at ? new Date(session.started_at).toLocaleString("pt-BR") : "-"}</span><span>{session.ended_at ? (sessionKwh(session) !== null ? `${sessionKwh(session)!.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kWh` : "Concluída") : "Em andamento"}</span></div>) : <p className="field-help">Você ainda não fez recargas.</p>}
    </section>
    <form action={signOut}><button className="signout-button" type="submit">Sair</button></form>
  </main>;
}
