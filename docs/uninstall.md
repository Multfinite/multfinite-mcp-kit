# Удаление Multfinite MCP Kit

Удаление выполняется по компонентам. Скрипты удаляют только Docker-проекты/контейнеры этого kit (для GLOBAL) и локальные файлы установки, которые относятся к выбранному компоненту. Системные пакеты (Docker, Node.js, Python, Git и т.п.) не удаляются автоматически.

## 1. GLOBAL (Docker)

Перед удалением остановите сервис:

### Linux

```sh
bash linux/run-global-servers.sh unregister-service "$HOME/mcp-kit/global" || true
bash linux/run-global-servers.sh stop "$HOME/mcp-kit/global"
bash linux/run-global-servers.sh remove "$HOME/mcp-kit/global"
```

### Windows

```powershell
.\windows\run-global-servers.ps1 unregister-service "$env:USERPROFILE\mcp-kit\global"
.\windows\run-global-servers.ps1 stop "$env:USERPROFILE\mcp-kit\global"
.\windows\run-global-servers.ps1 remove "$env:USERPROFILE\mcp-kit\global"
```

Для удаления именованных volumes (данные БД/хранилищ) используйте явный флаг удаления volumes в `run-global-servers.* remove` (см. `--help`/параметры скрипта). Без этого тома обычно сохраняются.

После удаления контейнеров можно удалить каталог установки (`~/mcp-kit/global` или `%USERPROFILE%\mcp-kit\global`), если в нём нет нужных данных.

## 2. LOCAL

LOCAL не использует `remove` для Docker-проектов. Остановите gateway/сервисы и удалите каталог установки.

### Linux

```sh
bash linux/run-local-servers.sh unregister-service "$HOME/mcp-kit/local" || true
bash linux/run-local-servers.sh stop "$HOME/mcp-kit/local"
```

### Windows

```powershell
.\windows\run-local.ps1 unregister-service
.\windows\run-local.ps1 gateway-stop
```

Затем удалите каталог установки (по умолчанию `%USERPROFILE%\mcp-kit\local` или `~/mcp-kit/local`). Перед удалением сохраните нужные данные (`data/projects`, `data/writing`, логи, конфиги, ключи), если они вам нужны.

## 3. Что не удаляется автоматически

- Docker Engine/Desktop, Node.js, Python, Git, пакеты ОС.
- Внешние системные сервисы/задачи, созданные вручную вне скриптов kit.
- Пользовательские данные вне каталога установки.


