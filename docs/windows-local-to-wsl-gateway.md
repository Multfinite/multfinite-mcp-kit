# Windows LOCAL: доступ MCP-шлюза из WSL 2

Это руководство описывает проверенный сценарий: Windows LOCAL MCP-шлюз слушает на Windows-хосте, а MCP-клиент/приложение обращается к нему из WSL 2 (в том числе из контейнера Docker Engine внутри WSL). Пример адресов соответствует конфигурации с внутренним коммутатором Hyper-V `NATSwitch`: WSL `192.168.100.10`, Windows-хост `192.168.100.1`, порт `13001`. **Это не установка сети и не готовый сценарий под ваш случай: подставьте факты, проверьте и пройдите свой путь.**

> **Важно про WSL-сеть.** Руководство по [сети Hyper-V и WSL](wsl-hyperv-network.md) отмечает, что подключение WSL к пользовательскому `NATSwitch` через опцию `bridged` нестабильно и не гарантируется. Не рассчитывайте, что WSL получит адрес `.10` автоматически в любом окружении. Это руководство применяйте только если маршрут из приложения/контейнера в WSL до Windows-хоста уже проверен. Не создавайте NATSwitch и не меняйте конфигурацию WSL по этому документу.

## 1. Картина и адреса

```text
MCP-клиент (в WSL 2 или в контейнере Docker Engine под WSL 2)
  -> URL сервера: http://192.168.100.1:13001/servers/<server-id>/mcp
       -> заголовок X-API-Key: ключ Windows-шлюза
            -> Windows-хост: слушает 192.168.100.1:13001 (пример)
                 -> локальный mcp-proxy -> stdio/MCP-сервер
```

| Узел | Адрес в примере | Как проверить |
|---|---|---|
| Windows-хост в `NATSwitch` | `192.168.100.1` | Это адрес виртуального интерфейса Windows, доступного из WSL. |
| WSL | `192.168.100.10` | Реальный фактический IPv4-адрес в рабочем дистрибутиве; этот интерфейс может отличаться от `eth0`. |
| Windows LOCAL gateway | `192.168.100.1:13001` | В примере он привязан только к адресу интерфейса `NATSwitch`; сам адрес должен действительно принадлежать Windows. Если вместо этого адреса указан `0.0.0.0`, шлюз слушает на всех IPv4-интерфейсах и требует особенной проверки брандмауэра. |

> **Адрес не перепутывайте.** `192.168.100.10` — не сам дистрибутив WSL, а IP Windows-хоста. Windows LOCAL-шлюз работает на хосте (`192.168.100.1`), а отдельная Windows-VM может иметь свой адрес (`192.168.100.11` в примере [по Hyper-V и WSL](wsl-hyperv-network.md)); по `.10:13001` шлюза нет ни в WSL, ни в контейнере, поэтому такая проверка всегда выглядит как «порт недоступен». Проверяйте именно тот адрес, который принадлежит нужному узлу: `Get-NetIPAddress -AddressFamily IPv4 | Where-Object InterfaceAlias -like '*NATSwitch*'`.

Если клиент в WSL/контейнере обращается к сервису на Windows-хосте, используйте адрес, доступный **с хоста Windows из сети WSL**, а не `127.0.0.1`. Внутри контейнера `127.0.0.1` означает сам контейнер; внутри WSL-дистрибутива `127.0.0.1` означает сам WSL. В нативном Docker Engine под WSL `host.docker.internal`, если он не настроен и не разрешается, нельзя считать автоматически доступным алиасом Windows-хоста. В этой схеме используйте проверенный адрес Windows-хоста, например `192.168.100.1`; для Docker Desktop или другой WSL-сети значение может быть другим.

## 2. Безопасность и условия

Windows-шлюз по умолчанию слушает только `127.0.0.1:13001`. Чтобы запрос из WSL доходил до Windows, его нужно привязать к доступному интерфейсу. При этом:

