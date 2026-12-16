# API Multfinite MCP Kit: pages-mcp и config-API

Читатель: интегратор и MCP-клиент, подключающийся к kit, а также оператор,
вызывающий инструменты страниц. Статус: контракт pages-mcp и границы config-API
и SW-E1.4 (интерфейс I10, передача D1 → D3 через КУО); каждый факт ниже
трассируется к файлу источника. Документ не добавляет операций и кодов сверх
источников: расхождение = дефект или `Q-*` через ПУО (DOC-POL-07).

Связанные разделы: [Конфигурация](configuration.md),
[Безопасность](SECURITY.md), [Архитектура](ARCHITECTURE.md),
[Эксплуатация](OPERATIONS.md).

Границы: без значений секретов, абсолютных путей и IP-адресов; в ошибках —
только basename конфига и JSON-pointer путь поля (источнику реализации).

## 1. Протокол: wire-семантика 2025-11-25 и ограничение 2026-07-28

Трассировка: `pages-mcp.mjs` (шапка файла, константы `TARGET_VERSION` /
`SUPPORTED_VERSIONS`, `handleMessage`, HTTP-транспорт) и MCP 2025-11-25;
реализацию `pages-mcp.mjs`.

- **Wire-цель — только MCP 2025-11-25** (Streamable HTTP и stdio). При
  negotiation поддерживаются версии `2025-11-25` (целевая), `2025-06-18`,
  `2025-03-26`, `2024-11-05`: сервер отвечает той же версией, если она
  поддерживается, иначе целевой `2025-11-25`.
- Транспорты: stdio (по умолчанию, newline-delimited JSON-RPC, логи в stderr)
  и Streamable HTTP (`--serve`: один POST-endpoint; в ките — маршрут
  `/{machine}/{service}/mcp` через gateway).
- **Явное ограничение: ревизия 2026-07-28 НЕ реализована.** Это текущая
  ревизия по EXT-Q1 §1, но сервер её не обслуживает: нет `server/discover`,
  нет per-request `_meta` versions/capabilities, сессии и `Mcp-Session-Id`
  не удалены, GET/SSE-resumability в смысле новой ревизии нет, `resultType`
  не выставляется. Одна wire-семантика на сервер: эпохи не смешиваются.
  Клиент под 2026-07-28 с этим сервером не договорится; поддержка — отдельная
  upgrade-задача (кандидат по исследованию MCP-спеки — TS SDK v2), не обещание настоящего
  документа. Неизвестные методы (включая `server/discover`) получают
  JSON-RPC `-32601` — это зафиксированная граница, а не пропуск.

### 1.1. Протокольные операции

| Операция | Вход | Выход | Трассировка |
|---|---|---|---|
| `initialize` | JSON-RPC request, первым взаимодействием; `params.protocolVersion` (клиент MUST отправить), `params.capabilities`, `params.clientInfo` (MCP 2025-11-25) | `result: { protocolVersion, capabilities: { tools: {} }, serverInfo }`; версия — запрошенная, если поддерживается, иначе `2025-11-25`; `serverInfo` генерируется из констант файла | `pages-mcp.mjs` `handleMessage` |
| `notifications/initialized` | notification после успешного `InitializeResult` (клиент MUST отправить); сервер также принимает прочие `notifications/*` без ответа | ответа нет (уведомление поглощено) | `pages-mcp.mjs` `handleMessage`; MCP 2025-11-25 |
| `ping` | JSON-RPC request без значимых `params` | `result: {}` | `pages-mcp.mjs` `handleMessage` (`ping`) |
| `tools/list` | JSON-RPC request без значимых `params` | `result: { tools: [...] }` — ровно четыре инструмента, детерминированный порядок (§2) | `pages-mcp.mjs` массив `TOOLS` |
| `tools/call` | `params.name` — имя инструмента; `params.arguments` — объект аргументов инструмента (§2); неизвестное имя → протокольная `-32602` | `result` — конверт инструмента (§2.1); ошибки валидации входа и config-API — Tool Execution Errors (`isError: true`), не протокольные ошибки (MCP 2025-11-25, EXT-Q1 §4.1) | `pages-mcp.mjs` `handleMessage` / `callTool`; источнику реализации–§2 |

Суммарная последовательность снаружи (smoke-приёмка SW-E2.4):
`initialize` → `notifications/initialized` → `tools/list` (проверить ровно
эти четыре имени и их `inputSchema`) → `tools/call` по имени.

### 1.2. Streamable HTTP: сессия и заголовки

Трассировка: `pages-mcp.mjs` HTTP-транспорт; MCP 2025-11-25.

