# Migrations do Supabase

Estes arquivos SQL ficam no projeto local e são versionados no GitHub. O painel do Supabase não sincroniza esta pasta automaticamente.

## Arquivos e estado atual

| Arquivo | Conteúdo | Estado no projeto `telektro` |
| --- | --- | --- |
| `202609280001_initial_multitenancy.sql` | Organizações, memberships e políticas de acesso | Aplicada |
| `202609280002_product_entities.sql` | Entidades e tabelas do produto | Aplicada |
| `202609280003_organization_onboarding.sql` | Função para criar organização e tornar o usuário proprietário | Aplicada em 2026-09-28 |
| `202609280004_charger_credentials.sql` | Índice OCPP e hash das credenciais dos carregadores | Aplicada |
| `202609280005_command_recovery.sql` | Recuperação/correlação de comandos OCPP após reinício | Aplicada |
| `202609280006_charger_profiles.sql` | Metadados de modelos, conectores e perfil técnico | Aplicada |
| `202609300007_remote_authorization_diagnostics.sql` | Autorizações RFID por hash, capabilities, diagnóstico e concorrência por conector | Aplicada pelo proprietário em 2026-09-30 |
| `202609300009_charger_archive_and_restore.sql` | Arquivamento seguro de carregadores e restauração por 30 dias | Aplicada pelo proprietário |
| `202609300010_rotate_charger_credentials.sql` | Rotação de credencial OCPP com auditoria do responsável | Pendente de aplicação pelo proprietário |
| `202610030020_eletroposto_prepago.sql` | Eletroposto pré-pago por QR (pontos, pagamentos, triggers de parada e liquidação) | Pendente de aplicação pelo proprietário |
| `202610180026_charger_claim.sql` | QR de provisionamento: token por carregador e RPCs de gerar/girar/desativar/previa/aceite (transferência de titularidade) | Pendente de aplicação |
| `202610200027_sessao_orfa_a.sql` / `_b.sql` | Fechamento automático de sessões órfãs (colunas de StopTransaction tardio + função `telektro_close_orphan_sessions`). Rodar A, depois B | Pendente de aplicação |
| `202610200028_repasses_registrados.sql` | Livro de repasses recebidos (`eletroposto_payouts`, só insere, só o dono registra) para separar "já pago" de "a repassar". Não move dinheiro | Pendente de aplicação |
| `202611150032_eletroposto_mp_oauth_split.sql` | OAuth Mercado Pago do dono, split automático e marcação de vendas diretas (`mp_collector_id`) | Pendente de aplicação |
| `202701020039_retomada_recarga.sql` | Retomada depois de queda: colunas de pausa/trecho na sessão, `telektro_session_end_wh`, `telektro_resume_session`, botões do cliente (`eletroposto_request_resume`, `eletroposto_end_hold`) e ajuste das funções de órfã/consumo/liquidação | Pendente de aplicação pelo proprietário |
| `202612050035_breakers.sql` | Disjuntores Wi-Fi sem OCPP (cadastro por carregador + trilha de eventos); o segredo do driver fica só em variável de ambiente do gateway | Pendente de aplicação |

## Aplicar uma migration manualmente

1. Abra o arquivo `.sql` novo que foi criado em `supabase/migrations`.
2. Copie todo o conteúdo e cole em uma consulta nova no SQL Editor do projeto Supabase correto.
3. Execute uma vez e confirme a mensagem de sucesso.

Não execute novamente arquivos marcados como aplicados. Migrations podem conter operações que falham ou alteram dados se repetidas.

Neste projeto, as migrations foram executadas pelo SQL Editor e a tabela de histórico do Supabase CLI ainda não existe. A migration 007 foi aplicada pelo proprietário no SQL Editor em 2026-09-30. Antes de passar a usar `supabase db push`, será necessário sincronizar o histórico para o CLI não tentar reaplicar os arquivos antigos.

- `202610030022_eletroposto_cartao.sql`: taxa por meio (Pix 5%, cartão 9%), colunas do cartão no pagamento e `eletroposto_create_payment(..., p_method)`. Rodar em 3 partes (colunas, função, permissões) antes do deploy do PR do cartão.