- `allowInsecureLan: true` — только явное разрешение на небезопасный HTTP вне loopback. Это **не фильтр трафика**, не заменяет VPN и не ограничивает источник соединения.
- В HTTP ключ шлюза передаётся обычным текстом. Внутренний Hyper-V-коммутатор сам по себе не обеспечивает проверку.
- Ключ `gatewayApiKey` даёт доступ ко всем серверам этого шлюза, в том числе к инструментам работы с файлами, запуском и рабочим столом. Храните его в секретном файле, не публикуйте в логах и не передавайте в командную строку. Отдельный заголовок `X-Mcpkit-Control` для `/_mcpkit/status` и `/_mcpkit/stop` использует другой control-ключ.
- Предпочтительный вариант для небезопасной сети — TLS с сертификатом, который доверяет и Windows, и клиент (Node.js/приложение в контейнере). Самоподписанный сертификат должен соответствовать имени/адресу, указанному в URL.

Применяйте HTTP только если проверили изоляцию и доверяете сети, ограничьте доступ узким правилом брандмауэра и храните исходный ключ как пароль. Не открывайте шлюз в физический LAN или интернет.

## 3. Настройка Windows-шлюза

Используйте Windows LOCAL, установленный текущим `windows/install-local-servers.ps1`. Каталог по умолчанию — `%USERPROFILE%\mcp-kit\local`; если нескольких шлюзов выберите нужный каталог и подставьте его вместо значения по умолчанию. В PowerShell на вашей машине можно задать каталог так:

```powershell
$localDir = if ($env:MCPKIT_LOCAL_DIR) { $env:MCPKIT_LOCAL_DIR } else { Join-Path $env:USERPROFILE 'mcp-kit\local' }
```

Если LOCAL ещё не установлен, установите его в нужный каталог. Установщик запускает шлюз после установки:

```powershell
.\windows\install-local-servers.ps1 $localDir
```

Перед изменением listener остановите только шлюз:

```powershell
.\windows\run-local-servers.ps1 stop $localDir
```

В `$localDir\config\local-settings.json` **меняются только нужные поля**, не удаляйте этот файл и не очищайте каталог настройки. Привяжите шлюз к конкретному IPv4-адресу Windows, который доступен из WSL; в примере это `.1`:

```json
"listenHost": "192.168.100.1",
"allowInsecureLan": true
```

Подставьте фактический адрес интерфейса, но используйте `.1`, если он действительно назначен Windows. `0.0.0.0` — опасный вариант только если точно нужен bind на все интерфейсы: шлюз слушает на всех IPv4-интерфейсах, поэтому выбирайте его только вместе с соответствующим ограничением брандмауэра. Поставьте `port` равный `13001` (или используйте заранее выбранный порт и сохраните его во всех следующих примерах). Для TLS укажите пару путей `tlsCertFile` и `tlsKeyFile`, а `allowInsecureLan` поставьте `false`. URL тогда меняется на `https` и должен использовать hostname/IP, совпадающий с сертификатом.

**Не запускайте шлюз с новым listener до создания узкого правила брандмауэра в §4.** Это снижает риск случайного широкого открытия и упрощает проверку.

## 4. Брандмауэр Windows: разрешить только проверенный источник

Сначала в WSL проверьте адрес и маршрут:

```sh
ip -4 addr
ip -4 route
```

Если в вашей **проверенной** схеме адресом Windows является `192.168.100.1`, а исходный адрес из WSL — `192.168.100.10`, в PowerShell **от имени администратора** создайте узкое входящее правило. Если значения отличаются, замените их на фактические проверенные адреса:

```powershell
if (Get-NetFirewallRule -DisplayName 'mcpkit gateway (WSL only)' -ErrorAction SilentlyContinue) {
  throw 'Firewall rule already exists; inspect its filters before changing it.'
}
New-NetFirewallRule -DisplayName 'mcpkit gateway (WSL only)' `
  -Direction Inbound -Protocol TCP -LocalAddress '192.168.100.1' -LocalPort 13001 `
  -RemoteAddress '192.168.100.10/32' -Action Allow
```

Проверьте фильтры созданного правила:

```powershell
$rule = Get-NetFirewallRule -DisplayName 'mcpkit gateway (WSL only)'
$rule | Format-List DisplayName, Enabled, Profile, Direction, Action
$rule | Get-NetFirewallAddressFilter
$rule | Get-NetFirewallPortFilter
```

Только после создания этого правила запустите шлюз:

```powershell
.\windows\run-local-servers.ps1 restart $localDir
.\windows\run-local-servers.ps1 status $localDir
Get-NetTCPConnection -LocalPort 13001 -State Listen |
  Select-Object LocalAddress, LocalPort, OwningProcess
```

