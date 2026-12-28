import type { Metadata } from "next";
import Link from "next/link";
import { GuiaShell } from "@/components/guia-shell";
import { SITE_URL, whatsappUrl } from "@/lib/site";

const TITLE = "Sistema de gestão para eletroposto";
const DESCRIPTION =
  "Software de gestão para eletroposto: conecta o carregador por OCPP 1.6J, mede o kWh de cada recarga, cobra por QR Code com Pix ou cartão e mostra sessões e receita no painel. Planos para casa, condomínio e eletroposto.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/sistema-de-gestao-para-eletroposto" },
  openGraph: { type: "article", locale: "pt_BR", url: "/sistema-de-gestao-para-eletroposto", title: `${TITLE} | Telektro`, description: DESCRIPTION },
};

const faq = [
  {
    q: "O que é um sistema de gestão para eletroposto?",
    a: "É o software que conversa com o carregador, mede a energia de cada recarga, libera e encerra as sessões e cuida da cobrança do motorista. No Telektro, isso inclui recarga por QR Code, pagamento por Pix ou cartão e um painel com sessões, consumo e receita.",
  },
  {
    q: "O Telektro funciona com qualquer carregador?",
    a: "Não. A conexão usa OCPP 1.6J e o carregador precisa permitir configurar a plataforma. Confirme o modelo e o firmware e faça um teste de conexão antes de contratar. Os recursos disponíveis dependem do equipamento.",
  },
  {
    q: "Quanto custa o sistema?",
    a: "O plano Residencial é grátis, cortesia da Telektro. O Condomínio custa R$ 199 por mês para até 5 carregadores, com R$ 19,90 por carregador extra. O Eletroposto não tem mensalidade: 8% do faturamento bruto das recargas. Taxas do gateway de pagamento não estão incluídas e os valores podem ser ajustados.",
  },
  {
    q: "O sistema inclui o carregador ou a instalação?",
    a: "Não. O Telektro é o software de gestão. Carregador, obra elétrica, projeto e manutenção do equipamento são contratados à parte. O ponto também precisa de internet no local.",
  },
  {
    q: "O motorista precisa instalar aplicativo para carregar?",
    a: "No eletroposto, não. O motorista aponta a câmera para o QR Code do ponto, abre a página de pagamento no celular, paga por Pix ou cartão e a recarga é liberada depois da confirmação.",
  },
  {
    q: "Dá para usar em condomínio e em casa com o mesmo sistema?",
    a: "Sim, com planos e configurações diferentes. Em casa, o morador controla a própria recarga. No condomínio, a administração acompanha carregadores, acesso dos moradores e consumo por usuário, com relatório para rateio.",
  },
];

const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/sistema-de-gestao-para-eletroposto`,
      url: `${SITE_URL}/sistema-de-gestao-para-eletroposto`,
      name: `${TITLE} | Telektro`,
      description: DESCRIPTION,
      inLanguage: "pt-BR",
      isPartOf: { "@id": `${SITE_URL}/#site` },
      about: { "@id": `${SITE_URL}/#software` },
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${SITE_URL}/sistema-de-gestao-para-eletroposto#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: TITLE, item: `${SITE_URL}/sistema-de-gestao-para-eletroposto` },
      ],
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/sistema-de-gestao-para-eletroposto#faq`,
      inLanguage: "pt-BR",
      mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
    },
  ],
};

