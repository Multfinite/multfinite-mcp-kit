---
id: meta.project
title: "Паспорт проекта"
type: meta
status: draft
authority: invariant
visibility: internal
version: "1.0"
updated: "2026-12-16"
---

# Паспорт проекта

## Идентичность

| Поле | Значение |
| --- | --- |
| Название | Multfinite MCP Kit |
| Что делает | Набор скриптов и конфигураций для запуска MCP-серверов и gateway на Linux/WSL и Windows (GLOBAL Docker + LOCAL native) |
| Для кого | Владелец/оператор MCP-инфраструктуры |
| Владелец | `maintainer` |
| Статус | draft |

## Активные домены

| Домен | Каталоги | Зачем подключён |
| --- | --- | --- |
| `software` | `common/`, `linux/`, `windows/`, `tests/`, `ci/` | скрипты, gateway, конфиг, тесты |
| `docs` | `docs/`, `README.md` | руководства, справочники, эксплуатация |

## Карта репозитория

| Путь | Что |
| --- | --- |
| `common/` | общая логика GLOBAL/LOCAL, gateway, compose, контроль жизненного цикла |
| `linux/` | установщики/запуск/автозапуск Linux |
| `windows/` | установщики/запуск/автозапуск Windows |
| `docs/` | пользовательские руководства и справочники |
| `docs/reference/` | форматы/контракты (doctor-report, upstreams, config-api, mDNS, rotate-key, MCP spec notes) |
| `tests/` | тесты |
| `ci/` | CI-гейты |
| `meta/` | внутренние HYAI-артефакты проекта (планы/отчёты) |
