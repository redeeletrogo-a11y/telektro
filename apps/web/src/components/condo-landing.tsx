"use client";

import Link from "next/link";
import { Building2, Car, Check, Gauge, ListOrdered, MessageCircle, SlidersHorizontal, Zap } from "lucide-react";
import { trackAdsConversion } from "@/lib/ads";
import { COMPANY_NOTE } from "@/lib/site";
import "./landing.css";

const WHATSAPP = "https://wa.me/558486722883?text=Oi%2C+vi+o+Telektro+e+quero+saber+sobre+carregador+no+condom%C3%ADnio";

type AnalyticsWindow = Window & { gtag?: (...args: unknown[]) => void; dataLayer?: unknown[] };

function trackClick(placement: "hero" | "details" | "final") {
  // No identifiers, messages, phone numbers or customer data enter the event.
  try {
    const analytics = window as AnalyticsWindow;
    const parameters = { profile: "condominio", placement, transport_type: "beacon" };
    if (typeof analytics.gtag === "function") {
      analytics.gtag("event", "whatsapp_click", parameters);
    } else {
      (analytics.dataLayer ??= []).push({ event: "whatsapp_click", profile: "condominio", placement });
    }
    trackAdsConversion();
  } catch {
    // Analytics must never stop the customer opening WhatsApp.
  }
}