export default function SistemaGestaoPage() {
  return (
    <GuiaShell>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
      <article className="lp-wrap gd">
        <div className="gd-crumb"><Link href="/">Início</Link> / Sistema de gestão para eletroposto</div>
        <h1>{TITLE}</h1>
        <p className="gd-meta">Atualizado em dezembro de 2026. Conteúdo informativo, não é aconselhamento jurídico ou técnico.</p>
        <div className="gd-body">
          <p className="lp-lead" style={{ maxWidth: "none" }}>
            Um eletroposto precisa de software para funcionar como negócio: é ele que conversa com o carregador, mede a energia de cada recarga, libera o carregamento depois do pagamento e mostra ao operador o que aconteceu no ponto. O Telektro é esse sistema, com recarga por QR Code, Pix ou cartão e painel de sessões e receita.
          </p>

          <h2>O que o sistema de gestão faz</h2>
          <p>As funções abaixo são as que sustentam a operação de um ponto de recarga no dia a dia:</p>
          <ul>
            <li>Conecta o carregador à plataforma por OCPP 1.6J e mostra se ele está online.</li>
            <li>Inicia e encerra a recarga, com o motorista controlando pelo celular.</li>
            <li>Mede o kWh de cada sessão a partir das leituras enviadas pelo carregador.</li>
            <li>Cobra pela recarga: no eletroposto, o motorista paga por QR Code, com Pix ou cartão, sem instalar aplicativo.</li>
            <li>Registra sessões, consumo e receita em um painel, para conferir o repasse e o custo da energia.</li>
            <li>Controla o acesso de moradores no condomínio e o consumo de cada um, com relatório para rateio.</li>
            <li>Isola os dados de cada cliente: uma empresa não vê a operação da outra.</li>
          </ul>

          <h2>Serve para casa, condomínio e eletroposto</h2>
          <p>O mesmo sistema atende operações diferentes, com planos diferentes:</p>
          <div style={{ overflowX: "auto", margin: "8px 0 18px" }}><table style={{ width: "100%", minWidth: 560, borderCollapse: "collapse", fontSize: 15, tableLayout: "fixed" }}>
            <caption style={{ captionSide: "top", textAlign: "left", color: "var(--lp-mut)", fontSize: 13, padding: "0 0 8px" }}>Planos publicados no site da Telektro em dezembro de 2026</caption>
            <thead>
              <tr>{["Operação","O que o plano cobre","Preço publicado"].map((h) => <th key={h} style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", background: "#0e1a21", fontSize: 14, color: "#cfdde1" }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Residencial</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Uma casa: iniciar, parar e acompanhar a recarga pelo celular, com histórico e kWh por sessão.</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Grátis, cortesia da Telektro</td>
              </tr>
              <tr>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Condomínio</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Vários carregadores e moradores em um painel, controle de acesso por morador e consumo em kWh por usuário.</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>R$ 199/mês até 5 carregadores; carregador extra R$ 19,90/mês</td>
              </tr>
              <tr>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Eletroposto</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>Recarga pública por QR Code, pagamento por Pix ou cartão e relatórios de sessões e receita.</td>
                <td style={{ border: "1px solid #1d2f38", padding: "10px 12px", textAlign: "left", verticalAlign: "top", color: "#cfdde1", whiteSpace: "normal", overflowWrap: "anywhere" }}>8% do faturamento bruto das recargas, sem mensalidade</td>
              </tr>
            </tbody>
          </table></div>
          <p>Taxas do gateway de pagamento não estão incluídas. Valores e percentuais podem ser ajustados; confirme a proposta antes de contratar.</p>

          <h2>Compatibilidade: OCPP 1.6J e internet no local</h2>
          <p>O Telektro usa OCPP 1.6J, o protocolo aberto que liga o carregador à plataforma. O carregador precisa permitir configurar o endereço e as credenciais da plataforma, e o local precisa de internet estável.</p>
          <p>Antes de contratar, confirme o modelo e o firmware do equipamento e faça um teste de conexão. Nem todo recurso existe em todo carregador: o que o equipamento não envia, o software não mostra. O guia de <Link href="/guias/ocpp-1-6j-compatibilidade-carregador">OCPP 1.6J e compatibilidade</Link> explica o que checar.</p>

          <h2>O que o software não inclui</h2>
          <p>O Telektro é o software de gestão, não o equipamento. Carregador, projeto elétrico, obra, adequação da entrada de energia e manutenção do carregador são contratados à parte, com um eletricista ou integrador. O sistema também não vende energia: o preço ao motorista é definido pelo operador do ponto.</p>

          <h2>Como avaliar um sistema de gestão</h2>
          <p>Se você está comparando plataformas, estas perguntas separam o que muda a operação do que é só apresentação:</p>
          <ul>
            <li>O carregador que você tem ou vai comprar é compatível de fato? Peça teste, não só a lista de modelos.</li>
            <li>A energia é medida por sessão, com leitura do próprio carregador? Sem isso não há cobrança justa.</li>
            <li>Como o motorista paga e em quanto tempo o dinheiro cai na sua conta?</li>
            <li>Quais taxas existem: plataforma, meio de pagamento, repasse?</li>
            <li>Quem atende quando um carregador fica offline, e por qual canal?</li>
            <li>O painel mostra sessão por sessão, com kWh, valor e status?</li>
            <li>Se você tem mais de um ponto ou cliente, os dados ficam separados?</li>
          </ul>

          <h2>Quanto custa operar e quanto cobrar do motorista</h2>
          <p>Duas contas definem a viabilidade do ponto: o custo de montar e o preço de vender a recarga. Os dois guias abaixo mostram a estrutura de cada uma:</p>
          <ul>
            <li><Link href="/guias/quanto-custa-abrir-eletroposto">Quanto custa abrir um eletroposto</Link>: equipamento, obra, adequação na distribuidora e o que compõe o investimento.</li>
            <li><Link href="/guias/como-cobrar-recarga-carro-eletrico">Como cobrar pela recarga</Link>: formas de cobrança, referências de preço por kWh, taxas e margem.</li>
          </ul>

          <div className="gd-cta">
            <p>Quer ver o Telektro funcionando com o seu carregador? Fale com a gente e combine um teste de conexão.</p>
            <a className="lp-btn primary" href={whatsappUrl("Olá! Vi o site e quero saber sobre o sistema de gestão para eletroposto.")} target="_blank" rel="noopener noreferrer">Falar no WhatsApp</a>
          </div>

          <h2>Perguntas frequentes</h2>
        </div>
        <div className="lp-faq" style={{ maxWidth: "70ch" }}>{faq.map((f) => <details key={f.q}><summary>{f.q}</summary><p>{f.a}</p></details>)}</div>
        <nav className="gd-related" aria-label="Outros guias">
          <h2>Guias relacionados</h2>
          <ul>
            <li><Link href="/guias/como-montar-eletroposto">Como montar e gerir um eletroposto</Link></li>
            <li><Link href="/guias/quanto-custa-abrir-eletroposto">Quanto custa abrir um eletroposto</Link></li>
            <li><Link href="/guias/como-cobrar-recarga-carro-eletrico">Como cobrar pela recarga de carro elétrico</Link></li>
            <li><Link href="/guias/carregador-carro-eletrico-condominio">Carregador de carro elétrico em condomínio</Link></li>
          </ul>
        </nav>
      </article>
    </GuiaShell>
  );
}
