# SW-HAND-3 — Пакет фактов E2/E5 для D3: OPERATIONS (gen-pages/doctor) и контракты pages-mcp (I10)

Роль: Executor | Executor, отдел software (D1). Домен/профиль: `software/architect` + `docs/diagrams`.
Задача: SW-HAND-3 (`task_mxn4wvy5_002j_y8d2r2`); зависимости SW-E2.4 (принята) и SW-E5.3 (закрыта) выполнены.
Потребитель: D3 (docs) через КУО software -> КУО docs -> ПУО docs (I10); основа для `docs/OPERATIONS.md`, API-разделов E6.2 и troubleshooting по doctor.
Формат передачи: как SW-HAND-1 / SW-HAND-2 — настоящий файл есть вход для D3, не финальный текст; D3 факты не изобретает и не меняет молча (расхождение = дефект пакета, возврат через КУО).
Границы: код не изменён, схема не правлена, коммит не делается; `secrets/` не тронут, значения секретов не приводятся; абсолютных путей и IP-адресов в пакете нет (только относительные имена файлов, slug'и машин/сервисов и basename'ы в результатах).
Входы: `pages-mcp.mjs` (текущая редакция, SW-E2.4), `config-api.mjs` (SW-E1.4), `gen-pages.mjs` (SW-E2.2), `kit-status.mjs` (SW-E2.3), `doctor.mjs` + `DOCTOR-FORMAT.md` (SW-E5.1/SW-E5.3), `EXT-Q1-mcp-spec.md`, `SW-HAND-1-e1-facts-for-d3.md`, `SW-HAND-2-security-facts.md`, `SW-E1.4-config-api-contract.md`.

## 1. Wire-семантика pages-mcp: явное ограничение 2025-11-25

Трассировка: `pages-mcp.mjs` (заголовок файла, константы `TARGET_VERSION`/`SUPPORTED_VERSIONS`, обработчики `handleMessage` и HTTP-транспорта) + `EXT-Q1-mcp-spec.md` §3.1/§3.2/§4.

- Целевая ревизия только одна: **MCP 2025-11-25** over Streamable HTTP / stdio. Поддерживаемые при negotiation версии: `2025-11-25` (целевая), `2025-06-18`, `2025-03-26`, `2024-11-05`. При `initialize` сервер отвечает той же версией, если она поддерживается, иначе — целевой `2025-11-25`.
- Жизненный цикл: `initialize` первым -> клиент отвечает `notifications/initialized` -> далее `tools/list`, `tools/call`, `ping`. Иные методы, включая `server/discover`, получают JSON-RPC `-32601` (method not found): это не пропуск, а зафиксированная граница.
- **НЕ реализована ревизия 2026-07-28** (она current по EXT-Q1 §1): нет `server/discover`, нет per-request `_meta` versions/capabilities, сессии и `Mcp-Session-Id` НЕ удалены, GET/SSE-resumability как в новой ревизии нет, `resultType` не выставляется. Смешивать эпохи запрещено («one wire semantics per server»). Поддержка 2026-07-28 — отдельная upgrade-задача (кандидат по EXT-Q1 §2: TS SDK v2, `@modelcontextprotocol/server`/`client` 2.5.0); текущий сервер stdlib-only на bare node, SDK не принят именно по этой причине деплоя, а не по wire-причинам.
- Streamable HTTP (`--serve`): один POST-endpoint (по умолчанию путь задаётся CLI, в ките — маршрут `/{machine}/{service}/mcp` через gateway). `initialize` по HTTP возвращает заголовок ответа `Mcp-Session-Id`; `DELETE` завершает сессию (204); `GET` отклоняется 405 (SSE-поток сервер не предлагает). Заголовок `MCP-Protocol-Version` после initialize валидируется, если присутствует: неподдерживаемое значение -> HTTP 400 до диспетча; отсутствие заголовка принимается снисходительно (smoke-клиенты).
- stdio (транспорт по умолчанию): newline-delimited JSON-RPC, логи в stderr.
- Ошибки инструментов и валидации входных данных — Tool Execution Errors (`isError: true` в результате `tools/call`), а не протокольные ошибки (SEP-1303, EXT-Q1 §4.1). Неизвестный инструмент -> протокольная `-32602`; битый JSON-RPC конверт -> `-32600`; parse error -> `-32700`; внутренний сбой -> `-32603` (текст санитизируется: без абсолютных путей).
- Идентичность сервера в `initialize`: capabilities `{ tools: {} }`, serverInfo генерируется из констант файла (`pages-mcp`, версия пакета в коде — цитировать из `tools/list`/smoke, не выдумывать в docs).

