# SW-INV-1 — Инвентаризация текущего kit-gateway (Q-PVU-7)

Роль: Executor | Executor, отдел software. Задача: SW-INV-1, входы для SW-E3.2 и SW-E5.3.
Режим: только чтение и записка; код, схема конфига и `secrets/` не менялись и не читались.
Источники указаны относительными путями репозитория; значений секретов, абсолютных путей и IP нет.

## Ответ одной строкой

Отдельного компонента с именем `kit-gateway` в репозитории нет: это имя встречается только в постановке вопроса Q-PVU-7 [`SEMANTIC-MAP.md`, строка 78; `SOFTWARE-DEPARTMENT-PLAN.md`, строка 29]. Фактически роль шлюза исполняет один общий Node-модуль `windows/gateway.mjs` в двух обёртках: LOCAL (нативно на Windows и Linux) и GLOBAL (контейнерный сервис `gateway`). Фронтального nginx с маршрутом `/{machine}/{service}/mcp` в текущем коде нет — это целевой маршрут карты [`SEMANTIC-MAP.md`, строка 42], а не текущее состояние.

## Факты

| # | Факт | Источник |
|---|---|---|
| F1 | Имя `kit-gateway` в отслеживаемых файлах встречается только в `SEMANTIC-MAP.md:78` (Q-PVU-7) и `SOFTWARE-DEPARTMENT-PLAN.md:29` (сама задача SW-INV-1); файла или сервиса с таким именем нет, `git ls-files` его не находит | `SEMANTIC-MAP.md`, `SOFTWARE-DEPARTMENT-PLAN.md`, `git ls-files` |
| F2 | Ядро шлюза — `windows/gateway.mjs` (344 строки в рабочей копии; номера строк фактов F2–F7 сверены с текущим файлом при фиксе B-1 D-2), экспортирует `startGateway(...)`; это единственный такой экспорт модуля | `windows/gateway.mjs:108` |
| F3 | Маршрут данных: `/servers/<server-id>/mcp`; сегмент id — строчный slug с дефисами | `windows/gateway.mjs:163` |
| F4 | Контур управления отделён от данных: `GET /_mcpkit/status` и `POST /_mcpkit/stop` требуют заголовок `X-Mcpkit-Control`, отличным от ключа данных; без него — `401` | `windows/gateway.mjs:152-161` |
| F5 | Данные требуют заголовок `X-API-Key`; несовпадение — `401`. Для локальных (spawn) серверов во внутренний прокси подставляется отдельный внутренний ключ, для upstream — ключ запроса не пробрасывается | `windows/gateway.mjs:162`, `windows/gateway.mjs:174-175` |
| F6 | Слушатель — HTTP или HTTPS в зависимости от настроек TLS в конфиге; адрес и порт берутся из настроек, а не из кода маршрута | `windows/gateway.mjs:192-197` |
| F7 | Готовность spawn-сервера проверяется настоящим MCP `initialize` с отдельным внутренним ключом, а не только открытым сокетом | `windows/gateway.mjs:50-87` |
| F8 | LOCAL-обёртка: `windows/local-kit.mjs` импортирует `startGateway`, собирает спецификации серверов и передаёт ключи и настройки; шлюз на Linux запускается тем же модулем через `serve` | `windows/local-kit.mjs:6`, `windows/local-kit.mjs:134-138`, `common/local-control.mjs:150` |
| F9 | Linux LOCAL — тот же аутентифицированный нативный шлюз, что на Windows; управление не убивает PID «с диска» без аутентификации шлюза | `common/local-control.mjs:2`, `common/local-control.mjs:111-115`, `common/local-control.mjs:182` |
| F10 | GLOBAL-обёртка: `common/global/global-kit.mjs` импортирует тот же модуль как `./gateway.mjs`, задаёт спецификации (stdio-команды и sidecar-upstream с host/port/path) и вызывает `startGateway`; собранный образ копирует оба файла (`common/global/Dockerfile`, `COPY gateway.mjs global-kit.mjs`) | `common/global/global-kit.mjs:3`, `common/global/global-kit.mjs:42`, `common/global/Dockerfile` |
| F11 | В Compose сервис называется `gateway` (не `kit-gateway`); публикуется только он и только на loopback хоста; MetaMCP подключается к отдельной клиентской сети, sidecar-сервисы к ней не присоединяются | `common/global-compose.yml:7-33` |
| F12 | При сборке GLOBAL `common/stack.mjs` копирует в private build-каталог те же три файла: Dockerfile, `global-kit.mjs`, `gateway.mjs`; список источников зафиксирован в `KIT_BUILD_FILES` | `common/stack.mjs:223` (список копирования), `common/stack.mjs:470-472` |
| F13 | Единственный nginx в текущем наборе — `llm-proxy` (официальный образ, без собственного образа сборки): прокси к LLM/эмбеддингам для Graphiti/Cognee, а не маршрутизация MCP вида `/{machine}/{service}/mcp` | `common/global-compose.yml:52-64`, `docs/independent-installation.md:293` |
| F14 | Состав GLOBAL/LOCAL наборов и имена регистрации — в `common/registration-manifest.mjs`; версии/образы закреплены в манифестах и Compose, а не в `kit.config.yaml` | `README.md:41` |
| F15 | Целевых артефактов E1–E5 в репозитории ещё нет: `git ls-files` не находит `kit.config.yaml`, `resolve-env.*`, `resolve-hosts`, `dist/upstreams.conf`, doctor, gen-pages, pages-mcp, kit-status и каталога `secrets/` | `git ls-files` (поиск по именам) |
| F16 | Текущее состояние дерева не является чистым снимком HEAD: на момент инвентаризации `git status --short` показывал 21 изменённую/неотслеживаемую запись (включая планы отделов), HEAD — коммит `188256e` | `git status --short`, `git log -1` |
| F17 | Тесты шлюза: аутентификация, маршрутизация независимых MCP-сессий и остановка дочерних процессов; требование TLS или явного VPN/туннеля для публичного слушателя; аутентификация управляющих запросов по TLS | `tests/test-windows-gateway.mjs:33`, `tests/test-windows-gateway.mjs:115-120` |

