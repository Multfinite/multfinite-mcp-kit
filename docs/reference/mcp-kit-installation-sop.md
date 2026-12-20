# MCP Kit — стандартная процедура установки и развёртывания (SOP)

Статус: рабочий процедурный документ (воспроизводимая процедура).
Область: Multfinite MCP Kit (репозиторий `multfinite-mcp-kit`) + клиентская регистрация MCP в OpenCode.
Дата актуализации: 2026-12-17 (шаблон; фактические as-built данные вести вне репозитория).

Документ фиксирует **канонические имена** машин, MCP-серверов, ролей/агентов и воспроизводимые шаги установки/включения. Секреты (API-ключи, токены, пароли приложений) в документ не записываются — только имена переменных/файлов и процедура обращения с ними.

---

## 1. Термины и канонические имена

| Термин | Значение |
|---|---|
| `machine` | Машина/контур размещения MCP-сервисов. Канонические имена: `host`, `workstation`, `wsl-debian` (можно расширять по тому же slug-правилу). |
| `service` | Идентификатор MCP-сервера внутри машины (slug). |
| `LOCAL` | Нативные MCP-серверы на машине + локальный gateway (без Docker). |
| `GLOBAL` | Docker Compose стек MCP-серверов + gateway (loopback). |
| `gateway` | HTTP/MCP шлюз, публикующий сервисы по маршруту `/{machine}/{service}/mcp`. |
| Роль/агент | Логическая роль HYAI (`Архетип | Зона`). Технический id слота — отдельное имя. |

### 1.1. Соглашение об именовании MCP

- Каноническое имя сервиса в конфигурациях/маршрутах: **`<machine>-<service>`** (для сервисов, существующих на нескольких машинах префикс машины обязателен).
- Маршрут gateway: `/{machine}/{service}/mcp`.
- Единая точка входа: `http://<gateway-host>:<port>` (nginx/gateway; наружу — только через разрешённый туннель/прокси по политике окружения). Клиенту выдаётся только URL + клиентский API-ключ; внутренние ключи gateway подставляет nginx.
- Примеры: `host-filesystem` -> `http://<gateway-host>:<port>/host/filesystem/mcp`, `wsl-debian-cognee` -> `http://<gateway-host>:<port>/wsl/debian/cognee/mcp`.

### 1.2. Канонические роли/агенты HYAI (имена)

Формат роли: `HYAI/<Роль>/<Зона>` (в OpenCode-селекторе) / `<Роль> | <Зона>` (в документации).

| Роль (ID) | Назначение |
|---|---|
| `HYAI/Coordinator/Department` (КУО) | Координатор уровня отдела; единственный межотдельный канал. |
| `HYAI/Coordinator/General` (КВУ) | Координатор верхнего уровня (пользователь/верхний уровень). |
| `HYAI/Planner/Department` (ПУО) | Планировщик уровня отдела; декомпозиция и доска задач отдела. |
| `HYAI/Planner/General` (ПВУ) | Планировщик верхнего уровня; смысловая карта/план. |
| `HYAI/Auditor/Department` (АУО) | Аудитор отдела; независимая проверка перед отчётом вверх. |
| `HYAI/Auditor/General` (АВУ) | Аудитор верхнего уровня; проверка после аудитов отделов. |
| `HYAI/Seeker/Department` | Поисковик отдела (внешние источники по темам отдела). |
| `HYAI/Seeker/General` | Поисковик общего контура. |
| `HYAI/Head/Department` | Глава отдела; финальное слово при провале рядовых. |
| `HYAI/Executor/Executor` | Исполнитель (рядовой); прямая работа в зоне. |
| `HYAI/Reviewer/Executor` | Ревьюер (рядовой); проверка результата другого рядового. |
| `HYAI/Fixer/Executor` | Фиксер (рядовой); устранение дефектов по результатам ревью/аудита. |
| `HYAI/Principles Reviewer/Executor` | Проверка действия на соответствие принципам HYAI (свежий субагент). |

Служебные агенты среды (не роли отдела): `explore`, `general`. Доменные подагенты (не ядро MCP Kit): `Minecraft/*`, `UniversalModder/*`.

