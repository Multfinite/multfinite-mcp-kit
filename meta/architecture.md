---
id: meta.architecture
title: "Архитектура проекта"
type: architecture
status: draft
authority: contract
visibility: internal
version: "1.0"
updated: "2026-12-16"
---

# Архитектура

Нормативная пользовательская архитектура — в [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md).
Этот файл фиксирует только границы и ссылки на внутренние артефакты.

## Границы

- GLOBAL: Docker-стек MCP-серверов + gateway (loopback).
- LOCAL: нативные MCP-серверы + локальный gateway.
- Маршрут вызова: `/{machine}/{service}/mcp` через nginx -> gateway -> MCP-сервер.
- Конфиг: `kit.config.yaml` + `kit.schema.json`; значения путей через `resolve-env` (`KIT_*`).
- Секреты: только `secrets/*.example` в репозитории; реальные секреты вне git.

## Внутренние артефакты

- [Смысловая карта (план)](reports/plans/2026-12-14-semantic-map.md)
- [План отдела software](reports/plans/2026-12-14-software-department-plan.md)
- [План отдела docs](reports/plans/2026-12-14-docs-department-plan.md)
- [Инвентаризация gateway](reports/software/2026-12-14-sw-inv-1-kit-gateway.md)
