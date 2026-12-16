# CI-каркас (SW-E7.1a, интерфейс I8 ч. 1; гейт doctor — SW-E7.1c, ч. 3; скелетные гейты — SW-E7.1b, ч. 2)

Локальный прогон (один из вариантов, эквивалентны):

- `node ci/run-local.mjs` — основной раннер (Node ≥ 18, без npm-зависимостей);
- `sh ci/run-local.sh`;
- `pwsh -NoProfile -File ci/run-local.ps1`.

GitHub Actions: `.github/workflows/ci.yml` (linux + windows jobs), те же гейты.

## Гейты

| Гейт | Чем | Что проверяет | Exit 0 |
|---|---|---|---|
| ajv | `ajv-cli` при наличии; иначе `ci/validate-config.py` (PyYAML + jsonschema, та же схема) | `kit.config.yaml`, `kit.config.example.yaml` против `kit.schema.json` | валиден |
| no-abs-paths | `ci/no-abs-paths.mjs` | абсолютные пути (Windows drive, UNC, unix-префиксы) и IPv4-литералы в `scan_roots` из `gates.json` | нарушений нет |
| shellcheck | `shellcheck` по PATH | `*.sh` в путях `gates.json` | замечаний нет |
| pwsh-lint | PSScriptAnalyzer | `*.ps1` в путях `gates.json` | замечаний нет |
| doctor-check | `node doctor.mjs --check-only` (SW-E5.1) | живые TCP-пробы машин/сервисов и компонентов задеплоенного кита; exit 0 только если все включённые проверки прошли (`reference/doctor-report-format.md` §2) | exit 0 у doctor |
| doctor-gate-test | `ci/test-doctor-gate.mjs` | fixture-кит во временном каталоге ОС: зелёное направление (loopback-listener поднят → `--check-only` exit 0, `summary.ok=1`) и красное (listener закрыт → exit != 0, отчёт записан с error-записью) | оба направления ведут себя как ожидалось |
| gen-pages-repro | `ci/test-gen-pages-repro.mjs` (SW-E7.1b) | fixture-кит во временном каталоге под корнем репозитория: настоящий `gen-pages.mjs` запускается дважды с разрывом >1 с; сверяются SHA-256 всех сгенерированных `.html` | diff пуст (все страницы побайтно идентичны), exit 0 |
| mkdocs-strict | `mkdocs build --strict` (SW-E7.1b); `mkdocs` на PATH, иначе `python -m mkdocs` | скелет волны 2 (`mkdocs.yml`, T-DOCS-W2-SKEL): сборка документации со строгими предупреждениями | exit 0; без инструмента локально — явный `SKIP` |

Отсутствующий локально инструмент = `SKIP` с явной строкой в выводе (нефальсифицируемый пропуск); в CI инструменты ставятся шагами workflow, там SKIP означает ошибку конфигурации. Итоговый exit раннера ≠ 0 iff есть FAIL.

## Гейт doctor --check-only (SW-E7.1c, I8 ч. 3)

Живой гейт `doctor-check` запускает `node doctor.mjs --check-only` (формат и семантика exit — `reference/doctor-report-format.md` §2, SW-E5.1) в двух случаях:

1. кит задеплоен — присутствует маркер из `gates.json` (`doctor.deployed_marker`, по умолчанию `dist/paths.env` от resolve-env SW-E1.2);
2. гейт форсирован явно: флаг `--doctor` у раннера (`node ci/run-local.mjs --doctor`; пробрасывается обёртками `ci/run-local.ps1` / `.sh`) или env `KIT_DOCTOR_CHECK_ONLY=1` (имя — `doctor.force_env`).

Иначе — явный `SKIP doctor-check` с причиной: в голом чекауте/CI-runner'е деплоя нет, достижимых машин нет, и безусловный живой `--check-only` был бы вечно красным не по делу (коммитная конфигурация машин без портов честно даёт error-записи, см. `reference/doctor-report-format.md` §5). Форсированный гейт против незадеплоенного кита = `FAIL` (exit 1) — это и есть красное направление. Зелёное направление на эмуляции хоста форсирует SW-E7.2 (test-deploy): там `doctor --check-only` exit 0 именно на эмуляции.

Независимый от деплоя `doctor-gate-test` всегда гоняется в пайплайне и доказывает обе стороны контракта на fixture-ките (реальный `doctor.mjs`, loopback-listener теста собран из частей, живёт только в генерируемых файлах временного каталога). Полный e2e-набор проб по трём оболочкам — `tests/test-doctor.mjs` (SW-E5.1).

## Скелетные гейты SW-E7.1b (I8 ч. 2; только S2, приёмка v4)