Правило слотов: имя слота команды (`name` в `team_spawn`) — техническое (латиница/дефис), **не** равно роли; роль задаётся полем `agent` строго из списка выше. Один слот = одна проверяемая задача (`claim_task`).

---

## 2. Архитектура развёртывания

### 2.1. Контуры

| Контур | Где | Как запускается | Назначение |
|---|---|---|---|
| GLOBAL | Linux/Windows (Docker) | `common/stack.mjs` + `common/global-compose.yml` | Общий Docker-стек MCP + gateway на loopback. |
| LOCAL (Windows) | Windows host | `windows/install-local-server.ps1` + `windows/run-local.ps1` | Нативные MCP-серверы + локальный authenticated gateway. |
| LOCAL (Linux) | Linux/WSL | `linux/install-local-servers.sh` + `common/local-control.mjs` | Нативные MCP-серверы + локальный gateway. |
| Клиент (OpenCode) | рабочая станция пользователя | `~/.config/opencode/opencode.jsonc` (`mcp.servers`) | Регистрация MCP (local stdio или remote HTTP). |

### 2.2. LOCAL — состав (канонический)

Источник истины: `windows/manifest.json` (версии/пакеты) + `windows/local-kit.mjs` (спеки запуска). Builder общий для Windows и Linux (`common/local-control.mjs` использует те же спеки).

| Server ID | Тип | Пакет/источник | Примечание |
|---|---|---|---|
| `desktop-commander` | node (stdio) | `@wonderwhy-er/desktop-commander@0.3.3` | Desktop/fs/process tools; telemetry off. |
| `everything-search` | python (stdio) | `mcp-server-everything-search==0.3.3` | Требует Everything SDK (`runtime/everything-sdk`). |
| `filesystem` | node (stdio) | local launcher + `@j0hanz/filesystem-mcp@2.20.0` | Доступ к `projectsDir`/`writingDir` из local settings. |
| `windows-mcp` / `linux-desktop` | python (stdio) | `windows-mcp==0.8.9` (Windows) / `universal-computer-control[...]` (Linux) | Платформозависимый ID. |
| `git` | python (stdio) | `mcp-server-git==2026.11.11` | Репозитории под `projectsDir`. |
| `codegraph` | node (stdio) | `@colbymchenry/codegraph@1.6.2` | Code graph; telemetry off. |
| `serena` | python (stdio) | `serena-agent==2.1.0` | LSP/symbolic code tools. |
| `codebase-memory-mcp` | node (stdio) | `codebase-memory-mcp@0.12.1` | Индекс/память кодовой базы. |
| `playwright` | node (stdio) | `@playwright/mcp@0.0.85` | Браузерная автоматизация. |
| `dbhub` | node (stdio) | `@bytebase/dbhub@1.6.1` | DB (по умолчанию локальный sqlite DSN). |
| `simple-files-vectorstore` | node (stdio) | `@lishenxydlgzs/simple-files-vectorstore@0.1.7` | Векторный индекс файлов. |
| `markitdown` | python (stdio) | `markitdown-mcp==0.0.1a8` | Конвертация документов в Markdown. |
| `obsidian` | python (stdio) | `mcp-obsidian==0.2.3` | Требует `obsidianApiKey` + доступ к Obsidian Local REST API. |
| `email` | node (stdio) | `@n24q02m/email@1.52.0` | IMAP/SMTP multi-account; конфиг аккаунтов `~/.email/accounts.toml`. |

Итого LOCAL-серверов: **14** (см. `tests/test-windows-gateway.mjs`).

### 2.3. Реестр MCP (шаблон именования)

Клиентские имена в OpenCode (`mcp.servers`) должны следовать соглашению:

- **Локальные (stdio, машина пользователя):** короткое имя, пример — `email`, `blender`, `<local-tool>`.
- **Remote через gateway `<gateway-host>:<port>` (machine-service):** `<machine>-<service>` -> `http://<gateway-host>:<port>/<machine>/<service>/mcp`.
  - `wsl-debian-*`: memory/knowledge/web утилиты (пример: `cognee`, `graphiti`, `memory-bank-mcp`, `gdrive`, `sequentialthinking`, `duckduckgo`, `fetch`, `io-draw`, `mcp-compass`, `context7`, `neo4j-global`, `qdrant-global`, `playwright`).
  - `host-*` / `workstation-*`: нативные desktop/code/search утилиты машины (пример: `desktop-commander`, `everything-search`, `filesystem`, `windows-mcp`, `codegraph`, `codebase-memory-mcp`, `serena`, `playwright`, `dbhub`, `simple-files-vectorstore`, `markitdown`, `obsidian`; опционально — доменные/локальные сервисы).

