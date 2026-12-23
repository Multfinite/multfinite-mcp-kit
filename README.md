# Multfinite MCP Kit

Набор скриптов и конфигураций для запуска MCP-серверов и gateway на Linux/WSL и Windows.

## Что в основной ветке

- **GLOBAL** — Docker-стек общих MCP-серверов + gateway (loopback).
- **LOCAL** — нативные MCP-серверы на машине пользователя + локальный gateway (без Docker).


## Требования

- GLOBAL: Docker Engine/Compose (Linux) или Docker Desktop с Linux-контейнерами (Windows), Node.js 20+.
- LOCAL (Linux): Node.js 24+, npm, Python 3.11–3.14, Git, инструменты сборки.
- LOCAL (Windows): PowerShell 5.1+/7+, Node.js (runtime ставится установщиком при необходимости), зависимости по `windows/manifest.json`.

## Быстрый старт

### GLOBAL

```sh
# Linux
bash linux/install-global-servers.sh
bash linux/run-global-servers.sh start
```

```powershell
# Windows
.\windows\install-global-servers.ps1
.\windows\run-global-servers.ps1 start
```

### LOCAL

```sh
# Linux
bash linux/install-local-servers.sh
bash linux/run-local-servers.sh start
```

```powershell
# Windows
.\windows\install-local-server.ps1
.\windows\run-local.ps1 gateway-start
```

## Документация

- [Установка](docs/INSTALL.md)
- [Архитектура](docs/ARCHITECTURE.md)
- [Конфигурация](docs/configuration.md)
- [Эксплуатация](docs/OPERATIONS.md)
- [Безопасность](docs/SECURITY.md)
- [Устранение неполадок](docs/TROUBLESHOOTING.md)
- [Windows LOCAL gateway из WSL 2](docs/windows-local-to-wsl-gateway.md)
- [Автозапуск WSL](docs/wsl-autostart.md)
- [Сеть Hyper-V / WSL 2 / Windows-хост](docs/wsl-hyperv-network.md)
- [Удаление](docs/uninstall.md)

## Портал разработчика

Портал MCP Kit (`developer-portal/`, сабмодуль) - навигация по машинам и сервисам стенда, live-статус MCP endpoint'ов и документация по развёртыванию.

- Репозиторий: [Multfinite/mcp-kit-developer-portal](https://github.com/Multfinite/mcp-kit-developer-portal)
- Развёртывание на стенде: [multfinite-r7.a.2na.am](https://multfinite-r7.a.2na.am/)
- Документация портала: [/docs/](https://multfinite-r7.a.2na.am/docs/)
- Статус MCP-серверов: [/status/](https://multfinite-r7.a.2na.am/status/)
- Доктор стенда: [/doctor/](https://multfinite-r7.a.2na.am/doctor/)
- OpenCode и доска Ensemble: [/opencode/](https://multfinite-r7.a.2na.am/opencode/), [/opencode/ensamble/](https://multfinite-r7.a.2na.am/opencode/ensamble/)

Установка и конфигурация портала описаны в его собственной документации (`docs/` в репозитории портала), автозапуск - задачи планировщика `Multfinite-MCPKit-portal`, `Multfinite-MCPKit-auth-autostart` и `Multfinite-MCPKit-global-host-autostart`.

## Проверки

```sh
node --test tests/*.mjs
bash tests/test-linux-service-registration.sh
```

Для Windows-проверок нужен `pwsh`/PowerShell и локальное окружение Windows.
