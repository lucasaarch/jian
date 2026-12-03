# Jian Cloud — control plane (design)

Data: 2026-12-01 · Status: rascunho para aprovação

## 1. Intenção

Jian é um gateway de agentes de IA (repo `lucasaarch/jian`, checkout local em `../Jian/jian`), hoje
usado de duas formas: o app desktop com gateway local, e o gateway self-hosted. **Jian Cloud** é a
alternativa simples ao self-hosted: a pessoa cria uma conta e passa a ter um workspace num gateway
hospedado por nós, sem manter servidor.

Este repositório (`jian-cloud`) é **só o control plane** dessa oferta. Ele não tem painel do
gateway: conversa com agentes acontece no app Jian (desktop/web), não aqui. Aqui a pessoa gerencia
o que está em volta: conta, workspaces, membros, assinatura e análise de uso.

Ele é em Rust (Laravel for Rust) para importar as crates do Jian direto. O próprio Jian já foi
desenhado para isso: o `//!` de `jian-auth` diz que "o backend da Cloud (outro repositório) importa
esta crate e `jian-store` e chama as mesmas funções, então uma pessoa é o mesmo registro num gateway
self-hosted e na Cloud".

## 2. Decisões já tomadas (pelo dono)

1. **Control plane puro.** Nenhuma tela do gateway (chat, agentes, memórias) neste app.
2. **Gateway compartilhado multi-tenant.** Instâncias de `bins/jian-server` com `--no-default-features
   --features cloud` (capability `multi-tenant`) servem todos os clientes. Um workspace é um tenant
   (`platform.tenants`, um schema Postgres por tenant).
3. **BYOK por padrão.** O cliente pluga a própria chave/login de provedor de modelo; a Cloud não
   revende tokens. **Créditos de modelo opcionais virão depois** — o desenho não pode impedir isso,
   mas eles não fazem parte da v1.
4. **Cobrança por plano de workspace**, não por assento. Membros não mudam a fatura.
5. **Stripe** para pagamento. Público global, preços em USD.
6. **Uma casa por conta.** Sem conta, o app desktop roda o gateway local, como hoje. Com conta, a
   casa passa a ser a Cloud: o app vira cliente do gateway da Cloud e o computador vira uma
   *machine* do workspace (Jian Remote), para os agentes continuarem usando arquivos, shell e tela
   locais. Ao entrar pela primeira vez, os dados locais sobem **uma única vez** (importação), sem
   sincronização contínua — agendamentos, canais e webhooks rodam num lugar só.
7. **Multi-user fica, sem limite de membros.** Cada conta ganha um workspace pessoal; qualquer
   workspace, em qualquer plano, convida quantas pessoas quiser. O que custa é máquina, não gente.
   Não há plano Team no horizonte.
8. **Abordagem A de integração:** o jian-cloud conecta no **mesmo Postgres do gateway** e usa
   `jian-store` e `jian-auth` direto. Ver §5.
9. **Nada é publicado antes do fluxo do app estar pronto.** Control plane, gateway da Cloud e o
   app entrando na Cloud (§9) sobem juntos.
10. **Planos:** Free e Pro, cobrança mensal ou anual, **sem trial**.
    - **Free:** zero minutos de máquina na nuvem. O agente existe na Cloud e tudo o que não precisa
      de máquina funciona (agendamentos, MCPs, canais, memórias, chamadas de modelo). Para
      programar ou rodar comandos, só na máquina da própria pessoa conectada pelo Jian Remote,
      nunca na nuvem.
    - **Pro:** minutos de máquina na nuvem (números e preço em aberto, §11).
    - Sem limite de workspaces Free por conta: com zero máquina, um Free a mais não custa nada
      relevante.
11. **O trabalho upstream no Jian faz parte deste plano** (`../Jian/jian`, funções novas em
    `jian-store`/`jian-auth` e o ajuste de §7.6), porque o jian-cloud precisa dessas crates
    funcionando para importá-las.

## 3. Objetivos, não-objetivos, anti-objetivos

