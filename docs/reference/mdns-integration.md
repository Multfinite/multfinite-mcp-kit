# SW-E3.2 — mDNS-интеграция разрешения хостов с gateway (I3, часть 2)

Роль: Executor | Executor, отдел software. Входы: SW-E3.1 (`resolve-hosts`), SW-INV-1, `kit.config.yaml`.
Границы: `secrets/` не трогался; в трекаемых файлах нет абсолютных путей, IP и секретов (все значения — только из runtime-окружения/конфига вызывающего).

## Что сделано

| Артефакт | Роль |
|---|---|
| `windows/mdns-publish.mjs` | Ядро: регистрация/дерегастрация `_kit._tcp`, браузер видимости, CLI `publish`/`browse`/`verify` |
| `windows/gateway.mjs` | Хук жизненного цикла: регистрация после `listen`, дерегастрация первой в `close()`; состояние в `snapshot().mdns` |
| `common/global/Dockerfile`, `common/stack.mjs` (`KIT_BUILD_FILES`) | Новый модуль добавлен в GLOBAL-сборку, иначе импорт в образе отсутствует |
| `tests/test-mdns-publish.mjs` | Тесты жизненного цикла (см. «Проверено») |

## Контракт

- Публикуется один сервис на экземпляр gateway: тип `_kit._tcp`, имя `kit-<machine>` (машина из конфига — slug), SRV-порт = фактический порт слушателя, TXT: `machine=<machine>`, `port=<port>`, `instance=<instanceId>`.
- Издатель по платформе: Linux — `avahi-publish-service -s <name> _kit._tcp <port> k=v…`; macOS/Windows — `dns-sd -R <name> _kit._tcp local <port> k=v…`. Запись живёт, пока жив издатель-процесс; его завершение = дерегастрация.
- Браузер видимости: Linux — `avahi-browse -t _kit._tcp`; macOS/Windows — `dns-sd -B _kit._tcp local`.
- Включение (opt-in, по умолчанию выключено — существующее поведение gateway не меняется): опция `mdns: { machine, name?, txt?, command?, graceMs? }` в `startGateway` или `settings.mdns`, либо среда `KIT_MDNS_ENABLED=1` + `KIT_MDNS_MACHINE=<slug>` (машина также берётся из `settings.mdnsMachine`/`hostId`). Переопределение бинаря издателя — только runtime-переменная `KIT_MDNS_PUBLISH_CMD`.
- Отсутствие издателя/браузера — **warning, не отказ**: gateway стартует, `snapshot().mdns.status = 'warning'` с причиной; разрешение хостов уходит в следующий шаг порядка I3 (`specific`/`fallback`) по SW-E3.1.
- Связка с разрешением 3 машин: `mdnsEnvVarsForMachines(['host','workstation','wsl-debian'])` даёт `KIT_MDNS_HOST_HOST=host.local`, `KIT_MDNS_HOST_WORKSTATION=workstation.local`, `KIT_MDNS_HOST_WSL_DEBIAN=wsl-debian.local` — это ровно шаг 2 (`mdns`) в `resolve-hosts`, ниже env-override и выше `specific`. Вызывающий код ставит эти переменные после подтверждения видимости записи браузером; сам `resolve-hosts` не менялся.

## Живая проверка на машине с mDNS-стеком (приёмка v4)

На хосте разработки avahi/dns-sd отсутствуют, поэтому видимость проверялась на фейковом издателе (см. ниже); на машине с `avahi-utils` (Linux) / Bonjour (Windows/macOS):

```sh
# 1) регистрация отдельным процессом (или стартом gateway с включённым mdns)
node windows/mdns-publish.mjs publish --machine host --port <gateway-port> &
# 2) видимость
avahi-browse -t _kit._tcp            # Linux: есть kit-host
node windows/mdns-publish.mjs verify --machine host   # exit 0 = видна запись kit-host
dns-sd -B _kit._tcp local            # macOS/Windows-эквивалент
# 3) остановка издателя (SIGINT/SIGTERM) -> дерегастрация
node windows/mdns-publish.mjs verify --machine host   # exit 1 = записи нет
```

CLI `publish` печатает строки `mdns-registered`/`mdns-deregistered` (JSON) и завершается с кодом 0 после дерегастрации.

## Проверено

- `node --test tests/test-mdns-publish.mjs` — 5/5: имена/TXT/argv для linux+darwin/win32; регистрация видна фейковому браузеру, после `close()` издатель завершён и записи нет; отсутствующий издатель — понятная ошибка; gateway с `mdns` регистрирует `kit-host` на старте (`snapshot().mdns.status='registered'`, порт = фактический) и дерегистрирует при `close()`; gateway без конфига — `status='disabled'`, поведение прежнее.
- `node --test tests/test-windows-gateway.mjs` — 3 pass, 1 skip (нет `MCP_PROXY_CLI`); регрессий нет.
- `node tests/test-resolve-hosts.mjs` — все проверки SW-E3.1 зелёные (порядок env→mDNS→specific→fallback не тронут).
- `node --check` по `windows/mdns-publish.mjs`, `windows/gateway.mjs`, `common/stack.mjs` — чисто.
- CLI `verify` на хосте без браузера: exit 1 с понятной причиной (`spawn dns-sd ENOENT`) — отсутствие инструмента не маскируется под «не видна».

## Открытые вопросы / честные ограничения

1. **Живая видимость не доказана на хосте разработки**: avahi-utils/dns-sd там нет (проверено; в WSL набора avahi тоже нет). Жизненный цикл доказан на фейковом издателе/браузере через те же spawn/kill/browse пути кода; команды живой проверки — выше. Приёмку «видна avahi-browse после старта» окончательно закрывает прогон на машине с mDNS-стеком (следующая волна/интеграция SW-INT-1).
2. GLOBAL-образ: в контейнер добавлен только модуль; внутри контейнера издателя mDNS нет, поэтому для GLOBAL публикация имеет смысл лишь на хосте/host-network (решение за включающим: по умолчанию выключено, при отсутствии издателя — warning+fallback).
3. Имя хоста `<machine>.local` в шаге `mdns` у `resolve-hosts` предполагает, что каждая из 3 машин публикует своё mDNS-имя хоста (Avahi/Bonjour по умолчанию); запись `_kit._tcp` это не создаёт, а только рекламирует сервис и TXT-машину.

Отчёт: ПУО software через КУО software, формат task.