D3 пишет это ограничение дословно по смыслу: клиент под 2026-07-28 с этим сервером не договорится; обновлённый клиент пробует modern сначала и legacy по правилам совместимости (EXT-Q1 §3.2), но сервер отвечает только семантикой 2025-11-25.

## 2. Инструменты pages-mcp (ровно четыре, детерминированный порядок tools/list)

Трассировка: `pages-mcp.mjs` (массив `TOOLS`, функция `callTool`) + реализация каждого бэкенда ниже. Общий конверт результата инструмента: `content[0].text` = JSON результата, тот же объект дублируется в `structuredContent`, флаг `isError` = не-ok.

| Инструмент | Вход (`arguments`) | Выход при успехе | Выход при ошибке | Конфиг пишет? |
|---|---|---|---|---|
| `regenerate_pages` | `{}` — любые ключи запрещены (`additionalProperties: false`, пустой объект) | `{ ok: true, changed: true, pages: [...], pages_count: n }`; `pages` — отсортированный список ожидаемых файлов: `index.html`, `doctor-report.html`, по одному `<machine>-<service>.html` на сервис конфига | `isError`, `{ ok: false, pages, error }` при падении генератора либо `{ ok:false, changed:false, errors:[VALIDATION_FAILED] }` если аргументы непусты или `gen-pages.mjs` отсутствует | нет |
| `get_status` | `{}` — любые ключи запрещены | payload `kit-status` (см. §4) с `ok: true`, когда `status != error` | `isError`, `{ ok:false, status:"error", errors:[...] }`; ложный ok запрещён: нет генератора/страниц/doctor -> явная ошибка | нет (пишет только `dist/kit-status.json` через kit-status) |
| `add_service` | обязательные `machine` (slug), `service: { name (slug, обязателен), port? целое 1..65535, enabled? boolean }`; необязательные `create_machine?` boolean (default false), `lock_timeout_ms?` целое >= 0 (default 10000) | `{ ok:true, changed:true|false, machine, service:{name[,port][,enabled]}, schema_version:1, errors:[] }`; повтор идентичного сервиса — успех с `changed:false`, файл не переписывается | `isError`, `{ ok:false, changed:false, machine, service, schema_version:1, errors:[{code,path,message}] }`; коды — §3 из `config-api.mjs` / SW-E1.4 §6 | только через config-API |
| `remove_service` | обязательные `machine` (slug), `service_name` (slug); необязательный `lock_timeout_ms?` (default 10000) | `{ ok:true, changed:true, machine, service:{name[,port][,enabled]}, schema_version:1, errors:[] }` | `isError`, тот же конверт ошибок; удаление последнего сервиса машины — `LAST_SERVICE` (схема требует минимум один сервис) | только через config-API |

Суммарная последовательность вызова снаружи: `initialize` -> `notifications/initialized` -> `tools/list` (проверить ровно эти четыре имени и их `inputSchema`) -> `tools/call` по имени. Это и есть smoke-приёмка SW-E2.4; D3 не описывает иных инструментов.

## 3. config-API за add_service/remove_service (SW-E1.4)

