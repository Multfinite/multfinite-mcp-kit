# HTML templates (interface I4, SW-E2.1)

`templates/*.html.tmpl` is the **single source of HTML** in this repository.
Generated `*.html` files are build output (written to `dist/` by `gen-pages`,
SW-E2.2, and by the doctor HTML step, SW-E5.2) and must never be committed:
`/dist/*.html` is ignored (see repo-root `.gitignore`), and CI gate SW-E7.1b
re-checks that a fresh generation reproduces them byte-for-byte.

## Placeholder contract for `gen-pages` (SW-E2.2)

- Syntax: `{{token}}` — token is `snake_case`. Substitution is verbatim
  replacement; **no logic, loops or conditionals in templates**.
- The generator HTML-escapes every value it substitutes, except tokens
  ending in `_rows`: those are pre-rendered table rows built by the
  generator itself from already-escaped cell values.
- Values come only from `kit.config.yaml` via `resolve-env` (`KIT_*`) and
  from live status checks — never from hard-coded hostnames, IP addresses
  or absolute filesystem paths (SEMANTIC-MAP §3). `route_path` is built
  from config names using the route pattern `/{machine}/{service}/mcp`.
- A template token with no value supplied by the generator is a generator
  bug: `gen-pages` must fail instead of emitting an unresolved `{{token}}`.

## Templates and their tokens

| Template | Generated page | Tokens |
|---|---|---|
| `index.html.tmpl` | `dist/index.html` | `title`, `generated_at`, `overall_status`, `overall_status_class`, `machines_count`, `services_count`, `machines_rows` |
| `service.html.tmpl` | `dist/<machine>-<service>.html` | `title`, `generated_at`, `machine_name`, `service_name`, `route_path`, `status`, `status_class`, `detail` |
| `doctor-report.html.tmpl` | `dist/doctor-report.html` | `title`, `generated_at`, `overall_status`, `overall_status_class`, `summary`, `checks_rows` |

`generated_at` is an ISO-8601 timestamp string (used as both the
`datetime` attribute and the visible text). `*_class` tokens are one of
`ok`, `warning`, `error` and only select a CSS class.
`machines_rows` cells: machine name, service name, route path, status.
`checks_rows` cells: component, machine, check name, status, detail.
Row order is owned by the generator (config order for machines;
doctor-report order for checks), not by the template.

## Generator `gen-pages` (SW-E2.2)

`gen-pages.mjs` (Node, standard library only; `gen-pages.sh` / `gen-pages.ps1`
are thin wrappers forwarding to it) renders every template above into
`paths.dist_dir` from `kit.config.yaml`:

    node gen-pages.mjs [--config <path>] [--out-dir <path>]
                       [--templates-dir <path>] [--generated-at <ISO-8601>]

- Service status comes from the config `enabled` flag (`ok` when enabled,
  `disabled`/`warning` otherwise); no network requests are made. The doctor
  page consumes `dist/doctor-report.json` (SW-E5.1) when it already exists,
  otherwise it lists the configured machines/services. For the SW-E5.1
  schema (SW-E5.2) the doctor page is derived entirely from that JSON:
  `generated_at` verbatim, `summary` from its `summary`/`components`
  objects, one `checks_rows` entry per component check plus one per
  machine service (component=`doctor`, check=service name, detail=service
  error or `via <source> <path>`), overall `error` on any error, else
  `warning` on any `missing`/`disabled` class, else `ok`.
- Reproducibility: `generated_at` is never the wall clock. It resolves to
  `--generated-at`, else `SOURCE_DATE_EPOCH` (seconds), else the newest
  modification time of the inputs (config, templates, doctor JSON) in UTC.
  Regenerating from unchanged inputs therefore yields byte-identical pages
  (empty diff); output uses LF line endings and atomic writes.
- A template token with no supplied value fails the run (exit != 0, token
  named) before any page is written.
