# Формат `dist/upstreams.conf` (SW-E1.3, интерфейс I3)

Роль: Executor | Executor, отдел software (D1), линия config. Задача SW-E1.3.
Статус: формат заморожен в этой редакции; наполнение файла — не эта задача.

## 1. Владение и границы (Q-PVU-3)

- Владелец формата: линия config отдела D1 (SW-E1.3). Настоящий файл
  `UPSTREAMS-FORMAT.md` — единственный нормативный источник формата.
- Наполнение сгенерированного `dist/upstreams.conf`: линия discovery
  (SW-E3.1, `resolve-hosts`, порядок env -> mDNS -> specific -> fallback, I3).
- `resolve-env` (SW-E1.2, I2) формат не определяет и файл не наполняет;
  он производит только `dist/paths.env`.
- Потребители (nginx-шаблон фронтального слоя, gateway — SW-E3.2, doctor —
  SW-E5.1) только читают файл и ссылаются на этот документ по имени;
  собственные копии формата не создаются. Расхождение потребителя с
  форматом = change-request через ПУО D1 линии config, не локальная правка.
- Изменение формата: правка настоящего файла + синхронная правка
  `upstreams.example.conf` той же линией config. Схема `kit.config.yaml`
  (`kit.schema.json`, I1) этой задачей не меняется.
- Сгенерированный `dist/upstreams.conf` — runtime-артефакт в `dist/`
  (рядом с `dist/paths.env`), в репозиторий не коммитится. В репозитории
  лежат только настоящий документ и `upstreams.example.conf` с
  placeholder-значениями: без абсолютных путей, без IP-литералов,
  без значений секретов.

## 2. Грамматика файла

Кодировка UTF-8, переводы строк LF. Одна upstream-запись — одна строка.

```text
file        := header (blank | comment | entry)*
header      := "# upstreams-format: " version      ; обязателен, ровно один,
                                                    ; первая непустая строка файла
version     := "1"
comment     := "#" *end-of-line                     ; только целая строка
blank       := *end-of-line
entry       := "upstream " machine " " service " "
               "host=" host-token " "
               "port=" port " "
               "path=" url-path " "
               "enabled=" boolean " "
               "source=" source
```

Правила записи:

1. Порядок полей в строке фиксирован, как в грамматике; пробелы между
   полями — одиночные пробелы; кавычек и экранирования нет.
2. Комментарий `#` — только целая строка; inline-комментариев после записи нет.
3. Неизвестные поля, неизвестный `source`, дубли пары (machine, service) —
   невалидный файл: потребитель обязан завершаться с ошибкой, а не
   молча брать последнюю запись.
4. Отсутствующая запись (machine, service) — не ошибка формата, а
   «не разрешено discovery» (SW-E3.1: предупреждение, не ошибка).
   Placeholder-портов и placeholder-хостов в сгенерированном файле нет:
   запись либо полная, либо отсутствует.

## 3. Поля записи

| Поле | Значение | Происхождение / ограничение |
|---|---|---|
| `upstream` | ключевое слово | литерал |
| machine | slug машины | `machines[].name` из `kit.config.yaml` (I1); шаблон `^[a-z0-9]+(?:-[a-z0-9]+)*$` — как slug в `kit.schema.json` |
| service | slug сервиса | `machines[].services[].name` из `kit.config.yaml` (I1); тот же шаблон slug |
| host | разрешённый хост upstream | результат discovery (SW-E3.1): hostname по определению `hostname` из `kit.schema.json`. В коммитящихся example/spec — только placeholder-hostname. Если discovery на рантайме возвращает числовой адрес, он пишется только в сгенерированный файл в `dist/` и никогда — в отслеживаемые репозиторием файлы |
| port | порт upstream, 1–65535 | `machines[].services[].port` из `kit.config.yaml` (I1), если задан; обязателен в каждой записи, включая `enabled=false` |
| path | URL-путь маршрута | начинается с `/`, без схемы, хоста и секретов; целевой маршрут карты: `/{machine}/{service}/mcp` с подстановкой полей записи |
| enabled | `true` \| `false` | `machines[].services[].enabled` из `kit.config.yaml` (I1), default `true`; записи `false` сохраняются для трассируемости, потребители их пропускают |
| source | `env` \| `mdns` \| `specific` \| `fallback` | каким шагом discovery (I3) получен `host`: env-override -> mDNS -> specific (`machines[].host` из конфига) -> fallback. Только провенанс: на маршрутизацию не влияет |

Источник каждого поля, кроме ключевого слова и `source`, — только
`kit.config.yaml` по схеме I1 через значения, уже разрешённые
`resolve-env`/discovery. Хардкод значений машин, портов и хостов
в потребителях запрещён (карта §3).

Пример (placeholder-значения, см. `upstreams.example.conf`):

```text
# upstreams-format: 1
upstream workstation example-service host=workstation.example port=8001 path=/workstation/example-service/mcp enabled=true source=env
```

## 4. Валидация потребителем (минимум, до использования записей)

1. Первая непустая строка — `# upstreams-format: 1`; иная версия = ошибка
   с указанием версии, молчаливый разбор запрещён.
2. Каждая запись соответствует грамматике §2; slug'и — шаблону схемы I1;
   `port` в диапазоне 1–65535; `path` начинается с `/`.
3. Дубль пары (machine, service) = ошибка.
4. Записи `enabled=false` не маршрутизируются и не считаются недоступными
   машинами в отчётах doctor.
5. Отсутствие файла или записи: потребитель работает по приёмке своей
   задачи (для discovery — warning по SW-E3.1); формат этим не нарушен.

## 5. Открытые вопросы

- Числовой адрес от mDNS (если discovery не отдаёт имя): формат допускает
  его только в сгенерированном `dist/`-файле (§3, поле `host`); решает ли
  SW-E3.1 писать имя вместо адреса — его зона, сюда нужен change-request
  только при желании менять правило.
- Текущий маршрут gateway `/servers/<server-id>/mcp` (SW-INV-1, F3)
  расходится с целевым `path` из карты; поле `path` оставлено явным,
  чтобы SW-E3.2 зафиксировал фактическое значение при интеграции,
  а не зашивал второй формат.

## 6. Проверено

- Поля machine/service/host/port/enabled трассируются к секциям
  `machines`/`services` в `kit.schema.json` (I1) без изменения схемы.
- Порядок `source` повторяет I3 (env -> mDNS -> specific -> fallback).
- В настоящем файле и в `upstreams.example.conf` нет абсолютных путей,
  IP-литералов и значений секретов: только относительное имя файла
  `dist/upstreams.conf`, slug'и примера и placeholder-хосты/порты.
- `secrets/` не трогался и не читался.
