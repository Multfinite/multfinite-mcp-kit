# EXT-Q1 — MCP spec / TypeScript SDK (факты)

Дата проверки: 2026-12-14 (по контексту задачи). Факты только из официальных источников; догадок нет.

## 1) Актуальная стабильная ревизия спецификации MCP

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| Текущая (current) ревизия протокола MCP | `2026-07-28` (формат YYYY-MM-DD) | https://modelcontextprotocol.io/specification/versioning | Страница versioning: "The **current** protocol version is [**2026-07-28**]". (проверено 2026-12-14) |
| Официальная страница спецификации (текущая ревизия) | https://modelcontextprotocol.io/specification/2026-07-28 | https://modelcontextprotocol.io/specification/versioning ; https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28 | Release page: "The specification is available on the official Model Context Protocol website https://modelcontextprotocol.io/specification/2026-07-28" |
| Статус релиза 2026-07-28 | Stable release | https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28 | GitHub release `2026-07-28` опубликован `localden` 28 Jul 16:47 (UTC на странице GitHub: "released this 28 Jul 16:47"; тег/релиз 2026-07-28). |
| Changelog 2026-07-28 | Изменения с предыдущей ревизии `2025-11-25` | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Страница changelog: "since the previous revision, 2025-11-25". |
| Предыдущая стабильная ревизия | `2025-11-25` | https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2025-11-25 ; https://modelcontextprotocol.io/specification/2025-11-25 | GitHub release `2025-11-25`: "stable release of the `2025-11-25` revision..." опубликован 25 Nov 21:17. |
| Официальная страница спецификации 2025-11-25 | https://modelcontextprotocol.io/specification/2025-11-25 | https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2025-11-25 | См. релиз 2025-11-25. |
| Схема версионирования | Строковый идентификатор `YYYY-MM-DD` (дата последних back-incompatible изменений) | https://modelcontextprotocol.io/specification/versioning | Страница versioning: формат `YYYY-MM-DD`. |

## 2) Актуальный официальный TypeScript SDK (две линии) и поддерживаемая версия протокола

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| TS SDK v1 (maintenance line), пакет | `@modelcontextprotocol/sdk` | https://www.npmjs.com/package/@modelcontextprotocol/sdk ; https://github.com/modelcontextprotocol/typescript-sdk | npm: версия `1.32.2`, updated `2026-10-23T18:11:38.362Z` (registry). GitHub README (v1.x/main note): "v1.x ... implements the MCP spec up to 2025-11-25". |
| Поддерживаемая версия протокола (v1.x) | До `2025-11-25` (включительно) | https://www.npmjs.com/package/@modelcontextprotocol/sdk ; https://github.com/modelcontextprotocol/typescript-sdk | README v1.x: "implements the MCP spec up to 2025-11-25". |
| Статус v1.x | Maintenance line; bug fixes/security updates не менее 6 месяцев после релиза v2 (2026-07-27) | https://github.com/modelcontextprotocol/typescript-sdk ; https://www.npmjs.com/package/@modelcontextprotocol/sdk | README v1.x на GitHub/npm. |
| TS SDK v2 (current stable line), пакеты | `@modelcontextprotocol/server` + `@modelcontextprotocol/client` (+ `@modelcontextprotocol/core` и др.) | https://github.com/modelcontextprotocol/typescript-sdk ; https://ts.sdk.modelcontextprotocol.io/v2/ ; https://registry.npmjs.org/@modelcontextprotocol/server | GitHub README: "v2 ... stable release line, implementing the 2026-07-28 MCP spec". npm registry: `@modelcontextprotocol/server@2.5.0` published `2026-12-08T15:41:51.58Z`; `@modelcontextprotocol/client@2.5.0` published `2026-12-08T15:40:50.339Z`. |
| Поддерживаемая версия протокола (v2) | `2026-07-28` (MCP spec) | https://github.com/modelcontextprotocol/typescript-sdk ; https://ts.sdk.modelcontextprotocol.io/v2/ | README/docs v2: "implementing the 2026-07-28 MCP spec". |
| Последний релиз v2 (по GitHub releases) | `2.5.0` | https://github.com/modelcontextprotocol/typescript-sdk/releases | GitHub releases: `2.5.0` released 08 Dec 15:44 (`v2.5.0`, commit `afbf9de`), пакеты server/client/core 2.5.0. |

## 3) Требования initialize / tools/list для Streamable HTTP