## Что это значит для зависимых задач

- SW-E3.2 (mDNS + разрешение хостов в gateway): точек интеграции две, а не одна. Для GLOBAL upstream-цели уже выражены как sidecar-спецификации с host/port/path в `common/global/global-kit.mjs` (`sidecar(...)`), но заполняются статически при старте процесса, а не из `dist/upstreams.conf`. Для LOCAL спецификации собираются в `windows/local-kit.mjs`. Единого резолвера машин в коде нет.
- SW-E5.3 (перезапуск из doctor): «убить gateway» означает разные вещи по типам установки — контейнерный сервис Compose для GLOBAL (`restart: unless-stopped`, ручной перезапуск через doctor ещё предстоит спроектировать) и нативный процесс с start/stop/status в `common/local-control.mjs` для LOCAL. Ядро уже даёт управляющие `status`/`stop`, но операции `start`/`restart` живут в обёртках жизненного цикла, а не в ядре.
- Маршрут `/{machine}/{service}/mcp` из карты — проектное решение под будущий фронтальный слой; текущий публичный контракт — `/servers/<server-id>/mcp` на каждый экземпляр шлюза (F3). Это расхождение с целевой схемой нужно явно решить до SW-E3.2/SW-INT-2.

## Открытые вопросы (не разрешены этой запиской)

1. Q-PVU-7 по существу: «текущий kit-gateway» — это (а) существующее ядро `windows/gateway.mjs`, которое надо только инвентаризировать, или (б) будущий фронтальный компонент перед ним (nginx/gateway по карте I3)? От ответа зависит, куда встанет mDNS-регистрация в SW-E3.2.
2. Каким машинам/экземплярам соответствуют «3 машины» из приёмок E3/E5, и где на каждой живёт свой экземпляр шлюза (LOCAL-нативный или GLOBAL-контейнер)?
3. Рантайм-состояние развёрнутых шлюзов (запущены ли, какие версии) этой запиской не проверялось: инвентаризация выполнена по коду репозитория, без проб к живым машинам.
4. Для SW-E5.3: какой именно процесс/контейнер доктор вправе перезапускать на каждой машине и каким каналом (управляющий эндпоинт ядра, Compose, служба автозапуска), чтобы уложиться в критерий «зелёный за 60 с»?
5. Сохраняется ли публичный маршрут `/servers/<id>/mcp` как есть под фронтальным слоем, или целевой `/{machine}/{service}/mcp` его заменяет (тогда меняется контракт для зарегистрированных записей MetaMCP)?

## Проверено

- `git ls-files` — весь отслеживаемый состав; файла `kit-gateway`, `kit.config.yaml`, `dist/`, `secrets/` в индексе нет (F1, F15).
- Поиск по всему дереву: `kit-gateway` — только 2 вхождения в документах плана; `gateway` — ядро и две обёртки (F2–F12); `nginx` — только `llm-proxy` (F13).
- Прочитаны заголовки/точки вызова: `windows/gateway.mjs`, `windows/local-kit.mjs`, `common/local-control.mjs`, `common/global/global-kit.mjs`, `common/global/Dockerfile`, `common/global-compose.yml`, фрагменты `common/stack.mjs`, `tests/test-windows-gateway.mjs`, `README.md`, `docs/independent-installation.md`.
- `secrets/` не трогался и не читался; в записке нет секретов, абсолютных путей и IP-адресов; правок кода нет (единственный новый файл — эта записка).