**Objetivos (v1)**
- Cadastro self-service que cria conta + workspace pessoal + primeiro admin, de uma vez.
- Entrar no control plane com a mesma conta do Jian (GitHub ou link por e-mail).
- Gerenciar workspaces: criar, renomear, listar os da conta, trocar entre eles.
- Gerenciar membros: convidar, listar, mudar papel (admin/member), desativar.
- Assinatura: escolher/mudar plano, pagar, ver faturas, cancelar — via Stripe.
- Plano vira limite: o plano ativo de um workspace é escrito em `platform.tenant_quotas`, e só o
  control plane escreve ali.
- Análise de uso: consumo do mês contra os limites do plano, e uso de modelo (tokens e custo
  estimado a preço de tabela) por dia, para o cliente acompanhar o gasto no provedor dele.
- O lado do control plane do fluxo "app Jian entra na Cloud" (§9): a rota `/connect` que
  autentica, deixa escolher o workspace e entrega ao app uma sessão do gateway.

**Não-objetivos (deste plano)**
- Painel do gateway ou qualquer interação com agentes.
- Créditos de modelo / revenda de tokens.
- Plano Team ou cobrança por membro.
- O lado do app desktop do fluxo de §9 e a importação única dos dados locais: é outro projeto, no
  repositório do Jian, desenhado em seguida. Como nada é publicado antes, os dois precisam estar
  prontos para o lançamento, mas são planejados separados.
- Sincronização contínua entre gateway local e Cloud.
- Roteamento de borda dos clientes para a réplica certa do gateway ("M6" em `jian-server`): é
  infraestrutura do gateway, não do control plane.
- Backoffice interno para a equipe (ver §8).

**Anti-objetivos (falha mesmo que "funcione")**
- O control plane virar uma segunda fonte de verdade de identidade ou membros. Não existe "usuário
  da Cloud" ligado a "usuário do gateway": é o mesmo registro em `platform.accounts`.
- Um tenant conseguir alterar os próprios limites.
- Estado de cobrança e limites divergirem em silêncio (pagou e continua no Free, ou cancelou e
  continua no Pro sem ninguém saber).
- Qualquer rota deixar o tenant A ver ou mudar algo do tenant B.

## 4. Restrições

- **Convenções deste repo:** `AGENTS.md` (handlers CRUD enxutos, sub-recurso quando o verbo não
  cabe, model + factory + policy no mesmo arquivo, testes de feature HTTP). Consultar os docs da
  versão instalada de `laravel-rust` (0.1.4) antes de usar qualquer API do framework.
- **Regras das crates do Jian** (`../Jian/jian/crates/AGENTS.md`): biblioteca nunca lê ambiente
  (o jian-cloud monta as structs de config e passa); segredos só pelo vault, nunca em log ou
  `{:?}`; query de tenant sempre via `Database::begin(&TenantCtx)`.
- **Versão amarrada.** `jian-store` recusa abrir um tenant cujo schema está atrás ou à frente da
  versão que ele conhece (`SchemaBehind`/`SchemaAhead`). O jian-cloud tem de usar exatamente a
  mesma revisão do Jian que o gateway em produção. As crates entram como dependência git com `rev`
  fixo (`github.com/lucasaarch/jian`); em dev pode-se sobrepor com `[patch]` apontando para
  `../Jian/jian`. Subir a revisão é um passo do deploy dos dois juntos.
- **Compatibilidade de dependências:** ambos usam `sqlx 0.9.1`, Rust edition 2024. `jian-store`
  hoje sempre compila `postgresql_embedded` com `bundled` (baixa o binário do Postgres no build,
  pinado por `POSTGRESQL_VERSION` no `.cargo/config.toml` do Jian e precisando de `GITHUB_TOKEN`).
  O jian-cloud nunca usa o Postgres embutido (`DatabaseSource::External`).
- **Postgres 18.** O gateway é desenvolvido contra Postgres 18 (`POSTGRESQL_VERSION = 18.7.0`). O
  `compose.yaml` local do jian-cloud hoje sobe 17 e deve passar para 18.
- **Texto do produto em inglês**, como no Jian (público global). Decisão minha, ver §10.

## 5. Abordagens consideradas