Трассировка: `config-api.mjs` (функции `addService`/`removeService`/`runConfigMutation`) + `SW-E1.4-config-api-contract.md` §2–§6.

1. Прямая запись в `kit.config.yaml` запрещена для всех, включая pages-mcp: единственный путь изменения `machines[].services[]` — эти две операции. `regenerate_pages`/`get_status` конфиг не пишут никогда.
2. Fail-closed протокол каждой операции: exclusive lock `<config>.lock` (токен, поллинг 100 мс до `lock_timeout_ms`, stale-lock автоматически не ломается) -> прочитать текущий конфиг -> `schema_version` должен быть `1` -> валидация **текущего** конфига целиком по `kit.schema.json` -> семантические проверки -> валидация **кандидата целиком** -> атомарная запись (temp в том же каталоге, fsync, rename) -> перечтение и повторная валидация; при провале поста — откат исходных байтов.
3. Семантика поверх схемы: уникальность имён машин и сервисов внутри машины; идемпотентный re-add (то же имя и те же нормализованные поля -> `changed:false`; то же имя, другие поля -> `SERVICE_CONFLICT`); уникальность `port` внутри одной машины (`PORT_CONFLICT`; тот же порт на разных машинах допустим); создание отсутствующей машины только при `create_machine=true` и только с этим одним сервисом, без `host`/`platform` (их значения — только ADR config-линии).
4. Сохранение текста: правка текстовая, комментарии и порядок нетронутых секций (`paths`/`auth`/`logging`/`schema_version`) не теряются; `add_service` меняет только `machines`.
5. Нормативные коды ошибок (цитируются в D3 как есть, новых не изобретать): `CONFIG_LOCK_TIMEOUT`, `CONFIG_PARSE_ERROR`, `CONFIG_INVALID_INITIAL`, `SCHEMA_VERSION_UNSUPPORTED`, `MACHINE_NOT_FOUND`, `SERVICE_CONFLICT`, `PORT_CONFLICT`, `VALIDATION_FAILED`, `WRITE_FAILED`, `WRITE_ROLLBACK`, а для remove — дополнительно `SERVICE_NOT_FOUND` и `LAST_SERVICE`. В `message` запрещены абсолютные пути, IP и значения секретов — только basename конфига и JSON-pointer путь поля.

## 4. gen-pages (SW-E2.2, I4) и kit-status (SW-E2.3) — бэкенды regenerate_pages/get_status

Трассировка: `gen-pages.mjs`, `kit-status.mjs`.