При настройке конкретного адреса слушатель должен показать этот адрес в `LocalAddress`; только при `listenHost: "0.0.0.0"` появится wildcard `0.0.0.0`. В выводе `status` должен быть сервер `filesystem` (или другой сервер, который вы проверяете): каталог сервера должен иметь свой `mcp.json` для выбранной установки.

**Не делайте сеть WSL автоматически источником контейнерного трафика.** Docker может выполнять NAT; Windows может видеть другой источник, чем адрес `eth0` в WSL. Если проверка из app-контейнера не проходит, сначала выясните фактический source-адрес по ответу/логу/счётчику соединения. Не расширяйте правило на всю подсеть без причины. Убедитесь, что для другого шлюза или порта не создано пересекающееся широкое правило: удалите/сузьте лишние правила, не ослабляйте уже существующие.

Если создано лишнее правило, удалите **только это правило**, предварительно сверив его имя и фильтры, затем создайте новое с проверенным адресом. Чтобы откатить правило и bind по смыслу, используйте `Remove-NetFirewallRule -DisplayName 'mcpkit gateway (WSL only)'`.

## 5. Проверка MCP из Windows

Этот шаг отправляет простой JSON-RPC `initialize` на сервер `filesystem`. Ключ берётся из `$localDir`, заданного в §3, и удаляется после PowerShell-проверки — **не** передавайте его через `curl.exe` или другой процесс:

```powershell
$key = (Get-Content -LiteralPath (Join-Path $localDir 'config\private\secrets.json') -Raw |
  ConvertFrom-Json).gatewayApiKey
if ($key -notmatch '^[a-f0-9]{64}$') { throw 'Invalid gatewayApiKey in secrets.json.' }
$body = @{
  jsonrpc = '2.0'
  id = 1
  method = 'initialize'
  params = @{
    protocolVersion = '2024-11-05'
    capabilities = @{}
    clientInfo = @{ name = 'probe'; version = '0' }
  }
} | ConvertTo-Json -Depth 5 -Compress

try {
  $response = Invoke-WebRequest -UseBasicParsing `
    -Uri 'http://192.168.100.1:13001/servers/filesystem/mcp' `
    -Method Post `
    -Headers @{ 'X-API-Key' = $key; Accept = 'application/json, text/event-stream' } `
    -ContentType 'application/json' -Body $body -TimeoutSec 10
  Write-Output "HTTP $($response.StatusCode)"
  Write-Output "mcp-session-id: $($response.Headers['mcp-session-id'])"
  Write-Output $response.Content
} finally {
  Remove-Variable key -ErrorAction SilentlyContinue
}
```

Успешный ответ — `HTTP 200`, заголовок `mcp-session-id` и MCP `initialize`-результат с `serverInfo`. Формат тела может быть JSON или SSE-строкой `data:`. Используйте именно `gatewayApiKey` из `secrets.json`. Не публикуйте значение ключа и вывод команды.

## 6. Проверка из WSL и из контейнера приложения

Сначала проверьте маршрут из WSL-хоста. Ответ `401` тоже полезен: значит порт достигнут, но ключ не принят.

```sh
ip route | grep '^default'
curl -sS --connect-timeout 3 --max-time 5 -o /dev/null -w '%{http_code}\n' \
  -X POST 'http://192.168.100.1:13001/servers/filesystem/mcp' || true
```

Затем проверьте доступность из нужного контейнера/процесса в WSL (если клиент будет работать именно там). Пример ниже читает ключ локальной Windows-установки из пути automount WSL (`/mnt/c/Users/<user>/...`) и выполняет проверку внутри контейнера через stdin — **не** передавайте ключ аргументом `docker exec`.

Подставьте имя/ID вашего контейнера и фактический путь к `config/private/secrets.json`. Если путь отличается (другой диск/каталог установки), используйте свой путь.

