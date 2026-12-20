# Автозапуск WSL при входе в Windows

Это руководство поднимает выбранный дистрибутив WSL 2 при входе в Windows и удерживает его запущенным, чтобы пользовательские systemd-службы (`systemctl --user`), включая зарегистрированные командами MCP Kit `register-service`, начинали работу без ручного открытия терминала. Руководство не настраивает сеть, Docker и сами компоненты: маршруты между Windows, WSL и ВМ описаны в [руководстве по Hyper-V, WSL и ВМ](wsl-hyperv-network.md), установка и регистрация компонентов — в [руководстве по раздельной установке](independent-installation.md#автозапуск-полного-набора-в-wsl-2).

## Из чего состоит автозапуск

Нужны четыре независимых условия:

1. внутри дистрибутива работает systemd (`[boot] systemd=true` в `/etc/wsl.conf`);
2. пользовательский manager живёт без интерактивного входа (`sudo loginctl enable-linger "$USER"`);
3. Docker Engine включён и поднимается сам, а юниты кита ждут его готовности через `mcpkit-docker-ready.service`;
4. Windows запускает дистрибутив при входе пользователя и **не даёт ему остановиться**.

Первые три настраиваются внутри Debian, четвёртое — задачей Планировщика Windows. В актуальных версиях WSL нет отдельного параметра «запускать дистрибутив при загрузке Windows», а сам WSL 2 не поднимает дистрибутивы при старте системы. Параметр `command` в секции `[boot]` файла `/etc/wsl.conf` выполняется при старте дистрибутива, но тоже не удерживает его запущенным.

## Почему `wsl.exe -d Debian --exec /bin/true` не работает

`wsl.exe ... --exec <команда>` открывает сеанс. Когда последний процесс сеанса завершается, WSL останавливает дистрибутив: `wsl -l -v` показывает `Stopped`. Вместе с дистрибутивом останавливается пользовательский systemd manager, поэтому `enable-linger` уже нечего выполнять, и зарегистрированные units не запускаются. Проверить это можно на своей системе: команда возвращает код 0, но через несколько секунд дистрибутив остановлен.

Поэтому задача должна держать один долгоживущий процесс внутри дистрибутива. В примерах ниже это `sleep infinity`: он не требует прав root, не пишет в журналы и завершается только вместе с задачей.

> **Важно для свежих WSL 3.x.** Если при `Linger=yes` останавливается **пользовательский manager** (`user@1000.service`), внутри которого живут сессии дистрибутива, вместе с ним останавливаются пользовательские юниты. Проблема обычно не в самих юнитах, а в конфликтном `ExecStop`: если он вызывает stop-команду сервиса, уже поднятые контейнеры будут остановлены. В журнале это выглядит так:
>
> ```text
> systemd[1]: Stopping user@1000.service - User Manager for UID 1000...
> bash[…]: Kit service containers stopped. Credentials, files and volumes were not changed.
> ```
>
> Поэтому держатель сеанса — не необязательная деталь, а условие живучести. Готовый способ — `windows\wsl-keepalive.ps1`: он держит один сеанс, а также сам поднимает дистрибутив и перезапускает юниты кита, у которых остановился контейнер.

## Шаг 1. systemd, linger и Docker (внутри Debian)

Сохраните существующий `/etc/wsl.conf` и добавьте параметр, если его ещё нет:

```ini
[boot]
systemd=true
```

В PowerShell Windows выполните `wsl --shutdown`, снова откройте дистрибутив и проверьте:

```sh
ps -p 1 -o comm=            # ожидается systemd
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger   # ожидается Linger=yes
```

Если компоненты используют Docker Engine внутри Debian, убедитесь, что он поднимается сам:

```sh
sudo systemctl enable --now docker
docker info
```

Другой Docker (Docker Desktop, удалённый или rootless daemon) настраивается отдельно; команды комплекта его не переключают.

## Шаг 2. Задача Планировщика при входе

Рекомендуемый способ — встроенный помощник кита: он сам создаёт задачу, а его режим `-Ensure` держит сеанс, поднимает дистрибутив и перезапускает юниты, у которых остановился контейнер.

```powershell
.\windows\wsl-keepalive.ps1 -Distribution Debian -Register
```

Задача `Multfinite-MCPKit-wsl-Debian-keepalive` запускается при входе и повторяется каждые 5 минут. Действие задачи — `wscript.exe` с `windows\hidden-launch.vbs`, поэтому ни сама задача, ни держатель сеанса не открывают консольное окно. Старую задачу `Multfinite-MCPKit-wsl-<дистрибутив>` с прямым `wsl.exe ... sleep infinity` помощник при регистрации удаляет: именно она оставляла видимое окно `wsl.exe`.

Один проход занимает секунды, поэтому нет долгоживущего процесса, который Планировщик иногда завершает с кодом `0xC000013A`. Отдельный длинный держатель при этом не нужен: его создаёт сам скрипт (через `Win32_Process.Create` и скрытый VBS-запускатель, вне job-объекта задачи), а повторный проход лишь проверяет, что сеанс и контейнеры на месте.

Зарегистрированные Docker-сервисы комплекта зависят от пользовательского юнита `mcpkit-docker-ready.service`: он ждёт, пока `docker info` станет отвечать, и только потом запускает юниты сервисного слоя. В WSL, где Docker после загрузки не сразу восстанавливает контейнеры и buildkit, холодный старт может занять несколько минут. Запуски контейнеров синхронизируются, чтобы стартовый health-check не перегружал систему. Юнит готовности создаётся командой `register-service`; Docker Engine должен быть включён (`systemctl enable --now docker`, шаг 1).

Проверить и убрать регистрацию:

```powershell
.\windows\wsl-keepalive.ps1 -Distribution Debian -Ensure      # один проход вручную
.\windows\wsl-keepalive.ps1 -Distribution Debian -Unregister  # убрать задачу
```

Если задача-держатель уже настроена вручную, её можно оставить: она не мешает, но и не восстанавливает контейнеры.

### Если задача создана вручную

Не создавайте задачу с действием `wsl.exe -d Debian --exec sleep infinity`: Планировщик запускает консольное приложение, и на экране остаётся видимое окно `wsl.exe`. Именно такая задача раньше упоминалась в этом руководстве; `-Register` удаляет её автоматически. Если нужна отдельная задача без помощника, запускайте скрытый VBS-запускатель:

```powershell
$distro = 'Debian'                                  # должно совпадать с `wsl -l -q`
$repo = '<репозиторий>'
$taskName = "Multfinite-MCPKit-wsl-$distro"
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name

$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" `
    -Argument "//nologo `"$repo\windows\hidden-launch.vbs`" --wait `"$env:SystemRoot\System32\wsl.exe`" -d $distro --exec sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Keeps the WSL distribution running at logon so registered user units can start.' -Force
```

Такая задача держит сеанс, но не восстанавливает контейнеры; для полного автозапуска используйте `-Register`. Параметры `-ExecutionTimeLimit ([TimeSpan]::Zero)`, `-RestartCount 3`, `-MultipleInstances IgnoreNew`, `-AllowStartIfOnBatteries` и `-DontStopIfGoingOnBatteries` остаются важными: без них Планировщик останавливает держатель или не перезапускает его после сбоя.

## Шаг 3. Приёмка

```powershell
$taskName = 'Multfinite-MCPKit-wsl-Debian-keepalive'
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
(Get-ScheduledTask -TaskName $taskName).Actions | Format-List Execute,Arguments
wsl.exe -l -v
```

Ожидается `State = Running`, состояние дистрибутива `Running`, а действие задачи — `wscript.exe` с аргументом `windows\hidden-launch.vbs`. Консольных окон `wsl.exe` быть не должно. Затем внутри дистрибутива:

```sh
systemctl is-system-running
systemctl --user --failed
systemctl --user list-units 'mcpkit-*'
systemctl --user is-active mcpkit-docker-ready.service
docker ps
```

`mcpkit-docker-ready.service` может оставаться `activating`, пока Docker восстанавливает контейнеры и buildkit; в этой конфигурации это нормально несколько минут. После его завершения должны стать активны зарегистрированные `mcpkit-*.service`, а `docker ps` — показывать контейнеры.

Надёжная проверка «как после перезагрузки» — принудительно остановить дистрибутив и запустить задачу заново:

```powershell
wsl.exe --terminate Debian
Start-ScheduledTask -TaskName 'Multfinite-MCPKit-wsl-Debian-keepalive'
Start-Sleep -Seconds 45
wsl.exe -l -v
```

Дистрибутив должен остаться `Running`. Затем дождитесь завершения `mcpkit-docker-ready.service` (до 20 минут по таймауту, обычно быстрее) и проверьте units и `docker ps` внутри дистрибутива.

## Обслуживание

- **Остановить автозапуск:** `.\windows\wsl-keepalive.ps1 -Distribution Debian -Unregister`, затем при необходимости `wsl --terminate Debian`. Это не удаляет установки и данные.
- **После `wsl --shutdown`:** дистрибутив и держатель останавливаются; следующий проход задачи-keepalive поднимет дистрибутив сам (до 5 минут). Открытие терминала дистрибутива тоже поднимает ВМ, но не восстанавливает остановленные контейнеры — это делает проход `-Ensure`. После старта Docker может несколько минут восстанавливать контейнеры; `mcpkit-docker-ready.service` пропустит юниты кита только после `docker info`.
- **Конфликтующие systemd-юниты не от kit:** проверьте `systemctl --user --failed` и `systemctl --user list-units 'mcpkit-*'`. Удаляйте только явно относящиеся к kit юниты после проверки.
- **Сервисные юниты комплекта не появляются после входа в WSL:** `systemctl --user status mcpkit-docker-ready.service`, `journalctl --user -u mcpkit-docker-ready.service`, затем `docker info`. Если Docker не готов, сервисные юниты не смогут стартовать. Проверьте `systemctl is-enabled docker` и `journalctl -b -u docker`.
- **В WSL пропали интернет и DNS, туннель (tuna) циклически перезапускается:** контейнеры и юниты кита при этом могут быть здоровы. Если WSL подключён к внутреннему коммутатору Hyper-V, проверьте адрес шлюза внутреннего коммутатора на интерфейсе `vEthernet (NATSwitch)` хоста — он может пропасть после перезагрузки. Диагностика и восстановление: [руководство по сети Hyper-V и WSL](wsl-hyperv-network.md#2-внутренний-коммутатор-и-winnat).
- **В списке задач осталась старая `Multfinite-MCPKit-wsl-Debian`:** она создана вручную по прежней инструкции и оставляет видимое окно `wsl.exe`. Повторите `.\windows\wsl-keepalive.ps1 -Distribution Debian -Register`: помощник удалит эту задачу и зарегистрирует скрытый запуск.
- **Диагностика:** `Get-ScheduledTaskInfo -TaskName ...` (код последнего запуска), `systemctl --user --failed`, `journalctl --user -b`, `journalctl -b | grep user@1000` (остановки пользовательского manager), `docker info`.
- **Обновления WSL и Windows** могут менять поведение; после крупного обновления повторите приёмку из шага 3.

## Ограничения и подводные камни

- Триггер **«При входе»**, а не «При загрузке»: запуск до входа пользователя требует сохранённого пароля учётной записи и работы в служебном сеансе. WSL в таком режиме не гарантирует доступ к профилю, сети и Docker; не настраивайте это без отдельной проверки.
- Задача держит **один** сеанс. `wsl --shutdown`, `wsl --terminate`, завершение задачи или перезагрузка компьютера останавливают дистрибутив.
- Не задавайте лимит времени выполнения и не включайте остановку задачи при работе от батареи — держатель должен работать всё время сеанса.
- Не используйте `vmIdleTimeout` в `.wslconfig` как замену держателю: он управляет простоем виртуальной машины WSL, а не временем жизни дистрибутива и его пользовательских служб.
- Одна задача на дистрибутив. Для второго дистрибутива повторите шаги с другим именем задачи и идентификатором из `wsl -l -q`.
- **Конфликтующие systemd-юниты не от kit:** проверьте `systemctl --user --failed` и `systemctl --user list-units 'mcpkit-*'`. Удаляйте только явно относящиеся к kit юниты после проверки.

## Необязательно: перезапуск внутри процесса

Режим `-Hold` держит сеанс в foreground и повторяет попытку через `-RetrySeconds`, если сеанс завершился:

```powershell
.\windows\wsl-keepalive.ps1 -Distribution Debian -Hold
```

Используйте его из терминала или для ручной задачи. Для Планировщика предпочтителен `-Register`: короткие повторяющиеся проходы надёжнее одного долгоживущего процесса, который Планировщик может завершить с кодом `0xC000013A`.

Проверка восстановления: `wsl.exe --terminate Debian`, затем дождитесь следующего прохода задачи (до 5 минут) — дистрибутив снова `Running`, а `docker ps` показывает контейнеры кита. Остановленный вручную контейнер приложения тоже поднимается: `docker stop <project>-app-1` и следующий проход перезапускает соответствующий юнит.

> **Кто владеет задачей.** Задачу, созданную из сеанса с повышенными правами, нельзя изменить без таких же прав: обычный сеанс получает `Отказано в доступе`. Для этого `windows\run-local.ps1` и `windows\run-global-servers.ps1` при ошибке создают отдельную задачу `<имя>-watchdog` с повтором каждые 10 минут и предупреждают об этом. Чтобы обновить саму задачу входа, повторите `register-service` из PowerShell, запущенного от имени администратора.

> **Запуск без входа пользователя (ВМ, сервер).** Триггер «При входе» не сработает, если после перезагрузки никто не входит в систему (ВМ стоит на экране входа, учётная запись задачи — служебная). Для таких машин регистрируйте задачу с `-RunAtBoot`: она получает boot-триггер и S4U-принципал (пароль не хранится, вход не нужен) и тот же watchdog каждые 10 минут. `-User <учётная запись>` выбирает владельца задачи; без него владельцем становится текущий пользователь. Проверка после перезагрузки: `Get-ScheduledTaskInfo` (`LastTaskResult` = `0` или `267009` в работе) и прослушивание порта gateway.

> **Путь к интерпретатору в задаче.** Планировщик хранит абсолютный путь к PowerShell. `PSHOME` у Store-версии `pwsh` лежит внутри версионированного AppX-каталога (`Microsoft.PowerShell_<версия>...`) и исчезает после обновления PowerShell — задача падает с `0x80070002` ещё до запуска скрипта. Поэтому регистратор фиксирует системный Windows PowerShell 5.1, затем стабильный App Execution Alias и только в крайнем случае `PSHOME`. Если задача упала с `2147942402`, перерегистрируйте её обновлённым `service-registration.ps1`.

> **Службы, которым нужен рабочий стол.** В S4U-сеансе (сеанс 0) нет активного интерактивного рабочего стола: `windows-mcp` со включённым слоем физического ввода падает с `No active interactive desktop for physical input control`, и gateway завершается с ошибкой. Для служебной учётной записи отключите слой физического ввода в `~/.windows-mcp/config.toml` этой учётной записи (`[control]`, `enabled = false`) и перезапустите gateway. Инструменты, управляющие рабочим столом, при этом остаются доступны только при наличии интерактивного сеанса.

> **GLOBAL-стек и Docker Desktop при входе.** Задача автозапуска GLOBAL может стартовать одновременно с Docker Desktop. Её обёртка должна ждать готовности Docker в цикле (`docker info`; в Windows PowerShell 5.1 ошибки первого опроса не должны обрывать ожидание при `$ErrorActionPreference = 'Stop'`) и иметь watchdog-триггер с повтором (например, `PT10M`) и `MultipleInstances IgnoreNew`; иначе задача падает с `LastTaskResult = 1` и стек держится только на `restart`-политике контейнеров.

## Альтернатива без Планировщика

Ярлык в `shell:startup` можно нацелить на `wscript.exe` с аргументами `//nologo "<репозиторий>\windows\hidden-launch.vbs" --wait "C:\Windows\System32\wsl.exe" -d Debian --exec sleep infinity`. Он скрыт, но не имеет политики перезапуска, не восстанавливает контейнеры и не виден в списке задач. Для постоянной инфраструктуры предпочтительна задача Планировщика.