**gen-pages, вход:** `kit.config.yaml` (секции `paths.dist_dir`, `machines[].services[]`: имена-slug'и и `enabled`; прочие ключи игнорируются генератором) + `templates/index.html.tmpl`, `templates/service.html.tmpl`, `templates/doctor-report.html.tmpl` (единственный источник HTML) + опционально готовый `dist/doctor-report.json` (SW-E5.1).
**gen-pages, выход:** в `paths.dist_dir` (относительный путь из конфига; абсолютный/переход-уровнем-выше/IP rejected) атомарно пишутся `index.html`, `doctor-report.html` и `<machine>-<service>.html` на каждый сервис; сгенерированный HTML в git не коммитится. Подстановка `{{token}}` дословная, значения экранируются, кроме токенов `*_rows` (пред-рендер из уже экранированных ячеек); неразрешённый токен — падение, а не частичная страница. `route_path` строится паттерном `/{machine}/{service}/mcp`; статус сервиса — из `enabled` (`ok`/`disabled`). Страница doctor строится только из своего шаблона и `doctor-report.json`, когда он есть (`generated_at` дословно из JSON); когда JSON нет — детерминированные строки `configured` из конфига. Воспроизводимость: `generated_at` не wall-clock, а `--generated-at`, иначе `SOURCE_DATE_EPOCH`, иначе новейшее время изменения входов; два прогона на одинаковых входах дают пустой diff. CLI: `node gen-pages.mjs [--config <path>] [--out-dir <path>] [--templates-dir <path>] [--generated-at <ISO-8601>]`; ошибка — stderr с именем поля/файла и exit != 0. Выходом инструмента `regenerate_pages` это не является: инструмент лишь запускает генератор и возвращает список страниц (см. §2).

**kit-status, вход:** фактически сгенерированное в `dist/`: наличие и `node --check` генератора `gen-pages.mjs`, страницы `index.html`/`doctor-report.html`/`<machine>-<service>.html` (существуют, непусты, без неразрешённых токенов, один общий `generated_at` с точностью до секунды), и `dist/doctor-report.json` (парсится, список машин точно равен списку конфига).
**kit-status, выход:** `dist/kit-status.json` (`schema_version:1`) с полями `status` (`ok`|`warning`|`error`, ложный ok запрещён: нет генератора/страниц/doctor или расхождение машин => `error`, exit 1; машина doctor в `error` при целых страницах => `warning`), `generated_at`, `config` (basename), `machines`, `machine_details[]` (`name`, `status`, `services[]` с `path` маршрута и `enabled`), `summary {machines, services, ok, error, disabled}`, `generator {file, status}`, `pages {dir, status, files[]}`, `doctor {file, status, summary}`, `errors[]`, `warnings[]`. Режимы: по умолчанию exit 0 при `ok`/`warning`, 1 при `error`; `--check-only` exit 0 только при `ok`. Отдельный `--serve` режим даёт HTTP `GET /status` (пересчёт с диска на каждый запрос; 200 при `ok`/`warning`, 503 при `error`, прочие пути 404) — это не инструмент MCP, в OPERATIONS описывается отдельно и не выставляется наружу без localhost-границы из комментария кода. Инструмент `get_status` возвращает ровно этот payload, добавляя `ok` по правилу `status != error`.

## 5. doctor (SW-E5.1/E5.3, I7) — OPERATIONS-факты

Трассировка: `doctor.mjs`, `DOCTOR-FORMAT.md` §2/§3/§6 (нормативный формат).

**Вход:** `kit.config.yaml`, валидируемый по `kit.schema.json` до любой пробы (включая семантику дублей имён из SW-E1.4 §3.2); `dist/paths.env` при наличии (`DIST_DIR` оттуда, иначе `paths.dist_dir` из конфига); `dist/upstreams.conf` при наличии (формат и грамматика — `UPSTREAMS-FORMAT.md`, наполнение discovery SW-E3.1). `secrets/` не читается.
**Проба:** настоящий TCP-connect до upstream `host:port` из `upstreams.conf` (`source`/`path` копируются из записи), иначе fallback шага `specific`: `machines[].host` + `machines[].services[].port` из конфига; не хватает host или port — запись сервиса `error` с текстом недостающего поля. `enabled=false` в конфиге или upstream — статус `disabled`, проба не делается. Недоступная машина не пропускается и не роняет генератор: ровно одна запись на каждую машину конфига со статусом `ok`|`error`|`disabled`.
**Выход:** атомарно `dist/doctor-report.json`: `{ schema_version:1, generated_at, config (basename), components {paths_env, upstreams_conf: ok|missing|error, gateway_core, errors[]}, machines[] {name, status, error|null, services[] {name, status, error|null, host, port, source, path}}, summary {machines, ok, error, disabled} }`, плюс при перезапуске аддитивное поле `restart` (см. ниже). В отчёте нет абсолютных путей и значений секретов; только basename'ы, slug'и и фактические из входов host/port/source.
**Режимы и exit:** по умолчанию exit 0 после записи отчёта, даже при машинах в `error` (отчёт и есть результат). `--check-only` — exit 0 только когда все включённые проверки машин и компонентов прошли (гейты SW-E7.1c/SW-E7.2). Невалидный конфиг — понятная ошибка со секцией/полем, exit != 0, stale-отчёт удаляется и новый не пишется: зелёным такой запуск не считается ни в одном режиме.
**Перезапуск (SW-E5.3):** флаг `--restart-gateway` (`--restart-timeout-ms`, default 50000, кап 60000): если первичная проба нашла ошибки включённых сервисов, ровно один раз запускается команда из env `KIT_RESTART_GATEWAY_CMD` (JSON-массив argv, без shell, сама команда никуда не пишется и не логируется; ожидается lifecycle-обёртка, стартующая gateway в фоне), затем перепробы до зелёного или исчерпания того же бюджета; ошибок нет — перезапуск пропускается (`not-needed`). Итог — поле `restart: {gateway: ok|error|not-needed, duration_ms, error}` только при флаге; ошибка перезапуска попадает и в `components.errors`, поэтому `--check-only` краснеет. Битый/отсутствующий env — запись `error`, не падение. Сигналов PID-ам с диска doctor не посылает. Приёмка «kill gateway -> doctor зелёный за 60 с» ограничена бюджетом по построению; D3 не обещает иного срока.

## 6. Что D3 вправе опубликовать из этого пакета

- OPERATIONS: цепочку `gen-pages -> doctor -> kit-status` в указанном порядке входов/выходов (§4/§5), режимы и exit-коды doctor, воспроизводимость gen-pages и правило «HTML только из шаблонов, doctor HTML только из JSON».
- API: ровно четыре инструмента §2 с их `inputSchema`, конверт результата и коды §3; wire-ограничение §1 дословно по смыслу, включая не-поддержку 2026-07-28.
- Troubleshooting-симптомы только из фактов выше: нет страниц -> запустить gen-pages; расхождение `generated_at` страниц -> перегенерировать; конфиг невалиден -> ошибка doctor называет поле, отчёт не пишется; машина без upstream/port -> запись `error` в doctor, не пропуск; `LAST_SERVICE`/`SERVICE_CONFLICT`/`PORT_CONFLICT` -> см. §3.
- Трассировка: каждая операция -> файл (`pages-mcp.mjs`/`config-api.mjs`/`gen-pages.mjs`/`kit-status.mjs`/`doctor.mjs`) и задача (SW-E2.4/SW-E1.4/SW-E2.2/SW-E2.3/SW-E5.1/SW-E5.3). Новые операции, поля и сроки — только через КУО.

## 7. Передача

Пакет передаётся ПУО software через КУО software и далее КУО docs -> ПУО docs (I10); прямые связи D1↔D3 не создаются. Готовность вверх не объявляется: сначала аудит отдела.

## Проверено

- Входы прочитаны целиком: `pages-mcp.mjs` (шапка-ограничение, `TOOLS`, `callTool`, HTTP-транспорт), `config-api.mjs` (протокол мутации, коды), `gen-pages.mjs` (входы/выходы/воспроизводимость/doctor-страница), `kit-status.mjs` (правило статуса, payload, `/status`), `doctor.mjs` + `DOCTOR-FORMAT.md` (режимы, формат, перезапуск), `EXT-Q1-mcp-spec.md` §3.1/§3.2/§4.1, формат передачи SW-HAND-1/SW-HAND-2.
- Каждая требуемая операция (`regenerate_pages`, `get_status`, `add_service`, `remove_service`, gen-pages, doctor) имеет вход, выход и трассировку к файлу; wire-ограничение 2025-11-25 зафиксировано в §1.
- Код не изменён, схема не правлена, коммит не сделан; по пакету проверено поиском: абсолютных путей, IP-адресов и значений секретов нет.

### Открытые вопросы

- Нет блокирующих для OPERATIONS/API. Поддержка MCP 2026-07-28 — отдельная задача upgrade (не дефект настоящего пакета); до неё D3 формулирует ограничение §1 как факт, а не как обещание roadmap.