| | Como | A favor | Contra |
|---|---|---|---|
| **A (escolhida)** | Mesmo Postgres do gateway; jian-cloud usa `jian-store`/`jian-auth`; tabelas próprias num schema `cloud` | Uma fonte de verdade; sem sincronizar dois bancos; reaproveita código com testes de isolamento; é o desenho previsto pelo Jian | Deploy amarrado à revisão do gateway |
| B | Banco separado; gateway expõe API administrativa interna | Deploys independentes, contrato explícito | API não existe; identidade duplicada (contra "uma casa por conta"); passos distribuídos que falham pela metade; quase não usa as crates |
| C | Banco separado + segunda conexão para o do gateway | — | Mesma amarração do A, sem a transação única |

Escolhida **A**, pelo dono.

## 6. Arquitetura

```text
 navegador ──► jian-cloud (Laravel for Rust + Inertia/React)
                 │  schema `cloud`  (tabelas do control plane)
                 │  jian-store / jian-auth  ──►  schema `platform` + schemas de tenant
                 │                                        ▲
 Stripe ──webhook──►                                       │ mesmo Postgres
                                         gateway `jian --features cloud` (N réplicas)
                 Redis: sessão, cache e fila do jian-cloud
```

- **Um Postgres, dois donos de schema.** O gateway é dono de `platform` e dos schemas de tenant (e
  roda as migrations deles ao subir, sob lock). O jian-cloud é dono só do schema `cloud`, com as
  migrations do Laravel (`database/migrations`). A conexão do Laravel usa `SET search_path TO
  cloud` (suportado: `ConnectionConfig::postgres(..).initialize(..)`, docs `database.md`), então as
  tabelas do framework (migrations, users etc.) vivem em `cloud`.
- **O jian-cloud não roda migrations do gateway.** Ao subir, abre `jian_store::Database` com
  `DatabaseSource::External` e confere que `platform` está na versão da revisão pinada; se não
  estiver, não sobe (falha alto em vez de escrever em schema errado). Criar tenant
  (`create_tenant`) aplica as migrations de tenant da mesma revisão — por isso a amarração.
- **Sessão, cache e fila em Redis** (já configurado: `SESSION_DRIVER`/`CACHE_STORE`/
  `QUEUE_CONNECTION=redis`).

### Tabelas do schema `cloud` (esboço; nomes finais são do builder)

- `workspaces` — 1:1 com `platform.tenants`: `tenant_id` (PK/FK), `name`, `slug` (para URLs),
  `created_by` (account id), `created_at`. Existe porque `platform.tenants` só tem `id` e
  `created_at`.
- `billing_customers` — `tenant_id` → `stripe_customer_id`. O cliente Stripe é do **workspace**,
  não da pessoa (quem paga é o workspace; um admin novo herda a cobrança).
- `subscriptions` — `tenant_id`, `stripe_subscription_id`, `plan`, `status` (enum espelhando os
  estados do Stripe que importam), `current_period_end`, `cancel_at_period_end`, `updated_at`.
- `stripe_events` — `event_id` (PK), `type`, `received_at`, `processed_at`, `error`. Garante
  idempotência e auditoria do webhook.
- `plans` — **no código, não no banco** (decisão minha): uma enum `Plan` com os limites de cada um
  (`max_concurrent_runs`, `disk_bytes`, `machine_minutes`) e o `price_id` do Stripe vindo de config.
  `monthly_tokens` fica `NULL` (sem limite) por causa do BYOK; quando créditos existirem, entra
  aqui.

## 7. Fluxos

### 7.1 Cadastro e login

Política da Cloud: `AuthPolicy::cloud()` — só GitHub e link por e-mail, sem senha.

- **Cadastro com GitHub:** OAuth → se a conta GitHub/e-mail já existe, é login; senão: cria
  account (+ credential `github`), cria tenant, grava os limites do Free em `tenant_quotas`, cria
  `cloud.workspaces` com nome "<Nome>'s workspace" e adiciona como primeiro admin
  (`jian_store::Database::add_first_admin` com `password_hash: None`). Termina logado no control
  plane.