Примечание: серверы, которые дают риск обхода политики (например git write через MCP), регистрировать как `enabled: false` или не регистрировать; git/GitHub — через терминал с учёткой пользователя.

---

## 3. Предусловия

### 3.1. Общее
- Доступ к репозиторию `multfinite-mcp-kit` и к конфигу OpenCode `~/.config/opencode/opencode.jsonc`.
- Секреты не хранить в git и не печатать в логах/чате.

### 3.2. GLOBAL
- Docker Engine/Compose (Linux) или Docker Desktop + Linux containers (Windows).
- Node.js 20+.

### 3.3. LOCAL Linux
- Node.js 24+, npm, Python 3.11–3.14, Git.
- (Опционально) `plocate/locate` + индекс для `everything-search`; X11/XWayland+DISPLAY для `linux-desktop`.

### 3.4. LOCAL Windows
- PowerShell 5.1+ или 7+.
- Node.js (runtime ставится установщиком по `windows/manifest.json`; требуется Node >= 24 для pinned пакетов).
- Доступ к сети для npm/PyPI/Playwright browser download (если не отключён).

---

## 4. Процедура установки (воспроизводимая)

> Выполнять из корня репозитория. Команды ниже — канонические; параметры путей/портов сверять с `docs/INSTALL.md` и текущим `kit.config.yaml`.

### 4.1. GLOBAL (Docker)

Linux:
```bash
bash linux/install-global-servers.sh
bash linux/run-global-servers.sh start
```

Windows (PowerShell):
```powershell
.\windows\install-global-servers.ps1
.\windows\run-global-servers.ps1 start
```

Проверка: `status/logs` через соответствующий `run-global-servers.*`; gateway слушает loopback-порт, заданный при инициализации (см. `common/stack.mjs`).

### 4.2. LOCAL Linux

```bash
bash linux/install-local-servers.sh
bash linux/run-local-servers.sh start   # или node common/local-control.mjs start <dir>
```

### 4.3. LOCAL Windows

```powershell
.\windows\install-local-server.ps1
.\windows\run-local.ps1 gateway-start
```

Установщик ставит только native LOCAL (без Docker/MetaMCP), сохраняет существующие `.env`/`mcp-local.json`/данные/секреты.

### 4.4. Конфигурация kit (config-driven контур)

1. Скопировать пример: `kit.config.example.yaml` -> `kit.config.yaml` (значения — только относительные пути/hostname/ссылки на секреты; никаких абсолютных путей, IP и значений секретов).
2. Проверить по схеме (draft-07):
   ```bash
   npx ajv validate -s kit.schema.json -d kit.config.yaml
   ```
3. Разрешить пути в `dist/paths.env` через `resolve-env` (переменные только `KIT_*`: `KIT_ROOT`, `NGINX_PREFIX`, `LOGS_DIR`, `DIST_DIR`).
4. Секреты класть только в `secrets/` (в git — только `*.example`). Реальный файл создавать копированием example и заменой placeholder локально.

---

## 5. Подключение MCP в OpenCode (клиент)

Файл: `~/.config/opencode/opencode.jsonc` (путь зависит от ОС/профиля). Перед правкой — бэкап.

### 5.1. Local stdio MCP (пример: email)

```jsonc
"email": {
  "type": "local",
  "command": ["npx", "-y", "@n24q02m/email@1.52.0"],
  "enabled": true,
  "environment": {
    "EMAIL_ACCOUNTS_FILE": "~/.email/accounts.toml"
  }
}
```

Правила: версия пакета фиксирована (`@n24q02m/email@1.52.0`); секреты не в конфиге — только путь к локальному accounts-файлу.

### 5.2. Remote MCP через gateway