- **gen-pages-repro**: `ci/test-gen-pages-repro.mjs` копирует настоящий `gen-pages.mjs`, `templates/` и `kit.config.yaml` во временный каталог под корнем репозитория (тот же rationale, что у `tests/test-gen-pages.mjs`: WSL bash может не видеть временные каталоги других дисков), запускает генератор дважды через >1 с и требует пустой diff по SHA-256 всех `.html`. Красное направление — любое отличие или неуспешный прогон → exit != 0 (гейт сфальсифицируем по построению, как doctor-gate-test).
- **mkdocs-strict**: `mkdocs build --strict -f mkdocs.yml` на скелете волны 2. Инструмент ищется как `mkdocs` на PATH, иначе `python -m mkdocs`; нет обоих — явный `SKIP` локально, а GitHub Actions ставит `mkdocs` шагами workflow, там SKIP означает ошибку конфигурации. Понижения validation для легаси-якорей и ссылки `../README.md` живут в самом `mkdocs.yml` до T-DOCS-W4-FINAL и гейтом не ослабляются.
- **MIGRATION без pending здесь нет намеренно**: по приёмке v4 гейт «MIGRATION.md без pending» перенесён из S2 в SW-E7.FIN и включается только после финального реестра T-MIG-W5-REG. В S2 черновик `docs/MIGRATION.md` с pending-статусами — нормальное состояние, а не предмет этого гейта.

## Негативный тест no-abs-paths (приёмка v4)

`ci/test-no-abs-paths.mjs` генерирует фикстуры во временном каталоге во время прогона (в репозиторий не коммитятся, литеральных абс. путей/IP в исходниках теста нет):

1. файл с Windows-абс. путём, unix-абс. путём и IPv4 → чекер обязан упасть (exit ≠ 0);
2. `templates/page.html.tmpl` с абс. путём → allowlist `templates/*.tmpl` (`gates.json`), чекер обязан пройти (exit 0);
3. чистый относительный файл → exit 0.

## Область сканирования и allowlist

- `scan_roots`: `kit.config.yaml`, `kit.config.example.yaml`, `kit.schema.json`, `ci/`, `templates/`. Legacy-деревья (`windows/`, `linux/`, `common/`) входят в область через handover по I9, когда соответствующие линии принесены в конвенции D1 — расширять список в `gates.json`, а не в коде чекеров.
- Allowlist: `templates/*.tmpl` — единственный источник HTML (I4); плейсхолдеры внутри шаблонов принадлежат линии pages (SW-E2.1).
- Всегда пропускаются: `.git/`, `node_modules/`, `dist/`, `secrets/` (чекер секреты не читает), бинарные файлы.

## Проверено (локальный прогон)

Проверено 2026-12-14 (SW-E7.1a): `node ci/run-local.mjs` → exit 0, `SUMMARY pass=3 skip=2 fail=0` (skip: shellcheck/PSScriptAnalyzer отсутствуют локально; в CI ставятся workflow). Тот же результат через `pwsh -File ci/run-local.ps1`; через `sh ci/run-local.sh` в WSL → exit 0 (`pass=2 skip=3`, python-deps отсутствуют). Настоящий `ajv-cli@3 validate` по обоим конфигам → `valid`, exit 0.

Проверено 2026-12-14 (SW-E7.1c): `node ci/run-local.mjs` → exit 0, `SUMMARY pass=4 skip=3 fail=0` (doctor-check = явный SKIP без деплоя, doctor-gate-test = PASS в обе стороны); тот же exit 0 через `pwsh -File ci/run-local.ps1` и `sh ci/run-local.sh`. Форс `KIT_DOCTOR_CHECK_ONLY=1 node ci/run-local.mjs --doctor` на незадеплоенном ките → `FAIL doctor-check exit=1`, раннер exit 1; временный маркер `dist/paths.env` сам включил живой гейт (components ok, машины error → FAIL, маркер убран после прогона). Зелёное `--check-only` exit 0 доказано fixture-гейтом на поднятом loopback-listener'е.

Проверено 2026-12-14 (SW-E7.1b): `node ci/run-local.mjs` → exit 0, `SUMMARY pass=6 skip=3 fail=0` (skip: shellcheck/PSScriptAnalyzer отсутствуют локально, doctor-check без деплоя; gen-pages-repro PASS — 5 страниц побайтно идентичны в двух прогонах, mkdocs-strict PASS на скелете с локально установленным `python -m mkdocs` 1.6.1). Тот же exit 0 через `pwsh -File ci/run-local.ps1`. Временные fixture-каталоги после прогонов не остаются.