| Ситуация | Поведение |
|---|---|
| `initialize` по HTTP | ответ содержит заголовок `Mcp-Session-Id` |
| `DELETE` на endpoint | завершает сессию (204) |
| `GET` на endpoint | отклоняется 405 (SSE-поток сервер не предлагает) |
| Заголовок `MCP-Protocol-Version` после initialize присутствует и неподдерживаем | HTTP 400 до диспетча |
| Заголовок `MCP-Protocol-Version` отсутствует | принимается снисходительно (smoke-клиенты) |

### 1.3. Протокольные коды ошибок

| Код | Ситуация | Трассировка |
|---|---|---|
| `-32700` | parse error (не парсится JSON-RPC) | источнику реализации |
| `-32600` | битый JSON-RPC конверт (нет `jsonrpc`/`method`) | `pages-mcp.mjs` `handleMessage` |
| `-32601` | неизвестный метод, включая `server/discover` | `pages-mcp.mjs` `handleMessage` |
| `-32602` | неизвестный инструмент в `tools/call` | `pages-mcp.mjs` `handleMessage` |
| `-32603` | внутренний сбой; текст ошибки санитизируется (без абсолютных путей) | `pages-mcp.mjs` диспетч/транспорт |

## 2. Инструменты pages-mcp

Трассировка: `pages-mcp.mjs` (массив `TOOLS`, `callTool`) и бэкенды.

### 2.1. Общий конверт результата

Успех и ошибка инструмента возвращаются в `result` `tools/call`:
`content[0].text` = JSON результата, тот же объект дублируется в
`structuredContent`, флаг `isError` равен не-ok. Ошибки валидации входа и
config-API — Tool Execution Errors (`isError: true`), а не протокольные
ошибки (MCP 2025-11-25).

### 2.2. `regenerate_pages`

| | |
|---|---|
| Вход | `arguments: {}` — любые ключи запрещены (`additionalProperties: false`, пустой объект) |
| Выход при успехе | `{ ok: true, changed: true, pages: [...], pages_count: n }`; `pages` — отсортированный список ожидаемых файлов: `index.html`, `doctor-report.html`, по одному `<machine>-<service>.html` на сервис конфига |
| Выход при ошибке | `isError`, `{ ok: false, pages, error }` при падении генератора, либо `{ ok: false, changed: false, errors: [VALIDATION_FAILED] }`, если аргументы непусты или `gen-pages.mjs` отсутствует |
| Конфиг пишет? | нет |

Трассировка: `pages-mcp.mjs` (`TOOLS.regenerate_pages`, `callTool`);
бэкенд `gen-pages.mjs` (gen-pages).

### 2.3. `get_status`

| | |
|---|---|
| Вход | `arguments: {}` — любые ключи запрещены |
| Выход при успехе | payload `kit-status` (бэкенд `kit-status.mjs`, kit-status; источнику реализации) с `ok: true`, когда `status != error` |
| Выход при ошибке | `isError`, `{ ok: false, status: "error", errors: [...] }`; ложный ok запрещён: нет генератора/страниц/doctor → явная ошибка |
| Конфиг пишет? | нет (пишет только `dist/kit-status.json` через kit-status) |

Трассировка: `pages-mcp.mjs` (`TOOLS.get_status`, `callTool`);
`kit-status.mjs`; источнику реализации, §4.

### 2.4. `add_service`

| | |
|---|---|
| Вход | обязательные `machine` (slug) и `service: { name (slug, обязателен), port? целое 1..65535, enabled? boolean }`; необязательные `create_machine?` boolean (default `false`), `lock_timeout_ms?` целое ≥ 0 (default `10000`) |
| Выход при успехе | `{ ok: true, changed: true\|false, machine, service: { name[, port][, enabled] }, schema_version: 1, errors: [] }`; повтор идентичного сервиса — успех с `changed: false`, файл не переписывается |
| Выход при ошибке | `isError`, `{ ok: false, changed: false, machine, service, schema_version: 1, errors: [{ code, path, message }] }` |
| Конфиг пишет? | только через config-API (§3) |

Трассировка: `pages-mcp.mjs` (`TOOLS.add_service` inputSchema, `callTool`);
`config-api.mjs` `addService`; реализации config-api.

### 2.5. `remove_service`

| | |
|---|---|
| Вход | обязательные `machine` (slug) и `service_name` (slug); необязательный `lock_timeout_ms?` (default `10000`) |
| Выход при успехе | `{ ok: true, changed: true, machine, service: { name[, port][, enabled] }, schema_version: 1, errors: [] }` |
| Выход при ошибке | `isError`, тот же конверт ошибок; удаление последнего сервиса машины — `LAST_SERVICE` (схема требует минимум один сервис) |
| Конфиг пишет? | только через config-API (§3) |

