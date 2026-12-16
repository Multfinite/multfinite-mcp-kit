# Установка компонентов

Основная ветка поддерживает независимую установку двух контуров: **GLOBAL** и **LOCAL**.

## GLOBAL (Docker)

Требования: Docker Engine/Compose (Linux) или Docker Desktop с Linux-контейнерами (Windows), Node.js 20+.

### Linux

```sh
bash linux/install-global-servers.sh
bash linux/run-global-servers.sh start
bash linux/run-global-servers.sh status
bash linux/run-global-servers.sh stop
```

Опционально (автозапуск пользовательского сервиса): `bash linux/run-global-servers.sh register-service` / `unregister-service`.

### Windows

```powershell
.\windows\install-global-servers.ps1
.\windows\run-global-servers.ps1 start
.\windows\run-global-servers.ps1 status
.\windows\run-global-servers.ps1 stop
```

Опционально: `.\windows\run-global-servers.ps1 register-service` / `unregister-service`.

Конфигурация и секреты создаются в каталоге установки (по умолчанию `~/mcp-kit/global` или `%USERPROFILE%\mcp-kit\global`). Не коммитьте `.env`/секреты.

## LOCAL (нативные серверы + gateway)

LOCAL запускает MCP-серверы нативно и поднимает локальный gateway. Docker не требуется.

### Linux

Требования: Node.js 24+, npm, Python 3.11–3.14, Git, инструменты сборки.

```sh
bash linux/install-local-servers.sh [DIRECTORY] [GATEWAY_PORT]
bash linux/run-local-servers.sh start
bash linux/run-local-servers.sh status
bash linux/run-local-servers.sh stop
```

Опционально: `bash linux/run-local-servers.sh register-service` / `unregister-service`.

### Windows

```powershell
.\windows\install-local-server.ps1
.\windows\run-local.ps1 gateway-start
.\windows\run-local.ps1 gateway-status
.\windows\run-local.ps1 gateway-stop
```

Опционально: `.\windows\run-local.ps1 register-service` / `unregister-service`.

Каталог по умолчанию: `%USERPROFILE%\mcp-kit\local` (или путь, переданный установщику).

## Примечания


- Для доступа к Windows LOCAL gateway из WSL см. [Windows LOCAL to WSL gateway](windows-local-to-wsl-gateway.md).
- Для автозапуска WSL см. [WSL autostart](wsl-autostart.md).