- **Não é uma transação única** (decisão minha, após a revisão): `create_tenant` e
  `add_first_admin` fecham cada um a própria transação, e `create_tenant` segura o lock de
  migrations que o gateway também usa. São passos **idempotentes, nessa ordem**, com os limites
  gravados logo depois do tenant — tenant sem linha em `tenant_quotas` é ilimitado. Uma falha no
  meio é retomada no próximo login da mesma pessoa e, no pior caso, pela reconciliação diária
  (§7.4), que também acha tenants sem workspace ou sem limites.
- Quem entra por convite também ganha um workspace pessoal (Free), para valer a regra de "toda
  conta tem pelo menos um".
- **Cadastro por e-mail:** pede e-mail + nome → manda link de verificação → ao abrir, mesma
  criação acima, credential `email_link`.
- **Login:** GitHub ou link por e-mail. A sessão do **control plane** é uma sessão web do Laravel
  (cookie, Redis), por conta — não um token `js_` do gateway, que abre um único tenant.
- **Quem faz a autenticação do control plane é o Laravel** (pedido do dono: usar tudo o que o
  framework já resolve). O jian-cloud não usa os fluxos de login do `jian-auth`, que são por
  tenant e terminam abrindo uma sessão do gateway:
  - **GitHub:** `laravel::auth::social` (docs `social-login.md`) faz o redirect OAuth, a
    verificação de `state` e a leitura do perfil (id GitHub, nome, e-mail verificado).
  - **Link por e-mail:** `url::temporary_signed_route` (docs `urls.md`) gera o link assinado e com
    validade, enviado pelo mail/notificações do Laravel (Resend). A rota valida a assinatura e faz
    login.
  - **Sessão:** session guard do Laravel (`auth.login(&user)`), em Redis. Rate limit de pedidos de
    link e de callbacks via `rate-limiting` do Laravel.
- **Mas a identidade continua sendo `platform.accounts`.** Ao autenticar, o handler acha ou cria a
  conta em `platform.accounts` e grava a credencial em `platform.credentials` (`kind = github`,
  `subject` = id do usuário no GitHub; ou `kind = email_link`) via `jian-store`. Assim o gateway
  reconhece a mesma pessoa quando ela entrar pelo app Jian. Procurar sempre pelo id do provedor
  primeiro, nunca só pelo e-mail (mesma regra dos docs de social login e do `jian-auth`).
- **Modelo `User` do Laravel = linha fina em `cloud.users`**, só para o `Authenticatable`: `id`,
  `account_id` (único, = `platform.accounts.id`), `password` nulo, `remember_token`, timestamps.
  Nome e e-mail são lidos de `platform.accounts`, não copiados. Conta desativada (`disabled_at`)
  não entra: checado no login e num middleware.

**Lacunas no Jian (trabalho upstream, bem menor agora):** o `jian-store` precisa expor o que o
control plane grava e hoje só é feito por dentro dos fluxos do `jian-auth`: criar conta com
credencial sem senha (`github`/`email_link`), achar conta por credencial, e adicionar membro sem
senha (`add_first_admin`/`add_member` no nível do store já aceitam `password_hash: None`; o builder
confirma o que mais falta). Convites continuam em `platform.invites` como fonte única; o aceite
acontece no control plane (link assinado + login do Laravel) e grava o membro via `jian-store`.
O que faltar vai para o repositório do Jian, seguindo as regras dele (incluindo testes de
isolamento); o jian-cloud não escreve SQL cru nas tabelas de `platform`.

### 7.2 Workspaces

- Toda conta tem pelo menos um workspace (o pessoal, criado no cadastro).
- Criar outro workspace: novo tenant, a pessoa como primeiro admin, plano Free.
- Renomear: só `cloud.workspaces.name`.
- O workspace atual do control plane fica na URL (`/w/{slug}/...`); toda rota de workspace confere
  que a conta é membro ativo daquele tenant e, para ações de admin, que o papel é `admin`. Essa
  checagem é a isolação: um teste por rota roda como A contra o workspace de B e mostra 404/403 sem
  efeito.
- Excluir workspace: fora da v1 self-service (ver §10).

### 7.3 Membros

Lê e escreve `platform.members`/`platform.invites` via `jian-store`/`jian-auth` (após as lacunas
de §7.1). Admin convida por e-mail (o control plane manda o e-mail com o próprio mailer — Resend
já previsto no `.env`), reenvia, revoga, muda papel, desativa. Não pode desativar o último admin.
Membro comum vê a lista, não altera. Membros não afetam cobrança.

