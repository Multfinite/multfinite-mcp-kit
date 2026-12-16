---
name: pages-agent
description: "Работа с pages-mcp (SW-E2.4) — регенерация HTML-страниц кита, статус генерации и безопасное добавление/удаление сервисов в kit.config.yaml только через config-API. Используй, когда нужно перегенерировать страницы (dist/*.html), проверить статус страниц/doctor, добавить или убрать сервис машины в ките, либо когда пользователь упоминает pages-mcp, regenerate_pages, get_status, add_service, remove_service."
---

# pages-agent — работа через tools сервера pages-mcp

Сервер `pages-mcp` (SW-E2.4) управляет сгенерированными страницами кита и
составом сервисов в `kit.config.yaml`. Этот навык описывает **ровно** те
инструменты, которые сервер отдаёт в `tools/list`, — ни одного лишнего.
Вызывай сервер только так, как описано ниже; другие методы (например,
`server/discover`) сервер не реализует и вернёт JSON-RPC `-32601`.

## Жёсткие правила

1. **Никогда не правь `kit.config.yaml` напрямую** (редактором, скриптом или
   другим инструментом в обход сервера). Единственный разрешённый путь
   изменения `machines[].services[]` — инструменты `add_service` /
   `remove_service` этого сервера: внутри они идут через config-API
   (SW-E1.4) — валидация по `kit.schema.json`, блокировка файла, атомарная
   запись с откатом. Прямая запись в конфиг из агента — дефект.
2. **Не выдумывай инструменты.** До первого вызова сделай `tools/list` и
   сверь список с разделом «Инструменты» ниже. Список другой — остановись и
   сообщи пользователю, не вызывай незнакомые имена.
3. **Не передавай секреты, абсолютные пути и IP-адреса** ни в аргументах
   инструментов, ни в тексте запросов: аргументы их не принимают, а серверу
   они не нужны (пути конфига задаются при запуске сервера оператором).
   В результатах ты увидишь только имена файлов (basename), slug'и и
   JSON-pointer'ы ошибок.
4. **Ошибки инструментов — не ошибки протокола.** Неудача инструмента
   приходит как `isError: true` с `structuredContent.errors[]`; читай код
   ошибки из `errors[].code` и действуй по таблице кодов ниже. Новый код не
   выдумывай: встретился незнакомый — покажи его пользователю как есть.
5. **Статус `error` — не трактуй как «всё нормально».** `get_status` никогда
   не возвращает ложный `ok`: недоступный генератор, отсутствующие страницы
   или рассинхрон с doctor честно дают `status: "error"`.

## Подключение и жизненный цикл (MCP 2025-11-25)

Целевая ревизия провода — **MCP spec 2025-11-25** (Streamable HTTP / stdio).
Порядок для каждой сессии:

1. `initialize` — первым запросом, с параметрами
   `protocolVersion` (поддерживаются `2025-11-25`, `2025-06-18`,
   `2025-03-26`, `2024-11-05`; неподдерживаемая версия получит в ответ
   последнюю поддерживаемую — `2025-11-25`), `capabilities: {}` и
   `clientInfo: {name, version}`. В `InitializeResult` проверь
   `serverInfo.name == "pages-mcp"` и capability `tools`.
2. `notifications/initialized` — уведомление без ответа, сразу после
   успешного `initialize`.
3. `tools/list` — сверь набор инструментов (см. ниже), затем
   `tools/call` для работы.

Транспорты сервера:

- **stdio** (по умолчанию): `node pages-mcp.mjs`; сообщения — NDJSON
  (один JSON-RPC объект на строку), диагностика пишется в stderr.
- **Streamable HTTP** (`node pages-mcp.mjs --serve --host localhost --port <n>`):
  один endpoint `POST /mcp` (путь меняется флагом `--path` при запуске).
  На `initialize` сервер возвращает заголовок `Mcp-Session-Id` — сохрани его
  и шли во всех последующих запросах вместе с
  `MCP-Protocol-Version: 2025-11-25`. Присутствие неподдерживаемого значения
  этого заголовка сервер отклоняет HTTP 400. `GET` не предлагается (405,
  SSE-стрим сервер не ведёт); `DELETE` завершает сессию (204).