### 3.1 Ревизия 2025-11-25 (legacy/handshake era; поддерживается TS SDK v1.x)

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| Инициализация обязательна | `initialize` MUST быть первым взаимодействием клиент-сервер; клиент шлёт `initialize` request (protocolVersion, capabilities, clientInfo); сервер отвечает `InitializeResult`; после успешного ответа клиент MUST отправить `notifications/initialized`. | https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle | Lifecycle (2025-11-25): "The initialization phase MUST be the first interaction..." / "client MUST initiate..." / "After successful initialization, the client MUST send an `initialized` notification". |
| Версия протокола при initialize | Клиент MUST отправить `protocolVersion` в `initialize`; при поддержке сервер MUST ответить той же версией, иначе MUST ответить другой поддерживаемой (SHOULD latest). При несовместимости клиент SHOULD disconnect. | https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle | Lifecycle (2025-11-25), "Version Negotiation". |
| HTTP заголовок версии (Streamable HTTP, 2025-11-25) | Клиент MUST включать `MCP-Protocol-Version: <protocol-version>` на все последующие HTTP-запросы к MCP server после инициализации. | https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle ; https://modelcontextprotocol.io/specification/2025-11-25/basic/transports | Lifecycle/Transports (2025-11-25), "Protocol Version Header". |
| Streamable HTTP transport (2025-11-25) | Один MCP endpoint (POST обязательно; GET опционально для SSE). Клиент шлёт JSON-RPC сообщения через POST; `Accept` должен включать `application/json` и `text/event-stream`. Для JSON-RPC request сервер отвечает JSON или SSE stream. | https://modelcontextprotocol.io/specification/2025-11-25/basic/transports | Transports (2025-11-25), "Streamable HTTP" / "Sending Messages to the Server". |
| tools/list | `tools/list` — стандартный метод списка инструментов (server capability `tools`). Ревизия 2025-11-25 не меняет сам факт наличия `tools/list`; изменения 2025-11-25 касались tool name guidance, validation errors, tasks и др. (см. changelog). | https://modelcontextprotocol.io/specification/2025-11-25/changelog ; https://modelcontextprotocol.io/specification/2025-11-25/server/tools (раздел спецификации) | Changelog 2025-11-25 (контекст изменений); capability `tools` в Lifecycle. |

### 3.2 Ревизия 2026-07-28 (modern era; поддерживается TS SDK v2)

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| initialize удалён (breaking) | Удалены `initialize`/`notifications/initialized` handshake. Версия протокола и capabilities клиента передаются в каждом запросе в `_meta` (`io.modelcontextprotocol/protocolVersion`, `io.modelcontextprotocol/clientCapabilities`). | https://modelcontextprotocol.io/specification/2026-07-28/changelog ; https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning | Changelog 2026-07-28, Major change #2. |
| server/discover | Сервер MUST реализовать `server/discover` (advertise supported versions/capabilities/identity). Клиент MAY вызвать до других запросов. | https://modelcontextprotocol.io/specification/2026-07-28/changelog ; https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning | Changelog 2026-07-28, Major change #3; Versioning: "Servers MUST implement `server/discover`". |
| Streamable HTTP (2026-07-28) | Один MCP endpoint, поддерживает POST. Каждый JSON-RPC request/notification — отдельный POST. Клиент MUST включать `Accept: application/json, text/event-stream` и заголовки метаданных запроса, включая `MCP-Protocol-Version` (должен совпадать с `_meta.io.modelcontextprotocol/protocolVersion`). GET endpoint удалён; session (`Mcp-Session-Id`) удалён. | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http | Transports/Streamable HTTP (2026-07-28): "supports POST"; "client MUST include an `Accept` header..."; "Every POST request ... MUST include an `MCP-Protocol-Version` header"; changelog notes removal of GET/sessions. |
| tools/list (2026-07-28) | `tools/list` остаётся методом списка tools (server capability `tools`). Для него действует кэшируемый результат (`ttlMs`, `cacheScope`) и рекомендация детерминированного порядка. | https://modelcontextprotocol.io/specification/2026-07-28/changelog ; https://modelcontextprotocol.io/specification/2026-07-28/server/tools (раздел спецификации) | Changelog 2026-07-28: Minor change #3 (deterministic order for tools/list), #5 (CacheableResult for tools/list etc.). |
| Совместимость legacy/modern | Клиент/сервер могут быть dual-era. Modern клиенты пробуют modern запрос; при несовместимости версии получают `UnsupportedProtocolVersionError`. Для interop с 2025-11-25 и ранее — backward compatibility rules. | https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning ; https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http | Versioning/Backward Compatibility (2026-07-28). |