// Illustrative example, not customer data: 30 kW reserved for charging, with hypothetical 7 kW sessions.
function DemandBar({ cars, controlled, label }: { cars: number[]; controlled?: boolean; label: string }) {
  const total = cars.reduce((sum, kw) => sum + kw, 0);
  const limit = 30;
  const scale = 280 / 38; // Leave room beyond the 35 kW example.
  const bars = cars.reduce<Array<{ kw: number; x: number }>>((acc, kw) => {
    const previous = acc.at(-1);
    acc.push({ kw, x: previous ? previous.x + previous.kw * scale : 10 });
    return acc;
  }, []);
  return (
    <figure className="cl-figure">
      <svg viewBox="0 0 320 118" role="img" aria-label={label}>
        {bars.map((bar, i) => (
          <rect key={i} x={bar.x} y="34" width={bar.kw * scale - 2} height="34" rx="6" fill={controlled ? "#2fd3b8" : "#7be8d3"} opacity={controlled ? 1 : 0.55}/>
        ))}
        <line x1={10 + limit * scale} y1="24" x2={10 + limit * scale} y2="78" stroke={controlled ? "#2fd3b8" : "#ff6b6b"} strokeWidth="2" strokeDasharray="4 3"/>
        {bars.map((bar, i) => (
          <text key={i} x={bar.x + (bar.kw * scale) / 2} y="54" fill={controlled ? "#04201b" : "#0e1a21"} fontSize="10" textAnchor="middle">Carro {i + 1}</text>
        ))}
        <text x={10 + limit * scale} y="18" fill={controlled ? "#2fd3b8" : "#ff6b6b"} fontSize="10" textAnchor="middle">Limite</text>
        <text x="10" y="96" fill="#93a6ad" fontSize="11">Total: {total} kW de {limit} kW{controlled ? " - dentro do limite" : " - acima do limite"}</text>
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function DemandFigure() {
  return (
    <div className="cl-figures">
      <DemandBar cars={[7, 7, 7, 7, 7]} label="Sem controle: cinco carros de 7 kW somam 35 kW, acima dos 30 kW reservados para recarga."/>
      <DemandBar cars={[7, 7, 7, 7]} controlled label="Com o Telektro: quatro carros carregam a 7 kW e o quinto espera na fila. Total em uso: 28 kW."/>
    </div>
  );
}

const controls = [
  { icon: SlidersHorizontal, title: "Limite de potência do local", text: "Configure quantos kW ficam reservados para o conjunto de recargas, conforme o projeto elétrico do condomínio." },
  { icon: Gauge, title: "Limite em carregadores compatíveis", text: "Em modelos OCPP que aceitam esse recurso, o administrador pode aplicar um limite individual de corrente pelo protocolo." },
  { icon: ListOrdered, title: "Fila de recarga", text: "Pediu a recarga pelo app e não há potência suficiente? O pedido entra na fila. A liberação é automática, por ordem de chegada, quando há capacidade suficiente." },
  { icon: Building2, title: "Visão das recargas", text: "Acompanhe a potência das recargas, a fila e o histórico de ações no painel." },
];

export function CondoLanding() {
  const cta = (placement: "hero" | "details" | "final") => (
    <a className="lp-btn primary campaign-cta" href={WHATSAPP} target="_blank" rel="noopener noreferrer" onClick={() => trackClick(placement)}>
      <MessageCircle size={20} aria-hidden="true"/> Falar no WhatsApp
    </a>
  );
  return (
    <div className="lp campaign">
      <style>{`
        .campaign .campaign-header {height:64px;display:flex;align-items:center;justify-content:space-between;gap:12px}
        .campaign .campaign-header a:last-child {font-size:14px;color:var(--lp-mut)}
        .campaign .campaign-hero {padding:32px 0 40px;display:grid;gap:28px}
        .campaign h1 {font-size:clamp(32px,7.8vw,56px);line-height:1.08;max-width:740px;margin:18px 0 16px}
        .campaign .lp-eyebrow {letter-spacing:.02em;font-size:11px}
        .campaign .lp-lead {margin:0 0 18px}
        .campaign .campaign-price {font-size:28px;font-weight:700;margin:0 0 16px}
        .campaign .campaign-price small {font-size:16px;font-weight:400;color:var(--lp-mut)}
        .campaign .campaign-cta {min-height:52px;width:100%;font-size:16px}
        .campaign .campaign-caption {font-size:13px;color:var(--lp-mut);margin:10px 0 0}
        .campaign .campaign-image {width:100%;height:auto;border-radius:18px;border:1px solid var(--lp-line)}
        .campaign .campaign-list {list-style:none;padding:0;margin:24px 0 0;display:grid;gap:12px}
        .campaign .campaign-list li {display:flex;gap:10px;align-items:flex-start}
        .campaign .campaign-list svg {flex-shrink:0;color:var(--lp-acc);margin-top:3px}
        .campaign .campaign-details {max-width:680px}
        .campaign .campaign-details p {color:var(--lp-mut)}
        .campaign .campaign-guide {display:inline-block;margin-top:22px;color:var(--lp-acc);text-decoration:underline}
        .campaign .campaign-footer {padding:28px 0;color:var(--lp-mut);font-size:12px;border-top:1px solid var(--lp-line)}
        .campaign a:focus-visible {outline:3px solid var(--lp-acc2);outline-offset:5px}
        .cl-figures {display:grid;gap:16px;margin-top:24px}
        .cl-figure {margin:0;border:1px solid var(--lp-line);border-radius:16px;padding:16px;background:var(--lp-card)}
        .cl-figure svg {width:100%;height:auto;display:block}
        .cl-figure figcaption {color:var(--lp-mut);font-size:13px;margin-top:8px}
        .cl-paths {display:grid;gap:16px}
        .cl-illustration {margin:0 0 24px;max-width:540px}
        .cl-illustration img {width:100%;height:auto;border-radius:16px;border:1px solid var(--lp-line);display:block}
        .cl-illustration figcaption {color:var(--lp-mut);font-size:13px;margin-top:8px}
        .cl-controls {display:grid;gap:16px}
        .cl-note {color:var(--lp-mut);font-size:13px;margin-top:18px}
        .cl-compat {padding:0 0 8px;border-top:none}
        .cl-compat-card {display:flex;gap:16px;align-items:flex-start;border:1px solid var(--lp-acc);border-radius:16px;padding:20px;background:#0d211d}
        .cl-compat-card h2 {margin:0 0 8px;font-size:clamp(20px,4vw,26px)}
        .cl-compat-card p {margin:0;color:var(--lp-mut);font-size:15px}
        .cl-timeline {display:grid;gap:16px}
        .cl-moment h3 {margin:4px 0 12px}
        .cl-time {color:var(--lp-acc);font-weight:700;font-size:13px;letter-spacing:.1em}
        .cl-bars {display:flex;gap:6px;margin-bottom:12px;min-height:44px;flex-wrap:wrap}
        .cl-bar {background:var(--lp-acc);border-radius:8px;display:flex;align-items:center;justify-content:center;min-width:44px;padding:6px 10px}
        .cl-bar span {color:#04201b;font-size:11px;font-weight:700;white-space:nowrap;padding:0 4px}
        .cl-bar.waiting {background:transparent;border:1px dashed var(--lp-mut)}
        .cl-bar.waiting span {color:var(--lp-mut)}
        .cl-faq {display:grid;gap:12px;max-width:680px}
        .cl-faq details {padding:16px 20px}
        .cl-faq summary {cursor:pointer;font-weight:700;font-size:16px}
        .cl-faq details p {margin:10px 0 0;color:var(--lp-mut);font-size:15px}
        @media(min-width:900px){
          .campaign .campaign-hero{grid-template-columns:1.2fr 1fr;align-items:center;padding-top:56px}
          .campaign .campaign-cta{width:auto;min-width:260px}
          .cl-figures{grid-template-columns:1fr 1fr}
          .cl-paths{grid-template-columns:1fr 1fr}
          .cl-controls{grid-template-columns:repeat(2,1fr)}
          .cl-timeline{grid-template-columns:repeat(2,1fr)}
        }
      `}</style>
      <header className="lp-nav"><div className="lp-wrap campaign-header">
        <Link href="/" className="lp-logo"><Zap size={22} aria-hidden="true"/> TELEKTRO</Link>
        <Link href="/login">Entrar</Link>
      </div></header>
      <main>
        <section className="lp-wrap campaign-hero" aria-labelledby="campaign-title">
          <div>
            <span className="lp-eyebrow">Para síndicos e administradoras</span>
            <h1 id="campaign-title">Carregador de carro elétrico no condomínio</h1>
            <p className="lp-lead">Controle o acesso dos moradores, acompanhe o consumo de cada recarga em kWh e organize as recargas dentro do limite de potência definido para o local.</p>
            <p className="campaign-price">R$ 199<small>/mês</small></p>
            <p className="campaign-caption" style={{ margin: "-6px 0 18px" }}>Gestão até 5 moradores. Morador extra tem taxa adicional.</p>
            {cta("hero")}
            <p className="campaign-caption">Fale sobre seu projeto e peça uma demonstração.</p>
            <ul className="campaign-list">
              <li><Check size={18} aria-hidden="true"/><span>Controle de acesso por morador</span></li>
              <li><Check size={18} aria-hidden="true"/><span>Consumo em kWh por sessão</span></li>
              <li><Check size={18} aria-hidden="true"/><span>Limite de potência para recargas e fila automática</span></li>
              <li><Check size={18} aria-hidden="true"/><span>Gestão de carregadores e usuários</span></li>
            </ul>
          </div>
          {/* Existing owner-supplied artwork, not a customer photo or product screenshot. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="campaign-image" src="/showcase/condominio.webp" alt=""/>
        </section>

        <section className="lp-sec cl-compat" aria-label="Compatibilidade"><div className="lp-wrap">
          <div className="cl-compat-card">
            <div className="lp-ico"><Zap size={22} aria-hidden="true"/></div>
            <div>
              <h2>Controle com ou sem OCPP</h2>
              <p>Com OCPP 1.6J, o Telektro se comunica direto com o carregador compatível. Sem OCPP, o controle é feito por um disjuntor inteligente Wi-Fi compatível em cada circuito de recarga. Antes de contratar, confirme a compatibilidade do seu equipamento com a gente.</p>
            </div>
          </div>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-problema"><div className="lp-wrap">
          <h2 id="cl-problema">O desafio: a energia do prédio tem limite</h2>
          <p className="lp-sub">Um carro elétrico carregando consome como vários chuveiros ligados ao mesmo tempo. Quando dois ou três moradores carregam juntos no fim do dia, a soma pode passar do que a entrada do prédio aguenta - e a conta de demanda da concessionária dispara.</p>
          <DemandFigure/>
          <p className="cl-note">Valores ilustrativos. O limite real depende da entrada de energia e do projeto elétrico de cada condomínio.</p>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-caminhos"><div className="lp-wrap">
          <h2 id="cl-caminhos">Os dois caminhos da norma</h2>
          <p className="lp-sub">A NBR 17019, que trata de recarga de veículos elétricos em edificações, pede que cada ponto de recarga entre no cálculo da demanda do prédio. Na prática, restam dois caminhos:</p>
          <div className="cl-paths">
            <div className="lp-card">
              <div className="lp-ico"><Building2 size={22} aria-hidden="true"/></div>
              <h3>1. Ampliar a entrada de energia</h3>
              <p>Trocar cabos, proteções e às vezes o transformador. Resolve, mas envolve obra, aprovação na concessionária e um custo alto para o condomínio.</p>
            </div>
            <div className="lp-card">
              <div className="lp-ico"><Gauge size={22} aria-hidden="true"/></div>
              <h3>2. Controlar a recarga</h3>
              <p>Com um limite reservado para as recargas, o sistema organiza quais carros podem começar e coloca os demais na fila. O projetista avalia se a capacidade existente atende à instalação.</p>
            </div>
          </div>
          <p className="cl-note">O enquadramento exato na norma depende do projeto elétrico. Confirme com o projetista do condomínio.</p>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-controle"><div className="lp-wrap">
          <h2 id="cl-controle">Como o Telektro controla a carga</h2>
          <p className="lp-sub">O condomínio define o limite de potência das recargas. O morador pede a recarga pelo app e o Telektro verifica se há capacidade para liberar o início. O que muda é como o comando chega à vaga:</p>
          <div className="cl-paths" style={{ marginBottom: 16 }}>
            <div className="lp-card">
              <div className="lp-ico"><Zap size={22} aria-hidden="true"/></div>
              <h3>Com OCPP 1.6J</h3>
              <p>O pedido aguarda no Telektro. Quando há capacidade, o sistema envia o comando de início pelo protocolo. O limite individual de corrente depende do suporte do carregador.</p>
            </div>
            <div className="lp-card">
              <div className="lp-ico"><SlidersHorizontal size={22} aria-hidden="true"/></div>
              <h3>Sem OCPP</h3>
              <p>Um disjuntor inteligente Wi-Fi compatível por circuito mede tensão (V), corrente (A), potência (W) e energia (kWh). O circuito fica desligado enquanto o pedido aguarda. Quando chega a vez, o sistema liga o circuito, sem ajustar a corrente do carregador.</p>
            </div>
          </div>
          <div className="cl-controls">
            {controls.map((control) => (
              <div className="lp-card" key={control.title}>
                <div className="lp-ico"><control.icon size={22} aria-hidden="true"/></div>
                <h3>{control.title}</h3>
                <p>{control.text}</p>
              </div>
            ))}
          </div>
          <p className="cl-note"><strong>Em desenvolvimento:</strong> o ajuste dinâmico de corrente, em que vários carros carregam ao mesmo tempo com corrente reduzida. Hoje, o Telektro organiza os inícios com o limite do local e a fila automática.</p>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-noite"><div className="lp-wrap">
          <h2 id="cl-noite">Uma noite no condomínio, na prática</h2>
          <p className="lp-sub">Exemplo com 30 kW reservados para recarga e carros de 7 kW. Cada morador pede pelo app. Quem não cabe no limite aguarda a sua vez, sem precisar combinar horário.</p>
          <figure className="cl-illustration">
            {/* Illustrative artwork of a condo garage, not a real installation photo. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/showcase/condominio-garagem.webp" alt="Ilustração da garagem de um condomínio à noite com quatro carros elétricos carregando em carregadores de parede" loading="lazy"/>
          </figure>
          <div className="cl-timeline">
            <div className="lp-card cl-moment">
              <span className="cl-time">19h</span>
              <h3>Chega o primeiro carro</h3>
              <div className="cl-bars"><div className="cl-bar"><span>Carro 1 - 7 kW</span></div></div>
              <p>Um carro carregando na potência máxima. Total: 7 kW de 30 kW.</p>
            </div>
            <div className="lp-card cl-moment">
              <span className="cl-time">20h</span>
              <h3>Chega o segundo</h3>
              <div className="cl-bars"><div className="cl-bar"><span>Carro 1 - 7 kW</span></div><div className="cl-bar"><span>Carro 2 - 7 kW</span></div></div>
              <p>Os dois na potência máxima, ainda com folga. Total: 14 kW de 30 kW.</p>
            </div>
            <div className="lp-card cl-moment">
              <span className="cl-time">21h</span>
              <h3>O quinto carro entra na fila</h3>
              <div className="cl-bars"><div className="cl-bar"><span>4 carros × 7 kW</span></div><div className="cl-bar waiting"><span>Carro 5 em espera</span></div></div>
              <p>Quatro carros somam 28 kW. Os 2 kW restantes não bastam para mais uma recarga de 7 kW, então o quinto carro espera.</p>
            </div>
            <div className="lp-card cl-moment">
              <span className="cl-time">23h</span>
              <h3>Uma recarga termina</h3>
              <div className="cl-bars"><div className="cl-bar"><span>3 carros × 7 kW</span></div><div className="cl-bar"><span>Carro 5: 7 kW</span></div></div>
              <p>Quando um carro termina, o quinto ganha capacidade e é liberado automaticamente. O total volta a 28 kW.</p>
            </div>
          </div>
          <p className="cl-note">Valores ilustrativos. O limite real é definido no projeto elétrico do condomínio.</p>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-painel"><div className="lp-wrap">
          <h2 id="cl-painel">O que o condomínio acompanha</h2>
          <p className="lp-sub">Cada morador tem seu próprio carregador. O condomínio usa o Telektro para organizar o acesso e a energia, sem cobrar recarga pelo sistema.</p>
          <div className="cl-controls">
            <div className="lp-card">
              <div className="lp-ico"><Car size={22} aria-hidden="true"/></div>
              <h3>Sessões em andamento</h3>
              <p>Veja quem está carregando, em qual vaga e há quanto tempo, em tempo real.</p>
            </div>
            <div className="lp-card">
              <div className="lp-ico"><Gauge size={22} aria-hidden="true"/></div>
              <h3>Consumo em kWh</h3>
              <p>Histórico de consumo por vaga e por morador, para prestação de contas na assembleia.</p>
            </div>
            <div className="lp-card">
              <div className="lp-ico"><Check size={22} aria-hidden="true"/></div>
              <h3>Acesso pelo app</h3>
              <p>Cada morador vê e controla apenas o próprio carregador. Para usar a fila automática, o pedido de recarga deve ser feito pelo app.</p>
            </div>
            <div className="lp-card">
              <div className="lp-ico"><Building2 size={22} aria-hidden="true"/></div>
              <h3>Relatórios</h3>
              <p>Resumos de uso do período para a administração, sem planilha manual.</p>
            </div>
          </div>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-faq"><div className="lp-wrap">
          <h2 id="cl-faq">Perguntas frequentes</h2>
          <div className="cl-faq">
            <details className="lp-card"><summary>Precisa ampliar a entrada de energia do prédio?</summary><p>Depende da instalação. O controle limita as recargas ao limite de potência definido no projeto e coloca novos pedidos na fila quando não há capacidade. O responsável pelo projeto elétrico confirma se a entrada atual atende.</p></details>
            <details className="lp-card"><summary>O carregador está incluído?</summary><p>Não. O Telektro é o software de gestão. O carregador, o disjuntor inteligente quando necessário e a instalação elétrica não estão incluídos.</p></details>
            <details className="lp-card"><summary>E se a internet cair?</summary><p>Os comandos remotos e a liberação da fila dependem da conexão. O comportamento de uma recarga já em andamento varia conforme o equipamento e deve ser validado na instalação.</p></details>
            <details className="lp-card"><summary>Quem paga a energia de cada recarga?</summary><p>O Telektro não cobra a recarga pelo sistema. Ele registra o consumo em kWh de cada morador e de cada sessão, e o condomínio decide em assembleia como trata esse consumo.</p></details>
          </div>
        </div></section>

        <section className="lp-sec" aria-labelledby="cl-detalhes"><div className="lp-wrap"><div className="campaign-details">
          <h2 id="cl-detalhes">Vamos entender seu condomínio</h2>
          <p>Converse sobre o seu condomínio, quantas vagas terão recarga e o modelo dos carregadores. Confirmamos a compatibilidade e as condições do plano antes da contratação.</p>
          <p>O Telektro é o software de gestão. Carregador físico e instalação elétrica não estão incluídos. O controle precisa de internet e de um carregador compatível com OCPP 1.6J ou de um disjuntor inteligente Wi-Fi compatível por circuito. Na via sem OCPP, valide se o carregador inicia ao receber energia e siga as proteções do projeto elétrico.</p>
          <p>Mensalidade base. Limites e adicionais devem ser confirmados na proposta.</p>
          {cta("details")}<br/>
          <Link className="campaign-guide" href="/guias/carregador-carro-eletrico-condominio">Ver o guia de uso</Link>
        </div></div></section>

        <section className="lp-sec"><div className="lp-wrap" style={{ textAlign: "center" }}>
          <h2>Traga a recarga para o seu condomínio</h2>
          <p className="lp-sub" style={{ margin: "0 auto 24px" }}>Peça uma demonstração e veja o painel funcionando com um condomínio de exemplo.</p>
          {cta("final")}
        </div></section>
      </main>
      <footer className="lp-wrap campaign-footer">{COMPANY_NOTE}</footer>
    </div>
  );
}
