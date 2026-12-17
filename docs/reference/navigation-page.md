# Страница навигации (`dist/index.html`)

Документ фиксирует **текущие** требования к навигационной (индексной) странице комплекта.
Источник истины — реализация и тесты: `templates/index.html.tmpl`, `gen-pages.mjs`,
`templates/README.md`, `tests/test-gen-pages.mjs`, `kit-status.mjs`, `pages-mcp.mjs`,
`docs/OPERATIONS.md`.

## Назначение

`dist/index.html` — главная страница сгенерированного набора HTML-страниц kit.
Она даёт навигацию по машинам/сервисам конфигурации и ссылку на doctor-отчёт.

## Источник и генерация

- Единственный источник HTML — шаблон `templates/index.html.tmpl` (SW-E2.1).
- Генератор: `node gen-pages.mjs` (`gen-pages.ps1`/`gen-pages.sh`) пишет результат в `paths.dist_dir` (по умолчанию `dist/`).
- Генерируемый `dist/index.html` — артефакт сборки: в git не коммитится (`/dist/*.html` в `.gitignore`), CI проверяет воспроизводимое byte-for-byte совпадение.
- `pages-mcp` инструмент `regenerate_pages` вызывает `gen-pages.mjs` и возвращает список страниц, включая `index.html`.

## Состав страницы (обязательное содержимое)

Страница должна содержать:

1. Документный каркас: `<!doctype html>`, `<html lang="en">`, `<meta charset="utf-8">`, viewport meta.
2. Заголовок `<title>{{title}}</title>` и `<h1>{{title}}</h1>` (`title` = `Multfinite MCP Kit`).
3. Время генерации: `<time datetime="{{generated_at}}">{{generated_at}}</time>`.
4. Общий статус: текст `{{overall_status}}` с CSS-классом `status-{{overall_status_class}}`.
5. Сводные счётчики: `Machines: {{machines_count}} · Services: {{services_count}}`.
6. Таблицу навигации по сервисам с колонками `Machine | Service | Route | Status` и телом `{{machines_rows}}`.
7. Ссылку на doctor-отчёт: `<a href="doctor-report.html">Doctor report</a>`.

## Данные и плейсхолдеры

- Синтаксис плейсхолдера: `{{token}}` (`snake_case`). Логики/циклов/условий в шаблоне нет.
- Токены index-страницы: `title`, `generated_at`, `overall_status`, `overall_status_class`, `machines_count`, `services_count`, `machines_rows`.
- Подстановка дословная. Все значения HTML-экранируются, кроме токенов с суффиксом `_rows` — они содержат заранее собранный генератором HTML из уже экранированных ячеек.
- `machines_rows` — строки `<tr><td>machine</td><td>service</td><td>route</td><td>status</td></tr>` в порядке машин/сервисов из `kit.config.yaml`.
- `route_path` формируется детерминированно из имён конфига: `/{machine}/{service}/mcp`.
- Значения берутся только из `kit.config.yaml` (через разбор конфига/`KIT_*`) и детерминированных правил статуса; сетевых запросов нет. Абсолютные пути, хостнеймы/IP-адреса и секреты в страницу не попадают.
- Неразрешённый `{{token}}` — ошибка генератора: `gen-pages` завершается с ошибкой (exit != 0) и не пишет частично сгенерированную страницу.

## Семантика статуса

- Статус сервиса на индексной странице берётся из `enabled` в конфиге: `ok` при `enabled: true`, иначе `disabled` (класс предупреждения).
- Общий статус страницы: `warning`, если есть хотя бы один не-enabled сервис; иначе `ok`.
- `*_status_class` принимает только `ok` / `warning` / `error` и используется только как CSS-класс.

## Воспроизводимость и запись

- `generated_at` — не текущее время стены. Порядок выбора: `--generated-at`, иначе `SOURCE_DATE_EPOCH` (секунды), иначе самое новое mtime входов (конфиг, шаблоны, `dist/doctor-report.json` при наличии), в UTC ISO-8601.
- При неизменных входах повторная генерация даёт byte-identical результат (пустой diff).
- Вывод нормализуется в LF, запись атомарная (temp file + rename).

## Проверки/инварианты (текущие)

- `tests/test-gen-pages.mjs`: есть `index.html`; нет неразрешённых `{{token}}`; нет Windows-абсолютных путей и IPv4; doctype/LF; корректные route/счётчики; воспроизводимость второго запуска; экранирование значений; падение на неизвестном токене.
- `kit-status.mjs` считает страницу ошибочной, если она отсутствует, пуста, содержит неразрешённый `{{token}}` или расходится по `generated_at` с остальными страницами.
- `pages-mcp regenerate_pages` ожидает наличие `index.html` в наборе сгенерированных страниц.
