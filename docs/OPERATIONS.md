# OPERATIONS — эксплуатация Multfinite MCP Kit

Читатель: оператор, запускающий генерацию страниц, doctor-проверки
и перезапуск gateway после установки ([INSTALL](INSTALL.md)).

Статус: операторский раздел. Схема и код этим разделом не меняются.
Формат `dist/doctor-report.json` задаёт [reference/doctor-report-format.md](reference/doctor-report-format.md);
этот раздел описывает операторские действия, а не дублирует формат.
Термины — по [GLOSSARY](GLOSSARY.md); отказы и симптомы —
[TROUBLESHOOTING](TROUBLESHOOTING.md).

Границы: только относительные имена файлов, slug'и машин/сервисов и
`KIT_*` значения; абсолютных путей, IP-адресов и значений секретов
нет; `secrets/` операциями раздела не читается (политике секретов;
формату doctor-report).

## 1. Цепочка эксплуатации

```text
kit.config.yaml (валиден по kit.schema.json)
  -> resolve-env: dist/paths.env (KIT_*)
  -> gen-pages: страницы в dist (только из шаблонов)
  -> doctor: dist/doctor-report.json (пробы машин)
  -> gen-pages повторно при наличии doctor JSON (doctor-report.html)
  -> kit-status: dist/kit-status.json / GET /status
  -> pages-mcp: regenerate_pages / get_status / add_service / remove_service
```

Порядок doctor перед повторной генерацией принципиален: страница
doctor строится только из своего шаблона и готового
`dist/doctor-report.json` (реализации).

## 2. gen-pages (gen-pages, I4)

| Аспект | Факт | Трассировка |
|---|---|---|
| Вход | `kit.config.yaml` (секции `paths.dist_dir`, `machines[].services[]`: slug-имена и `enabled`; прочие ключи игнорируются) + три шаблона `templates/index.html.tmpl`, `templates/service.html.tmpl`, `templates/doctor-report.html.tmpl` (единственный источник HTML) + опционально готовый `dist/doctor-report.json` | реализация |
| Выход | В `paths.dist_dir` атомарно: `index.html`, `doctor-report.html` и `<machine>-<service>.html` на каждый сервис; сгенерированный HTML в git не коммитится. Подстановка `{{token}}` дословная, значения экранируются, кроме токенов `*_rows`; неразрешённый токен — падение, а не частичная страница | реализация |
| Маршрут и статус | `route_path` строится паттерном `/{machine}/{service}/mcp`; статус сервиса — из `enabled` (`ok`/`disabled`) | реализация |
| Страница doctor | Только из `doctor-report.html.tmpl` и `doctor-report.json`, когда он есть (`generated_at` дословно из JSON); когда JSON нет — детерминированные строки `configured` из конфига | реализация |
| Воспроизводимость | `generated_at` не wall-clock: `--generated-at`, иначе `SOURCE_DATE_EPOCH`, иначе новейшее время изменения входов; два прогона на одинаковых входах — пустой diff | реализация |
| CLI | `node gen-pages.mjs [--config <path>] [--out-dir <path>] [--templates-dir <path>] [--generated-at <ISO-8601>]`; ошибка — stderr с именем поля/файла и exit != 0 | реализация |

## 3. doctor (SW-E5.1/SW-E5.3, I7)

| Аспект | Факт | Трассировка |
|---|---|---|
| Вход | `kit.config.yaml`, валидируемый по `kit.schema.json` до любой пробы (включая семантику дублей имён); `dist/paths.env` при наличии (`DIST_DIR` оттуда, иначе `paths.dist_dir` из конфига); `dist/upstreams.conf` при наличии | реализация; формату doctor-report |
| Проба | Настоящий TCP-connect до upstream `host:port` из `upstreams.conf`, иначе fallback `specific`: `machines[].host` + `machines[].services[].port`; не хватает host или port — запись сервиса `error` с текстом недостающего поля. `enabled=false` — статус `disabled`, проба не делается. Ровно одна запись на каждую машину конфига | реализация; формату doctor-report |
| Выход | Атомарно `dist/doctor-report.json` по нормативному формату формату doctor-report (плюс аддитивное поле `restart` при перезапуске); без абсолютных путей и значений секретов | реализация |
| Exit по умолчанию | 0 после записи отчёта, даже при машинах в `error`: отчёт и есть результат, потребители читают статусы | реализация; формату doctor-report |
| `--check-only` | Exit 0 только когда все включённые проверки машин и компонентов прошли (гейт) | реализация; формату doctor-report |
| Невалидный конфиг | Понятная ошибка со секцией/полем, exit != 0, stale-отчёт удаляется, новый не пишется; зелёным не считается ни в одном режиме | реализация; формату doctor-report |

