# Jian Desktop auto-updates

Pesquisado em 17/12/2026.

**Resposta:** o Jian usa `electron-updater` com GitHub Releases. O app verifica atualizações ao iniciar e a cada seis horas, baixa em segundo plano e só reinicia para instalar quando a pessoa escolhe essa ação.

## Achados

- O [guia de auto update do electron-builder v26](https://www.electron.build/v26/docs/features/auto-update/) lista NSIS no Windows, DMG com ZIP no macOS e AppImage/DEB no Linux. macOS precisa de assinatura para atualização automática.
- O builder gera os manifests `latest.yml`, `latest-mac.yml` e `latest-linux.yml`; os instaladores e manifests precisam ser publicados juntos. NSIS e ZIP do macOS também publicam blockmaps para downloads diferenciais.
- O [código do builder 26.18.0](https://github.com/electron-userland/electron-builder/blob/v26.18.0/packages/app-builder-lib/src/publish/PublishManager.ts) ainda escreve os manifests localmente com `--publish never`. O Jian pode continuar publicando manualmente no job final, desde que não descarte esses arquivos.
- O [electron-updater 6.8.12](https://github.com/electron-userland/electron-builder/releases/tag/electron-updater%406.8.12) seleciona releases beta quando `allowPrerelease` está ligado. Nesse caso pode procurar `beta*.yml` e voltar aos manifests `latest*.yml` gerados pelo builder.
- Os jobs macOS ARM64 e x64 produzem manifests com o mesmo nome. O job de release combina os arquivos listados nos dois em um `latest-mac.yml`, preservando os dois ZIPs para que cada arquitetura baixe o instalador correto.

## Decisões

- Releases beta habilitam `allowPrerelease`; versões estáveis seguem apenas a release estável marcada como latest no GitHub.
- As atualizações são baixadas automaticamente, mas não são instaladas ao sair. A pessoa escolhe **Restart now** na notificação ou **Restart to update** em Settings → General.
- A publicação verifica os manifests, os instaladores e as dependências empacotadas antes de anexar os assets ao GitHub Release.

## Limitação de migração

Instalações de `0.1.0-beta.1` não têm o updater nem seu `app-update.yml`. É necessário instalar manualmente a primeira versão que inclua esta funcionalidade; as versões seguintes poderão atualizar pelo app.