Полные примеры сессии — в [examples.md](examples.md).

## Инструменты (ровно эти четыре)

### `regenerate_pages`

Перегенерирует все HTML-страницы из `templates/*.html.tmpl` (генератор
gen-pages, SW-E2.2) в каталог `dist` из конфига. Конфиг не пишет.

- Вход: `{}` — аргументы не принимаются (лишний ключ — `VALIDATION_FAILED`).
- Успех (`structuredContent`):
  `{ok: true, changed: true, pages: [...], pages_count: N}`, где `pages` —
  отсортированные имена файлов: `index.html`, `doctor-report.html` и по
  одному `<machine>-<service>.html` на каждый сервис конфига.
- Ошибка: `isError: true`, `{ok: false, pages: [...], error: "<текст>"}`.

### `get_status`

Возвращает статус, вычисленный из фактически сгенерированных артефактов
(kit-status, SW-E2.3): наличие/работоспособность генератора gen-pages,
страницы в `dist/`, согласованность с `dist/doctor-report.json`.
Конфиг и страницы не пишет (обновляет только `dist/kit-status.json`).

- Вход: `{}`.
- Результат (`structuredContent` — payload kit-status):
  `status` (`ok` | `warning` | `error`), `machines` (число машин конфига),
  `machine_details[]` (по машине: `name`, `status`, `services[]` с `name`,
  `path` вида `/<machine>/<service>/mcp`, `enabled`, `status`),
  `summary` (`machines`, `services`, `ok`, `error`, `disabled`),
  `generator` (`file`, `status`), `pages` (`dir`, `status`, `files[]`),
  `doctor` (`file`, `status`, `summary`), `errors[]`, `warnings[]`,
  `generated_at`, `config` (имя файла), `schema_version: 1`.
- `isError` на инструменте равен `status == "error"`. При `error` сначала
  смотри `errors[]`: нет страниц → вызови `regenerate_pages`; рассинхрон
  doctor → это отдельная линия (doctor), а не этот сервер, просто доложи.

### `add_service`

Добавляет сервис машине **только через config-API** (SW-E1.4: валидация
текущего и кандидата по `kit.schema.json`, lock-файл, атомарная запись;
комментарии и порядок секций конфига сохраняются).

- Вход (`inputSchema`, additionalProperties запрещён):
  - `machine` (string, обязателен) — slug машины;
  - `service` (object, обязателен): `name` (string, slug, обязателен),
    `port` (integer 1..65535, опционален), `enabled` (boolean, опционален;
    отсутствие поля = умолчанное `true` при чтении, в конфиг не пишется);
  - `create_machine` (boolean, по умолчанию `false`) — разрешить создать
    отсутствующую машину одним этим сервисом (без `host`/`platform`);
  - `lock_timeout_ms` (integer >= 0, по умолчанию 10000) — бюджет ожидания
    блокировки конфига.
- Успех: `{ok: true, changed: true, machine, service, schema_version: 1, errors: []}`;
  в `service` эхом возвращаются только переданные поля. Повтор того же
  вызова (то же имя и те же нормализованные поля) — идемпотентен:
  `{ok: true, changed: false, ...}`, файл не перезаписывается.
- Ошибки (`ok: false`, `changed: false`, файл не тронут): см. таблицу кодов.
  Частые: машина отсутствует без флага — `MACHINE_NOT_FOUND`; имя занято
  другими полями — `SERVICE_CONFLICT`; порт занят другим сервисом **той же**
  машины — `PORT_CONFLICT` (тот же порт на другой машине допустим).

### `remove_service`

Удаляет сервис машины через тот же config-API.

- Вход: `machine` (string, обязателен), `service_name` (string, обязателен),
  `lock_timeout_ms` (опционален, по умолчанию 10000).