### Перезапуск gateway (SW-E5.3)

| Аспект | Факт | Трассировка |
|---|---|---|
| Когда | Флаг `--restart-gateway`: если первичная проба нашла ошибки включённых сервисов, ровно один раз запускается команда из `KIT_RESTART_GATEWAY_CMD` (JSON-массив argv, без shell; команда никуда не пишется и не логируется), затем перепробы до зелёного или исчерпания бюджета. Ошибок нет — перезапуск пропускается (`not-needed`) | реализация; формату doctor-report §6 |
| Бюджет | `--restart-timeout-ms`, default 50000, кап 60000 — общий на команду и перепроверки; приёмка «kill gateway → doctor зелёный за 60 с» ограничена этим бюджетом по построению | реализация |
| Отчёт | Поле `restart: {gateway: ok\|error\|not-needed, duration_ms, error}` только при флаге; ошибка перезапуска — также в `components.errors`, поэтому `--check-only` краснеет. Битый/отсутствующий env — запись `error`, не падение. Сигналов процессам по PID doctor не посылает | реализация; формату doctor-report §6 |

## 4. kit-status (kit-status)

| Аспект | Факт | Трассировка |
|---|---|---|
| Вход | Фактически сгенерированное в `dist/`: наличие и `node --check` генератора, страницы (существуют, непусты, без неразрешённых токенов, один общий `generated_at` с точностью до секунды) и `dist/doctor-report.json` (список машин точно равен списку конфига) | реализация |
| Выход | `dist/kit-status.json` (`schema_version:1`): `status` (`ok`\|`warning`\|`error`), `generated_at`, `config` (basename), `machines`, `machine_details[]`, `summary`, `generator`, `pages`, `doctor`, `errors[]`, `warnings[]`. Ложный ok запрещён: нет генератора/страниц/doctor или расхождение машин → `error`, exit 1; машина doctor в `error` при целых страницах → `warning` | реализация |
| Режимы | По умолчанию exit 0 при `ok`/`warning`, 1 при `error`; `--check-only` — exit 0 только при `ok` | реализация |
| `--serve` | Отдельный HTTP-режим: `GET /status` (пересчёт с диска на каждый запрос; 200 при `ok`/`warning`, 503 при `error`, прочие пути 404). Это не инструмент MCP и не выставляется наружу без localhost-границы из комментария кода | реализация |

## 5. pages-mcp как эксплуатационная поверхность (SW-E2.4)

- Жизненный цикл: `initialize` → `notifications/initialized` →
  `tools/list` → `tools/call`. Ровно четыре инструмента:
  `regenerate_pages`, `get_status`, `add_service`, `remove_service`
  (реализации). wire-ограничение: поддерживается семантика MCP
  2025-11-25; ревизия 2026-07-28 не реализована — отдельная
  upgrade-задача, не дефект настоящего раздела (реализации, §6
  «Открытые вопросы»).
- `regenerate_pages`/`get_status` конфиг не пишут никогда;
  `add_service`/`remove_service` пишут только через config-API
  (fail-closed протокол, коды ошибок — реализации; операционные
  отказы — [TROUBLESHOOTING §5](TROUBLESHOOTING.md)).
- Конверт результата инструмента: `content[0].text` = JSON,
  тот же объект в `structuredContent`, `isError` = не-ok
  (реализации).

## 6. Что раздел честно не покрывает

| Тема | Статус | Источник |
|---|---|---|
| Поддержка MCP 2026-07-28 (`server/discover`, `_meta` versions, без сессий) | Открытое ограничение; upgrade — отдельная задача (кандидат TS SDK v2 по исследованию MCP-спеки); текущий сервер stdlib-only | реализация |
| Журнал именно auth-решений (кто/когда пытался с ключом) | Пробел `[Г]` по реализации: в фактах нет, раздел не изобретает | реализация |
| Лимиты перебора ключа / защита от отказа при ротации | Частично `[Г]`/`[П]` по реализации; ротация реализована по rotate-key, лимиты в фактах не описаны | реализация |

## Проверено

- Входы прочитаны целиком: `OPERATIONS.md`,
  `reference/doctor-report-format.md`, `SECURITY.md` (пробелы §6).
- Прежняя заглушка OPERATIONS заменена фактами реализации §§4–5;
  каждая операция выше трассируется к файлу и реализации.
- Поиск по файлу: абсолютных путей, IP-адресов и значений секретов
  нет; `secrets/` не тронут; код не изменён.
- `mkdocs build --strict` — см. отчёт задачи T-DOCS-E62-TROUBLESHOOTING.
