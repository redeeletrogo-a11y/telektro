-- Modo do disjuntor Wi-Fi: CONTROLE (padrao) x COBRANCA por sessao.
-- Controle (billing_enabled = false): o rele fica ligado, o gateway so mede o consumo e
-- obedece ao liga/desliga manual do painel — caso tipico de condominio, onde o carregador
-- e do dono da vaga e nao ha cobranca.
-- Cobranca (billing_enabled = true): rele ligado sem sessao ativa e desligado pela
-- reconciliacao do gateway (reconcile_off), como antes.
-- Idempotente: pode rodar mais de uma vez.

begin;

alter table public.breakers add column if not exists billing_enabled boolean not null default false;

comment on column public.breakers.billing_enabled is 'false (padrao) = modo controle: rele fica ligado, gateway so mede; true = cobranca por sessao: rele ligado sem sessao ativa e desligado pela reconciliacao.';

commit;