```jsonc
"<machine>-<service>": {
  "type": "remote",
  "url": "http://<gateway-host>:<port>/<machine>/<service>/mcp",
  "headers": { "X-API-Key": "<REDACTED>" }
}
```

`X-API-Key` — секрет; хранить только в локальном конфиге, не коммитить, не публиковать.

---

## 6. Стандартная процедура: Email MCP (`@n24q02m/email`)

### 6.1. Что делает
Универсальный IMAP/SMTP MCP (multi-account): поиск/чтение/отправка/организация писем и вложения. Аккаунты описываются в `accounts.toml`; Outlook/Hotmail/Live — OAuth2 device code (без пароля почты в конфиге), Gmail/Yandex/iCloud/custom — app password / IMAP+SMTP.

### 6.2. Установка/включение (воспроизводимо)

1. Зафиксировать пакет: `@n24q02m/email@1.52.0` (CLI: `email`, stdio MCP по умолчанию).
2. **MCP Kit (LOCAL контур, общий для Windows/Linux):**
   - `windows/manifest.json`: добавить npm-пакет в `npmGroups.core` и ID `email` в `servers` (manifest общий).
   - `windows/local-kit.mjs`: добавить спек `email` (nodeSpec, `EMAIL_ACCOUNTS_FILE`, проверка наличия включённых аккаунтов; при отсутствии — статус “waiting for configuration”). Этот builder используется и Windows (`run-local.ps1`), и Linux (`common/local-control.mjs`).
   - Обновить тесты: `tests/test-windows-gateway.mjs`, `tests/test-local-cli.mjs`.
   - Проверка: `node --test tests/test-windows-gateway.mjs`.
3. **OpenCode:** добавить/включить сервер `email` (см. 5.1). Перезапустить/перезагрузить MCP-сессию OpenCode после изменения.
4. **Аккаунты (локально, без секретов в git):** создать `~/.email/accounts.toml` (одна таблица `[accounts.<id>]` на ящик).

### 6.3. Реестр аккаунтов (шаблон, без секретов)

Вести реестр аккаунтов как таблицу. Реальные адреса/ID — в приватном локальном конфиге; в репозиторий не коммитить.

| account id (пример) | mailbox | auth | статус |
|---|---|---|---|
| `gmail_<id>` | `<user>@gmail.com` | Google App Password | enabled/disabled |
| `yandex_<id>` | `<user>@yandex.ru` | Yandex App Password + IMAP/SMTP | enabled/disabled |
| `outlook_<id>` | `<user>@outlook.com` | OAuth2 device code (token в `~/.email/tokens.json`) | enabled/disabled |

### 6.4. Подключение ящиков (без передачи секрета в чат)

- **Outlook (OAuth2, без пароля почты):**
  ```powershell
  npx -y @n24q02m/email@1.52.0 auth outlook <user@outlook.com>
  ```
  Открыть https://www.microsoft.com/link, ввести код из терминала, подтвердить вход. Токен сохранится в `~/.email/tokens.json`. Затем `enabled = true` для соответствующего аккаунта.
- **Gmail (App Password, 2FA обязательна):** https://myaccount.google.com/apppasswords -> создать пароль приложения -> вписать в `password` локально в `~/.email/accounts.toml` -> `enabled = true`.
- **Yandex (App Password + IMAP):** https://id.yandex.ru/security/app-passwords; IMAP включить в настройках почты. Вписать пароль локально -> `enabled = true`.

Проверка (без вывода секретов):
```powershell
$env:EMAIL_ACCOUNTS_FILE = Join-Path $env:USERPROFILE ".email\accounts.toml"
npx -y @n24q02m/email@1.52.0 status
```

### 6.5. Именование email-MCP

- MCP server name (OpenCode): `email` (local stdio).
- Package/binary: `@n24q02m/email@1.52.0` / `email`.
- Config file: `~/.email/accounts.toml` (секреты локально; не коммитить).
- Outlook tokens: `~/.email/tokens.json` (локально; не коммитить).

---

## 7. Проверка (acceptance)

