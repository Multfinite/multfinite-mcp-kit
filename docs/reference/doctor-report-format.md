# Формат `dist/doctor-report.json` (SW-E5.1, интерфейс I7 ч.1)

Роль: Executor | Executor, отдел software (D1), линия doctor. Задача SW-E5.1.
Статус: формат заморожен в этой редакции; HTML-версия — SW-E5.2 (см. §4), перезапуск — SW-E5.3 (§6).

## 1. Генератор и вход

- Генератор: `doctor.mjs` (ядро) + обёртки `doctor.ps1` / `doctor.sh`
  (тот же приём, что `resolve-env` SW-E1.2: Node ищется через
  `-NodeBin`/`--node-bin`, `KIT_NODE_BIN` или PATH; нет Node — понятная
  ошибка с именем инструмента, exit != 0).
- Входы: `kit.config.yaml` (I1, валидируется по `kit.schema.json`),
  `dist/paths.env` (I2, SW-E1.2; если есть — `DIST_DIR` оттуда, иначе
  `paths.dist_dir` из конфига), `dist/upstreams.conf`
  (формат `UPSTREAMS-FORMAT.md`, SW-E1.3; наполнение — SW-E3.1).
- Факты SW-INV-1: отдельного `kit-gateway` нет (F1); ядро шлюза —
  `windows/gateway.mjs` (F2). Doctor проверяет его присутствие как
  компонент, а доступность машин — настоящими TCP-пробами до upstream,
  а не по наличию файла.
- `secrets/` не читается. В отчёте нет абсолютных путей и значений
  секретов: только имена файлов (basename), slug'и и фактические
  host/port/source из `upstreams.conf`/конфига.

## 2. Режимы и коды выхода

| Режим | Поведение | Exit |
|---|---|---|
| по умолчанию | записать отчёт атомарно (tmp + rename в том же каталоге) | 0 после записи, даже при машинах в ошибке: отчёт и есть результат, потребители читают статусы |
| `--check-only` | тот же отчёт + гейт для CI (SW-E7.1c) | 0 только если все включённые проверки машин и компонентов прошли, иначе != 0 |
| невалидный конфиг | ошибка в stderr с секцией/полем (JSON-путь вида `machines[1].services[0].port`), stale-отчёт удаляется, новый не пишется | != 0 |

Невалидный конфиг — это: не парсится YAML-подмножеством конфигов кита,
не проходит `kit.schema.json` (включая условное требование
`auth.key_env`/`auth.secret_file` при `mode: api_key`), дубли имён
машин/сервисов (семантика config-API, SW-E1.4 §3.2 — поверх схемы).
Зелёным такой запуск не считается ни в одном режиме.

## 3. Схема записи

```text
report      := { schema_version: 1, generated_at, config,
                 components, machines[], summary }
components  := { paths_env: ok|error, upstreams_conf: ok|missing|error,
                 gateway_core: ok|error, errors: string[] }
machines[]  := ровно одна запись на каждую машину конфига (в коммитном
               kit.config.yaml — ровно 3: host, workstation, wsl-debian)
  { name, status: ok|error|disabled, error: string|null, services[] }
services[]  := { name, status: ok|error|disabled, error: string|null,
                 host, port, source, path }
summary     := { machines, ok, error, disabled }
```

Правила проб:

1. Запись upstream есть — проба до `host:port` из `dist/upstreams.conf`,
   `source`/`path` копируются из записи (формат I3).
2. Записи нет — fallback шага `specific` (I3): `machines[].host` +
   `machines[].services[].port` из конфига; не хватает host или port —
   запись сервиса `error` с текстом, какого поля не хватает. Пропусков
   машин нет: недоступная машина = запись с ошибкой.
3. `enabled=false` (конфиг или upstream) — статус `disabled`, проба не
   делается и недоступностью не считается (как в `UPSTREAMS-FORMAT.md` §4.4).
   Машина `disabled`, только если выключены все её сервисы.
