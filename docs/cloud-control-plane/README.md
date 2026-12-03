# Fronteiras do gateway, relay e túnel do celular: como continuar

Esta pasta é o pacote de passagem do trabalho do Jian v2. Até 2 dez 2026 ele rodou na máquina do dono, e agora segue na nuvem, sobre a branch `core-rust`. Cada tarefa tem uma issue no Linear, no projeto **Jian v2: relay, celular e Cloud**.

**A fonte de verdade é o código da `core-rust`.** Quando o plano, a spec ou uma issue divergirem do código, vale o código. Nada do que já existe pode ser perdido nem revertido.

| Arquivo | O que é |
|---|---|
| `spec.md` | A spec aprovada: G1 fronteiras, G2 layout, G3 modo relay, G4 serviço relay, G5 túnel do celular. É a autoridade. |
| `plan.md` | O plano por tarefa (`### Task Gx.y`), com as mudanças do dono no fim. Uma tarefa = uma seção. |
| `rules.md` | As regras que valem para toda tarefa e toda revisão: gate, migrações, valores fixos e **nenhum vazamento de provider**. |
| `rulings.md` | O ledger com as decisões R1–R60 e o histórico de cada tarefa. Quando o plano e o ledger divergem, vale o ledger, que é mais novo. |
| `jian-cloud/` | A spec e o plano do control plane (repo jian-cloud): tarefas R1, V1 e B12. Ficam aqui só como referência. |

## Estado em 2 dez 2026

**Já na `core-rust`:**
- **C1–C3:** fim do multiusuário.
- **T1:** Rust 1.99.1.
- **P1:** o celular passa a ser cliente.
- **G1.1–G1.10**, **G2.1–G2.5**, **G3.1** (o contrato do relay em `jian_protocol::relay`) e **G4.1** (o esqueleto do `jian-relay`).
- As novidades de desktop da antiga `core-rust` (MCP, Plugins, grupos de conversa, renomear conversa, `make stories`), portadas para a arquitetura nova no merge `8338b24b`.

**Falta re-revisar:** as rodadas de correção da G2.5 e da G4.1 entraram sem re-revisão (LUC-125). A G4.1 mudou o trait aprovado:
- `Provider::challenge` saiu, e o desafio volta como `WebhookOutcome::Reply` só depois da verificação;
- entrou `WebhookOutcome::Unbind`;
- entraram `RelayError::Corrupt` e `RelayConfig.max_connections`.

## Ordem (decisões R55 e R59: o relay real vem primeiro, sem relay falso)

1. Re-revisão da G2.5 e da G4.1, apagar o v1 (`apps/desktop-tauri` vira `apps/jian`) e o perfil de testes lentos só no CI.
2. **G4.2, G4.3 e G4.4 em paralelo.** Os adaptadores implementam `jian_relay::Provider` dentro dos crates do provider, atrás de uma feature `relay`. O `jian-relay` nunca nomeia provider.
3. **G4.5:** o `/v1/link`, com entrega e ack.
4. **G3.3:** o cliente de relay do gateway, testado contra o relay **real** rodando no mesmo processo (testes em `bins/jian-server/tests`). A G3.2 (relay falso) e a G4.6 foram canceladas.
5. **G3.4, G3.5 e G3.6 em paralelo:** GitHub, Linear e o canal Slack em modo relay. Chaves e secrets saem do gateway.
6. **G3.7** (varredura do que sobrou e edições) e **G4.7** (o binário `jian-relay`: TLS com ring, papel de banco próprio e dono do schema `relay`).
7. **G5.1 a G5.5:** o túnel do celular (`jian-tunnel` com Noise, o splice no relay, o pareamento, as sessões e o teste de ponta a ponta).
8. A suíte completa e a revisão final da branch inteira. Entram nela os itens menores adiados (ver `rulings.md`), os alvos que só compilam com feature e as pendências menores da G1.10.

Depois vem o jian-cloud: R1, a tela de chaves do relay, V1 e B12.

## Como tocar cada tarefa

- **Abrir a tarefa:** uma branch por tarefa a partir da `core-rust`. Os requisitos são a seção da tarefa em `plan.md` mais `rules.md`.
- **Fechar a tarefa:**
  - o gate de `rules.md`, que inclui clippy `-D warnings` nas três edições e o `cargo doc` com `-D warnings`;
  - os testes da própria tarefa;
  - o grep de vocabulário de provider nos crates genéricos;
  - um único commit convencional, **sem atribuição de IA** neste repo.
- **Antes do merge:** uma revisão independente checa a spec e a qualidade. Achados Critical ou Important são corrigidos antes do merge.
- **Merge:** cada tarefa vira um PR para a `core-rust`, e o merge é do dono.

**A suíte completa** roda uma vez depois de cada onda mesclada.

**Falhas conhecidas sob carga** (passam quando rodam sozinhas):
- `jian-store::embedded` (pg_ctl);
- `channel_hub` (backoff);
- `jian-server-bin::shutdown sigterm…`.

**Falha anterior a esta branch:** `jian-webview a_page_that_waits_to_be_drawn_is_read`.

**Atenção à documentação:** no último gate apareceu `error: could not document jian-plugin-mcp`. Confira com o `cargo doc --workspace` antes da revisão final.