| Проверка | Команда/критерий | Ожидание |
|---|---|---|
| Схема конфига | `npx ajv validate -s kit.schema.json -d kit.config.yaml` | exit 0 |
| Unit/контракт gateway | `node --test tests/test-windows-gateway.mjs` | pass (email = 14-й сервер) |
| Отсутствие legacy | `node --test tests/test-no-legacy-installation.mjs` | pass |
| Linux регистрация | `bash tests/test-linux-service-registration.sh` | pass |
| Email статус | `npx -y @n24q02m/email@1.52.0 status` | `configured`, нужные аккаунты enabled |
| MCP в OpenCode | перезагрузка сессии -> `email` доступен | инструменты `messages/folders/attachments/config/help` видны |
| Git hygiene | секреты не в diff (`git diff --stat`, проверка на токены/ключи) | только intended файлы |

---

## 8. Эксплуатация

- **GLOBAL:** `start/stop/status/logs/apply/remove` через `linux/run-global-servers.*` / `windows/run-global-servers.*` (обёртки над `common/stack.mjs`). `apply` пересоздаёт только gateway/llm-proxy/embeddings/graphiti/cognee; volumes сохраняются.
- **LOCAL Windows:** `.\windows\run-local.ps1 gateway-start|...` (см. `docs/OPERATIONS.md`).
- **Автозапуск:** `register-service` ставит задачу Планировщика. На машинах, которые должны поднимать стек без интерактивного входа (ВМ, сервер), используйте `-RunAtBoot`: boot-триггер, S4U-принципал и watchdog каждые 10 минут; `-User` задаёт владельца задачи. Интерпретатор в задаче фиксируется на системном Windows PowerShell 5.1 (не `PSHOME` Store-версии pwsh), чтобы обновление PowerShell не ломало задачу. После перезагрузки проверьте `Get-ScheduledTaskInfo` (`LastTaskResult`) и порт gateway.
- **Doctor:** `doctor.ps1` / `doctor.sh` / `node doctor.mjs` -> `dist/doctor-report.json` (формат в `docs/reference/doctor-report-format.md`).
- **Страницы:** `node gen-pages.mjs ...` (только из шаблонов; генерируемое не коммитить).

---

## 9. Безопасность (обязательные правила)

- Секреты (API keys, OAuth tokens, app passwords, DSN с паролями) **не** коммитить, **не** печатать, **не** вставлять в документы/issue. В git — только `secrets/*.example`.
- `~/.email/accounts.toml` и `~/.email/tokens.json` — локальные секретные файлы (вне репозитория).
- Для git/GitHub использовать терминал (`git`/`gh`/REST с токеном из credential helper); не обходить прокси-переменные; токен не выводить.
- Разрушающие операции (delete/clear/reset volumes/overwrite config) — только по явному подтверждению; удаление данных = отдельное подтверждённое действие.
- Remote MCP доступ — по API-ключу (`X-API-Key`/Bearer) через gateway/nginx; ключи ротировать через штатную процедуру (`rotate-key`), не через документы.

---

## 10. Откат / диагностика

- OpenCode конфиг: восстановить из бэкапа `opencode.jsonc.bak-*`.
- Email MCP: выключить `enabled: false` для `email` в opencode и/или для аккаунтов в `accounts.toml`; удалить локальные токены только по явному запросу.
- LOCAL/GLOBAL: использовать штатные `stop/remove` (remove без `--delete-volumes` сохраняет named volumes). Перед `remove --delete-volumes` — бэкап.
- Диагностика: `docs/TROUBLESHOOTING.md`, doctor-report, логи gateway/сервисов; для MCP-kit сначала Doctor.

---

## 11. Журнал развёртывания (As-built) — шаблон

Заполнять локально/в приватном контуре; персональные данные, адреса и секреты в репозиторий не коммитить.

- Дата/оператор: `<YYYY-MM-DD, operator>`.
- Добавленный/изменённый MCP: `<name>` (`<package@version>`, transport), статус `enabled/disabled`.
- Изменённые файлы репозитория: `<список>`.
- Локальные конфиги (вне репозитория): `<пути>`, бэкап создан: `<да/нет>`.
- Аккаунты/доступы: `<кол-во/ID без секретов>`, метод auth (OAuth/app password), результат проверки (`status`).
- Проверки: `<tests/commands + результат>`.
- Ограничения/риски: `<что не проверено>`.