4. Битый `upstreams.conf` (нет заголовка версии, строка вне грамматики,
   дубль пары, порт вне 1..65535) — ошибки перечислены в
   `components.errors`, `upstreams_conf: error`; машины при этом всё
   равно получают записи (fallback по п.2), отчёт не падает.
5. Нет `dist/paths.env` — `components.paths_env: error` с пояснением;
   `DIST_DIR` берётся из конфига. Нет `windows/gateway.mjs` —
   `gateway_core: error` (SW-INV-1 F2).

Пример одной записи (placeholder-значения):

```json
{
  "name": "host",
  "status": "error",
  "error": "host/example-service: not resolved by discovery: missing port (no dist/upstreams.conf entry and no machines[].services[].port)",
  "services": [
    { "name": "example-service", "status": "error", "error": "...",
      "host": null, "port": null, "source": null, "path": "/host/example-service/mcp" }
  ]
}
```

## 4. Границы задачи

- HTML из шаблона — SW-E5.2 (I7 ч.2, выполнено): `gen-pages` строит
  `dist/doctor-report.html` только из `templates/doctor-report.html.tmpl`
  и этого JSON — `generated_at` дословно из JSON, summary из объектов
  `summary`/`components`, по строке на проверку компонента
  (`paths_env`/`upstreams_conf`/`gateway_core`) и на сервис машины;
  overall `error` при любой ошибке, иначе `warning` при `missing`/
  `disabled`-классе, иначе `ok`. Перезапуск компонентов — SW-E5.3.
- Сгенерированный `dist/doctor-report.json` — runtime-артефакт в `dist/`
  рядом с `dist/paths.env`, в репозиторий не коммитится (см. `.gitignore`).
- Потребители (SW-E5.2, SW-E7.1c, kit-status) читают этот формат и
  ссылаются на настоящий документ; собственные копии формата запрещены —
  расхождение = change-request через ПУО D1.

## 5. Проверено

- `tests/test-doctor.mjs` на node/ps1/sh: ровно 3 записи machines;
  недоступная машина — запись с ошибкой; достижимая через
  `upstreams.conf` — `ok`; невалидный конфиг (`machines[1].name`,
  `...port: 70000`, `auth.key_env`) — exit != 0 с именем поля и без
  stale-отчёта; `--check-only` различает зелёный/красный.
- Реальный прогон по коммитному конфигу записан в отчёте задачи:
  машины без upstream/port честно в ошибке, не в пропуске.
- `secrets/` не трогался и не читался; в новых файлах нет абсолютных
  путей, IP-литералов и значений секретов (loopback-хост теста собран
  из частей и живёт только в генерируемых test-kit файлах `dist/`).

## 6. Перезапуск компонентов (SW-E5.3, интерфейс I7 ч.3)

- Флаг `--restart-gateway` (ps1: `-RestartGateway`, sh: `--restart-gateway`):
  если первичная проба нашла включённые сервисы в `error`, doctor один раз
  запускает команду перезапуска и перепроверяет до зелёного или до бюджета.
  Если ошибок нет — перезапуск не делается (`not-needed`).
- Команда берётся из env `KIT_RESTART_GATEWAY_CMD` — JSON-массив строк
  (argv), запускается без shell и никуда не пишется в отчёт. Ожидается, что
  команда жизненного цикла сама стартует gateway в фоне и завершается
  (LOCAL: `gateway-restart`; GLOBAL: Compose restart сервиса gateway —
  SW-INV-1). Doctor не посылает сигналы PID-ам с диска.
- Бюджет: `--restart-timeout-ms` (по умолчанию 50000, максимум 60000) —
  общий на команду и все перепроверки; приёмка «kill gateway -> doctor
  зелёный за 60 с» ограничена этим бюджетом по построению.
- Отчёт: аддитивное поле верхнего уровня `restart` только при флаге:
  `{ gateway: ok|error|not-needed, duration_ms, error }` (без путей и
  команд). Ошибка перезапуска также попадает в `components.errors`, поэтому
  `--check-only` не зелёный. Отсутствие/битый `KIT_RESTART_GATEWAY_CMD` —
  запись `error` в отчёте, не падение генератора.