## 4) Breaking changes после ревизии 2025-06-18

### 4.1 Изменения в 2025-11-25 (относительно 2025-06-18)

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| Явно помеченных "breaking" в changelog 2025-11-25 нет | Changelog 2025-11-25 структурирован как Major/Minor/Other/Governance; формулировки "breaking change" не используются. Есть изменения поведения/требований, которые могут быть несовместимы для реализаций (см. ниже). | https://modelcontextprotocol.io/specification/2025-11-25/changelog | Changelog 2025-11-25. |
| Потенциально несовместимое (требование) — Origin validation для Streamable HTTP | "Clarify that servers must respond with HTTP 403 Forbidden for invalid Origin headers in Streamable HTTP transport." (PR #1439) | https://modelcontextprotocol.io/specification/2025-11-25/changelog | Changelog 2025-11-25, Minor change #3. |
| Потенциально несовместимое (семантика ошибок) | "Clarify that input validation errors should be returned as Tool Execution Errors rather than Protocol Errors..." (SEP-1303) | https://modelcontextprotocol.io/specification/2025-11-25/changelog | Changelog 2025-11-25, Minor change #5. |
| Потенциально несовместимое (схема/формат) | `ElicitResult`/`EnumSchema` обновлены (SEP-1330); payloads decoupled в standalone param schemas (SEP-1319). | https://modelcontextprotocol.io/specification/2025-11-25/changelog | Changelog 2025-11-25, Major #5 / Other schema changes #1. |

### 4.2 Изменения в 2026-07-28 (относительно 2025-11-25; после 2025-06-18)

| Факт | Значение | Источник (URL) | Дата/версия по источнику |
|---|---|---|---|
| Удаление protocol-level sessions / Mcp-Session-Id | Major breaking architectural change для Streamable HTTP. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #1. |
| Удаление initialize/notifications/initialized handshake | Major breaking; заменено per-request `_meta` version/capabilities. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #2. |
| Замена GET+subscribe/unsubscribe на `subscriptions/listen` | Major breaking для уведомлений. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #4. |
| Удаление `ping`, `logging/setLevel`, `notifications/roots/list_changed` | Major breaking. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #5. |
| Tasks вынесены в extension + redesign | Major breaking (tasks API shape). | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #6. |
| MRTR заменяет server-initiated requests (sampling/elicitation/roots/list и т.п.) | Major breaking паттерн взаимодействия. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #7. |
| Все results требуют `resultType` (`complete`/`input_required`) | Major breaking (с правилом совместимости для старых серверов без поля). | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #8. |
| Удаление SSE stream resumability / `Last-Event-ID` / redelivery | Major breaking. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Major #9. |
| Изменение error code resource not found `-32002` -> `-32602` | Minor but wire-incompatible для клиентов, матчящих код. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Minor #6. |
| Удаление `notifications/elicitation/complete` и `elicitationId` (URL elicitation) | Breaking removal of 2025-11-25 fields/notification under MRTR. | https://modelcontextprotocol.io/specification/2026-07-28/changelog | Changelog 2026-07-28, Minor #11. |

## Ограничения / непроверенное

- Точная минута/секунда публикации на сайте spec не вынесена отдельным полем на страницах versioning/changelog; использованы даты GitHub Release страниц (`2026-07-28` = 28 Jul 16:47, `2025-11-25` = 25 Nov 21:17) и явная дата ревизии в самом идентификаторе/страницах спецификации.
- Для TS SDK npm registry отдаёт точные timestamps публикации пакетов (`2026-12-08T15:41:51.58Z` server v2.5.0, `2026-10-23T18:11:38.362Z` sdk v1.32.2). Это даты публикации пакетов, не даты "поддержки протокола" как отдельного события.
- Вопрос о "актуальном официальном TypeScript SDK" двусмысленен из-за двух официальных линий (v1 maintenance `@modelcontextprotocol/sdk`, v2 current `@modelcontextprotocol/server`+`@modelcontextprotocol/client`); приведены обе с источниками.
- Не проверялось поведение конкретных реализаций/серверов, только спецификация и официальные SDK-источники.

Проверено: открыты официальные страницы spec (versioning, 2025-11-25 changelog/lifecycle/transports, 2026-07-28 changelog/versioning/streamable-http), GitHub releases modelcontextprotocol/modelcontextprotocol (2025-11-25, 2026-07-28), npm registry metadata для @modelcontextprotocol/sdk/server/client, GitHub README/typescript-sdk releases snippets.