- Успех: `{ok: true, changed: true, machine, service: {name, port?, enabled}, schema_version: 1, errors: []}`
  — `service` это удалённая запись (нормализованная: `enabled` всегда boolean).
- Ошибки: `SERVICE_NOT_FOUND` (сервиса нет), `MACHINE_NOT_FOUND` (машины
  нет), `LAST_SERVICE` (нельзя удалить последний сервис машины — схема
  требует минимум один). Сама машина не удаляется никогда.

### Коды ошибок config-API (нормативные, из SW-E1.4 §6)

| Код | Ситуация | Файл изменён? |
|---|---|---|
| `ok=true, changed=false` | идемпотентный повтор `add_service` | нет |
| `CONFIG_LOCK_TIMEOUT` | lock не получен за `lock_timeout_ms` (в сообщении — pid и started_at владельца; чужой lock не ломать) | нет |
| `CONFIG_PARSE_ERROR` | текущий конфиг не парсится | нет |
| `CONFIG_INVALID_INITIAL` | текущий конфиг не проходит схему (fail-closed: битый конфиг не «чинить» дописыванием) | нет |
| `SCHEMA_VERSION_UNSUPPORTED` | `schema_version != 1` | нет |
| `MACHINE_NOT_FOUND` | машины нет (и `create_machine=false` для add) | нет |
| `SERVICE_CONFLICT` | имя сервиса занято, поля другие | нет |
| `PORT_CONFLICT` | порт занят другим сервисом той же машины | нет |
| `VALIDATION_FAILED` | аргументы или кандидат не проходят схему; `path` — указатель поля | нет |
| `WRITE_FAILED` | запись упала до замены; оригинал цел | нет |
| `WRITE_ROLLBACK` | пост-проверка после записи провалилась, байты восстановлены | возвращён к исходному |
| `SERVICE_NOT_FOUND` | (`remove_service`) сервиса нет | нет |
| `LAST_SERVICE` | (`remove_service`) попытка удалить последний сервис машины | нет |

Каждая ошибка — объект `{code, path, message}` в `errors[]`; при `ok=false`
`changed` всегда `false` и `errors[]` непуст.

## Типовые сценарии

1. **Добавить сервис и показать страницу.**
   `add_service {machine, service:{name, port?}}` → при успехе
   `regenerate_pages {}` → `get_status {}` и проверка, что в `pages.files`
   есть `<machine>-<service>.html` со статусом `ok`.
2. **Убрать сервис.** `remove_service {machine, service_name}` →
   `regenerate_pages {}` (страница удалённого сервиса исчезнет из набора).
3. **Проверить здоровье страниц.** `get_status {}` → при `status: "error"`
   читай `errors[]` и `pages.files[]`/`doctor` в payload, не маскируй ошибку.

## Известное ограничение (wire-протокол)

Сервер реализует **только MCP spec 2025-11-25**. Текущая ревизия
2026-07-28 удаляет `initialize` в пользу `server/discover` и передачи
версии/возможностей в `_meta` каждого запроса, убирает сессии,
`Mcp-Session-Id`, GET/SSE-resumability и требует `resultType` в результатах.
Это **не цель** этого навыка и не смешивается с 2025-11-25 в одной
реализации: поддержка 2026-07-28 — кандидат на отдельную задачу апгрейда
(предполагаемое средство — TS SDK v2). Пока задача апгрейда не принята,
клиентам с современным протоколом сюда не подключаться: `server/discover`
вернёт `-32601`, а заголовок `MCP-Protocol-Version: 2026-07-28` — HTTP 400.

## Связанные документы

- `reference/config-api-contract.md` — контракт config-API (нормативный).
- `reference/mcp-spec-notes.md` — факты о ревизиях MCP и TS SDK (v1.x до 2025-11-25,
  v2 под 2026-07-28).
- `kit.schema.json` — замороженная схема конфига.
- `templates/README.md` — контракт шаблонов и генератора страниц.