### 7.4 Assinatura (Stripe)

- **Pagamento e gestão no Stripe**, não em telas nossas (decisão minha): mudar de plano/assinar via
  **Stripe Checkout**; cartão, faturas e cancelamento via **Stripe Customer Portal**.
- **Webhook** (`/stripe/webhook`): verifica assinatura, grava em `cloud.stripe_events` (ignora
  repetido), responde 200 e enfileira um job. O job busca o estado atual da assinatura no Stripe
  (não confia na ordem dos eventos), atualiza `cloud.subscriptions` e chama
  `jian_store::Database::set_quotas` com os limites do plano efetivo. Mesmo evento duas vezes =
  mesmo resultado.
- **Plano efetivo** = o da assinatura se `active`/`trialing`; em `past_due`, mantém o plano até o
  Stripe desistir (dunning do Stripe); em `canceled`/`unpaid`, volta ao Free. Cancelamento no fim
  do período mantém o plano até `current_period_end`.
- **Reconciliação:** um job agendado diário compara assinatura × `tenant_quotas` de todos os
  workspaces e corrige/avisa divergências (anti-objetivo de divergência silenciosa).
- Workspace sem assinatura = Free, e Free também tem linha em `tenant_quotas` (com
  `machine_minutes = 0`).
- Cada plano pago tem dois preços no Stripe, mensal e anual (`price_id`s em config). Sem trial.
- Imposto (Stripe Tax ou não) está em aberto (§11). O desenho só precisa deixar o Checkout pronto
  para ligar `automatic_tax` e coletar endereço/tax ID do cliente por config.

### 7.6 Free sem máquina na nuvem (ajuste upstream)

Pelo que li em `jian-runtime` (`tool.rs`, `run/calls.rs`) e `jian-store/src/quotas.rs`, o tempo de
máquina é contado quando um run acorda **qualquer** máquina pelo executor, e
`check_machine_quota` barra toda ferramenta com `needs_machine` (ex.: as de código) quando a cota
acaba. Com `machine_minutes = 0`, o Free ficaria sem ferramentas de código **também na máquina da
própria pessoa**, o que contradiz a decisão 10. O ajuste upstream: só a máquina da nuvem
(`PlaceKind::Cloud`, a do gateway) conta minutos e é barrada pela cota; máquina conectada pelo
Jian Remote (`PlaceKind::Connected`) nunca conta. O builder confirma isso no código antes de
mudar, com teste.

### 7.5 Análise de uso

Uma página por workspace, para membros:
- **Este mês × limite do plano:** runs simultâneas, disco, minutos de máquina
  (`jian_store::Database::quota_usage`, `disk_bytes`, `machine_ms_this_month`).
- **Uso de modelo por dia:** tokens e custo estimado a preço de tabela
  (`token_usage.cost_microusd`; `usage_by_day`), com aviso claro de que é estimativa e que a
  cobrança real é do provedor do cliente (BYOK).
- Leituras de tenant sempre via `TenantCtx` do workspace autorizado.
- Recortes por agente/modelo/membro: decisão do builder conforme o que `jian-store` expõe; o que
  faltar vira função nova upstream, não SQL cru no jian-cloud.

## 8. Telas e o que o Laravel resolve

Pedido do dono: o painel é **Inertia + React dentro deste app**, sem frontend à parte, e tudo o que
o Laravel for Rust já resolve é usado dele em vez de construído:

| Necessidade | Do Laravel |
|---|---|
| Páginas e formulários | Inertia v3 + React + TypeScript + Tailwind (`resources/js/pages`), shared props com a conta e os workspaces dela |
| Login GitHub | `auth::social` |
| Link por e-mail, convites, links de ação | URLs assinadas temporárias + mail/notificações |
| Sessão, CSRF, cookies | session guard, CSRF e cookies do framework |
| Quem pode o quê | `#[policy]` (membro do workspace, admin) |
| Entrada | `Valid<T>` / `Query<T>` |
| Webhook do Stripe e e-mails | filas (Redis) |
| Reconciliação diária | agendamento |
| Chamadas ao Stripe | HTTP client do framework (não há "Cashier" no Laravel for Rust) |
| Limites de abuso | rate limiting |
| Testes | `#[laravel::test]` com fakes de mail/fila/HTTP |

