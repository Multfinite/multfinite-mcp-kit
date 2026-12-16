# pages-agent — примеры вызовов pages-mcp (MCP 2025-11-25)

Все имена инструментов, поля и формы результатов ниже дословно совпадают с
живым `tools/list` сервера `pages-mcp` (SW-E2.4). Примеры — каркас для
агента, а не скрипт: подставляй slug'и из текущего конфига, а не из примера.

## 1. Сессия по stdio (NDJSON)

Запросы:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"pages-agent","version":"1.0.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_status","arguments":{}}}
```

Ответы (сокращённо):

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"pages-mcp","version":"0.2.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"regenerate_pages","inputSchema":{"type":"object","additionalProperties":false,"properties":{}}},{"name":"get_status","inputSchema":{"type":"object","additionalProperties":false,"properties":{}}},{"name":"add_service","inputSchema":{"type":"object","additionalProperties":false,"required":["machine","service"],"properties":{"machine":{"type":"string"},"service":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string"},"port":{"type":"integer","minimum":1,"maximum":65535},"enabled":{"type":"boolean"}}},"create_machine":{"type":"boolean","default":false},"lock_timeout_ms":{"type":"integer","minimum":0}}}},{"name":"remove_service","inputSchema":{"type":"object","additionalProperties":false,"required":["machine","service_name"],"properties":{"machine":{"type":"string"},"service_name":{"type":"string"},"lock_timeout_ms":{"type":"integer","minimum":0}}}}]}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{...}"}],"structuredContent":{"schema_version":1,"status":"ok","machines":3,"machine_details":[{"name":"host","status":"ok","services":[{"name":"example-service","path":"/host/example-service/mcp","enabled":true,"status":"ok"}]}],"summary":{"machines":3,"services":3,"ok":3,"error":0,"disabled":0},"generator":{"file":"gen-pages.mjs","status":"ok"},"pages":{"dir":"dist","status":"ok","files":[]},"doctor":{"file":"dist/doctor-report.json","status":"ok","summary":null},"errors":[],"warnings":[]},"isError":false}}
```

## 2. Сессия по HTTP (Streamable HTTP, один POST endpoint)

Сервер запущен оператором: `node pages-mcp.mjs --serve --host localhost --port <port>`.
Дальше — тот же JSON-RPC по средам:

1. `POST` `initialize` → сохрани заголовок ответа `Mcp-Session-Id`.
2. Каждый следующий `POST` — с заголовками
   `Mcp-Session-Id: <сохранённый>` и `MCP-Protocol-Version: 2025-11-25`.
3. `GET` вернёт 405 (SSE сервер не ведёт), `DELETE` с session id — 204.

## 3. Добавить сервис и перегенерировать страницы

Запрос:

```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"add_service","arguments":{"machine":"host","service":{"name":"new-svc","port":8002}}}}
```

Успех:

```json
{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"{\"machine\":\"host\",\"service\":{\"name\":\"new-svc\",\"port\":8002},\"schema_version\":1,\"ok\":true,\"changed\":true,\"errors\":[]}"}],"structuredContent":{"machine":"host","service":{"name":"new-svc","port":8002},"schema_version":1,"ok":true,"changed":true,"errors":[]},"isError":false}}
```

Затем:

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"regenerate_pages","arguments":{}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_status","arguments":{}}}
```

`regenerate_pages` ответит списком страниц, включая `host-new-svc.html`;
`get_status` покажет добавленную страницу в `pages.files`.

Повтор того же `add_service` — идемпотентен (`changed: false`, конфиг не
переписывается). Тот же `name` с другим `port` — `SERVICE_CONFLICT`;
занятый на этой же машине `port` у другого сервиса — `PORT_CONFLICT`.

## 4. Ошибка config-API (пример формы)

```json
{"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"{...}"}],"structuredContent":{"machine":"host","service":{"name":"new-svc"},"schema_version":1,"ok":false,"changed":false,"errors":[{"code":"SERVICE_CONFLICT","path":"/machines/host/services/new-svc","message":"service 'new-svc' already exists on machine 'host' with different fields"}]},"isError":true}}
```

Файл конфига при любой ошибке из таблицы SKILL.md не изменяется; `changed`
при `ok: false` всегда `false`.

## 5. Удалить сервис

```json
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"remove_service","arguments":{"machine":"host","service_name":"new-svc"}}}
```

Успех: `{ok: true, changed: true, service: {"name": "new-svc", "port": 8002, "enabled": true}, ...}`.
Последний сервис машины удалить нельзя (`LAST_SERVICE`) — сначала добавь
другой сервис либо откажись от удаления и доложи пользователю.

## 6. Чего делать не надо

- Не вызывай `server/discover` — это метод ревизии 2026-07-28, сервер
  вернёт `-32601` (см. «Известное ограничение» в SKILL.md).
- Не правь `kit.config.yaml` мимо `add_service` / `remove_service`.
- Не передавай в аргументах пути, адреса и секреты — они не принимаются
  схемой инструментов.