```sh
(
  set -euo pipefail
  APP_ID='your-container-id-or-name'
  WIN_USER='your-windows-user'
  SEC="/mnt/c/Users/$WIN_USER/mcp-kit/local/config/private/secrets.json"
  test -r "$SEC" || { echo "Cannot read $SEC; set the actual Windows LOCAL secrets path." >&2; exit 1; }
  KEY="$(node -e 'const fs=require("node:fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(!/^[a-f0-9]{64}$/.test(s.gatewayApiKey||""))process.exit(1);process.stdout.write(s.gatewayApiKey)' "$SEC")"
  trap 'unset KEY' EXIT
  printf '%s' "$KEY" | docker exec -i "$APP_ID" node -e '
let key = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { key += chunk; });
process.stdin.on("end", async () => {
  try {
    const response = await fetch("http://192.168.100.1:13001/servers/filesystem/mcp", {
      method: "POST",
      headers: {
        "X-API-Key": key,
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {},
          clientInfo: { name: "probe", version: "0" } }
      }),
      signal: AbortSignal.timeout(10000)
    });
    const body = await response.text();
    console.log("HTTP", response.status,
      "mcp-session-id:", response.headers.has("mcp-session-id") ? "present" : "missing");
    console.log(body.slice(0, 300));
    if (!response.ok) process.exitCode = 1;
  } catch (error) {
    console.error("NET FAIL:", error.cause?.code || error.message);
    process.exitCode = 1;
  }
});
'
)
```

Успех — `HTTP 200`, session-id и результат `initialize` (`serverInfo`); для SSE результат будет после `data:`. Если адрес или порт отличаются, замените `192.168.100.1:13001` на ваш фактический адрес. Эта проверка подтверждает маршрут из контейнера, а не только из WSL-хоста.

## 7. Подключение клиента

После успешной проверки настройте MCP-клиент на URL, **доступный из того окружения, где клиент реально работает**. Пример для WSL/контейнера:

```text
http://192.168.100.1:13001/servers/<server-id>/mcp
```

Передавайте полный URL сервера, включая `/servers/.../mcp`. Для встроенного сервера `filesystem` путь будет `/servers/filesystem/mcp`; если ваш клиент использует другое имя, используйте его фактический ID.

Если клиент работает на Windows, базовый URL может быть loopback (`http://127.0.0.1:13001/...`) при локальной привязке. Не используйте loopback-адрес Windows как адрес для контейнера/WSL-клиента.

## 8. Диагностика

| Симптом | Вероятная причина и проверка |
|---|---|
| `curl` возвращает `000`, timeout или connection refused | Нет маршрута, listener не слушает нужный Windows-адрес или брандмауэр блокирует соединение. Проверьте `Get-NetTCPConnection`, IP Windows/WSL, firewall-правило и точный URL из app-контейнера. |
| `401` | Маршрут работает, но неверный/чужой `X-API-Key`. Нужен `gatewayApiKey` именно этой Windows-установки. |
| `404` | Путь или серверный ID неверный. Для файлового сервера шлюза ID — `filesystem`, если вы не меняли имя. |
| `503 server_not_ready` | Сервер шлюза ещё запускается, упал или конфигурация не проходит в ошибку. Проверьте `status` и `.\windows\run-local-servers.ps1 logs $localDir <server-id>`. |
| `502 upstream_unavailable` | Upstream-процесс установлен, но упал при проверке/готовности и был сброшен. Проверьте логи сервера. |
| `400 No valid session ID provided` на `initialize` | Тело запроса — не валидный JSON-RPC `initialize`. Собирайте JSON через `ConvertTo-Json`, как в §5. |
| `Session not found` на следующем MCP-запросе | Используйте `mcp-session-id` именно из ответа `initialize`. В PowerShell 5.1 берите заголовки через `$response.Headers.GetEnumerator()` и сравнивайте имя без учёта регистра. |
| `NET FAIL: ENOTFOUND host.docker.internal` | URL указывает на Windows-алиас в конфигурации нативного Docker под WSL. Используйте только проверенный адрес, доступный из app-контейнера. |
| TLS `certificate`/`hostname` error | CN/SAN сертификата не совпадает с IP/hostname в URL, или цепочка доверия не установлена и в Windows, и в Node.js app-контейнера. Не отключайте проверку сертификата. |

## 9. Откат

Чтобы вернуть шлюз только на Windows-хост, восстановите исходные значения в `local-settings.json`:

```json
"listenHost": "127.0.0.1",
"allowInsecureLan": false
```

Если настраивался TLS, уберите `tlsCertFile` и `tlsKeyFile` только если они были добавлены исключительно для этой схемы. Перезапустите шлюз и удалите только созданное правило брандмауэра:

```powershell
.\windows\run-local-servers.ps1 restart $localDir
Remove-NetFirewallRule -DisplayName 'mcpkit gateway (WSL only)'
```

Проверьте URL в клиенте и удалите лишние настройки только в том случае, если они точно относятся к этой Windows LOCAL-установке.