O que **não** é do Laravel: identidade, membros, limites e uso, que são do Jian (via `jian-store`).

```text
/login                      GitHub · ou e-mail → "te mandamos um link"
/signup                     idem, com nome
/w/{slug}                   Visão geral: plano, uso do mês (barras), "Abrir no Jian" (placeholder)
/w/{slug}/members           Lista · Convidar · papéis · pendentes
/w/{slug}/billing           Plano atual, comparar planos, "Gerenciar no Stripe"
/w/{slug}/usage             Uso × limites · gráfico diário de tokens/custo
/w/{slug}/settings          Nome do workspace
/account                    Nome, e-mail, GitHub ligado, sair
seletor de workspace no topo: workspaces da conta + "Novo workspace"
```

Backoffice para a equipe: fora da v1. Suporte usa o dashboard do Stripe e consultas no banco.

## 9. O app Jian entrando na Cloud

O passo 1 (o lado do control plane) entra neste plano. Os passos 2 a 4 são do app e do gateway, no
repositório do Jian, num projeto desenhado em seguida — e o lançamento espera os dois.

1. **Entrar pelo app (neste plano):** o app desktop abre o navegador em `/connect` do control plane (com um
   `state` e um retorno: deep link `jian://` ou loopback). A pessoa faz login, escolhe o workspace,
   e o control plane emite, via `jian-auth`, uma sessão `js_` daquele tenant e devolve ao app junto
   com a URL pública do gateway. O app passa a falar com o gateway da Cloud com esse token.
2. **Este computador vira machine:** o app registra o computador como machine do workspace (token
   `jrm_`, emitido pelo gateway) e roda o Jian Remote, para os agentes usarem arquivos, shell e
   tela locais.
3. **Importação única:** na primeira entrada, o app oferece subir os dados do gateway local
   (agentes, conversas, memórias, skills, segredos re-criptografados) para o workspace. O
   `jian-import` hoje importa o Jian antigo para um self-hosted e diz explicitamente que não tem
   caminho para a Cloud; esse caminho é trabalho upstream. O control plane só precisa registrar
   que a importação aconteceu (`platform.imports` já existe para isso).
4. **Depois disso, o gateway local daquele app para de executar** coisas com efeito externo
   (agendamentos, canais) — uma casa por conta.

## 10. Decisões minhas para revisar

- Planos definidos em código (enum), preços via `price_id` em config.
- Cliente Stripe por workspace, não por pessoa.
- Checkout + Customer Portal do Stripe em vez de telas de pagamento próprias.
- `past_due` mantém o plano durante o dunning do Stripe; `canceled`/`unpaid` → Free.
- Job diário de reconciliação assinatura × limites.
- Sessão do control plane é sessão web do Laravel por conta, separada dos tokens do gateway.
- `cloud.users` como linha fina ligada a `platform.accounts`, só para o guard do Laravel.
- Stripe chamado pelo HTTP client do framework, sem SDK de terceiros.
- Workspace na URL por `slug`.
- Exclusão de workspace fora do self-service na v1.
- Sem backoffice interno na v1.
- Texto do produto em inglês.
- Postgres local passa para 18.
- Cadastro em passos idempotentes + reconciliação, não transação única.
- Quem entra por convite também ganha workspace pessoal.

## 11. Em aberto (não bloqueia o plano)

- **Números do Pro:** minutos de máquina na nuvem, runs simultâneas, disco, preço mensal e anual.
  Ficam em config; o código não depende dos valores.
- **Disco do Free:** sem limite ou um teto alto de segurança.
- **Imposto:** usar Stripe Tax e em quais países registrar, ou outra saída (ex.: merchant of
  record). Depende de contador e da conta Stripe com CNPJ; ver a conversa de 2026-12-02.
- **Conta Stripe com CNPJ cobrando em USD:** confirmar com a Stripe as moedas e restrições de uma
  conta brasileira antes do lançamento.