Трассировка: `pages-mcp.mjs` (`TOOLS.remove_service` inputSchema, `callTool`);
`config-api.mjs` `removeService`; реализации config-api.

## 3. config-API: единственный путь изменения сервисов

Трассировка: `config-api.mjs` (`addService` / `removeService` /
`runConfigMutation`); реализации config-api.

1. **Прямая запись в `kit.config.yaml` запрещена для всех, включая
   pages-mcp:** единственный путь изменения `machines[].services[]` —
   `add_service` / `remove_service` через config-API. `regenerate_pages` и
   `get_status` конфиг не пишут никогда.
2. **Fail-closed протокол каждой операции:** exclusive lock `<config>.lock`
   (токен, поллинг 100 мс до `lock_timeout_ms`, stale-lock автоматически не
   ломается) → прочитать текущий конфиг → `schema_version` должен быть `1`
   → валидация **текущего** конфига целиком по `kit.schema.json` →
   семантические проверки → валидация **кандидата целиком** → атомарная
   запись (temp в том же каталоге, fsync, rename) → перечтение и повторная
   валидация; при провале поста — откат исходных байтов.
3. **Семантика поверх схемы:** уникальность имён машин и сервисов внутри
   машины; идемпотентный re-add (то же имя и те же нормализованные поля →
   `changed: false`; то же имя, другие поля → `SERVICE_CONFLICT`);
   уникальность `port` внутри одной машины (`PORT_CONFLICT`; тот же порт на
   разных машинах допустим); создание отсутствующей машины только при
   `create_machine=true` и только с этим одним сервисом, без
   `host`/`platform` (их значения — только ADR config-линии).
4. **Сохранение текста:** правка текстовая, комментарии и порядок нетронутых
   секций (`paths`/`auth`/`logging`/`schema_version`) не теряются;
   `add_service` меняет только `machines`.

### 3.1. Коды ошибок config-API (цитируются как есть)

Коды возвращаются в `errors[].code` конверта инструмента (§2.4–§2.5);
конфиг при любой ошибке не изменён (кроме `WRITE_ROLLBACK` — исходник
восстановлен откатом).

| Код | Ситуация |
|---|---|
| `CONFIG_LOCK_TIMEOUT` | lock не получен за `lock_timeout_ms` |
| `CONFIG_PARSE_ERROR` | текущий YAML не парсится |
| `CONFIG_INVALID_INITIAL` | текущий конфиг не проходит `kit.schema.json` (fail-closed: API не «чинит» битый конфиг) |
| `SCHEMA_VERSION_UNSUPPORTED` | `schema_version != 1` у текущего конфига или кандидата |
| `MACHINE_NOT_FOUND` | машины нет и `create_machine=false` |
| `SERVICE_CONFLICT` | имя занято, поля другие |
| `PORT_CONFLICT` | порт занят другим сервисом той же машины |
| `VALIDATION_FAILED` | кандидат не проходит схему; `path` — указатель поля |
| `WRITE_FAILED` | temp-write/rename упал до замены (оригинал цел) |
| `WRITE_ROLLBACK` | пост-проверка после rename провалилась, выполнен откат к исходному |
| `SERVICE_NOT_FOUND` | только `remove_service`: сервиса нет |
| `LAST_SERVICE` | только `remove_service`: попытка удалить последний сервис машины |

Трассировка кодов: реализации config-api (таблица кодов); `config-api.mjs`; реализации.
Новых кодов документ не изобретает; в `message` запрещены абсолютные пути,
IP и значения секретов — только basename конфига и JSON-pointer путь поля.

## 4. Проверено

- Входы: реализации config-api (коды, fail-closed
  протокол); MCP 2025-11-25–§3.2, §4.1 (wire-ограничение); `pages-mcp.mjs`
  (шапка, `TOOLS`, `handleMessage`, `callTool`, транспорт); `config-api.mjs`
  как источник операций config-API через SW-E1.4;
  `docs/configuration.md` (I1) и `docs/SECURITY.md` (auth) — как контекст,
  новых фактов из них в контракты не перенесено.
- Каждая операция §1.1 и §2.2–§2.5 имеет вход, выход, трассировку к файлу
  и коды ошибок; config-API `add`/`remove` покрыты §3 со всеми кодами.
- Wire 2025-11-25 и ограничение 2026-07-28 явны в §1; поддержка 2026-07-28
  не обещается.
- Код не изменён, схема не правлена, коммит не сделан; `secrets/` не тронут.
  Поиск по файлу: абсолютных путей, IP-адресов и значений секретов нет.
