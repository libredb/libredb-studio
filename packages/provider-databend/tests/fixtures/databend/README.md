# Databend captures

What Databend's HTTP query API answered over `node:http` before any provider code ran, one scenario per file.
The Databend transport tests and the replay read these files; no test here reaches a live server.

## Where they come from

Studio's Databend evidence harness wrote them, scenario by scenario, against the `databend-http` fixture of Studio's `docker/databend/` (the `local-` directory) and against a Databend Cloud tenant over HTTPS on 443 (the `cloud-` directory).
That harness, its scenario plan and its scrub drove Databend's legacy provider and left the repository with it (#3156), so no kit here captures again: a re-capture kit in this package is owed before the captures can be refreshed.
Each directory is named `<target>-<date>-v<version>/`, the UTC day of the run and the server's `x-databend-version` header, and holds one file per scenario plus `manifest.json`.
`manifest.json` names the target, the Studio commit the harness ran from, the harness files that differed from that commit, the image as `tag@digest` (on Cloud, `Databend Cloud`, with a `region` field that is always the placeholder `<region>`), the answer of `SELECT version()`, the date, and each scenario's result, time in milliseconds and number of exchanges.
On Cloud every name of `libredb_demo` reads `studio_demo`, three scenarios ran on Cloud only and two locally only, and a gateway refusal is recorded as the gateway wraps it.

The replay reads `local-2026-10-08-v1.2.951-nightly/`, every scenario the local target ran, which `DATABEND_CAPTURE_RUNS` in `tests/helpers/fixtures.ts` names.
No test replays `cloud-2026-10-08-v1.2.951-nightly/`, which is kept as the record of the Cloud acceptance.

Each scenario file holds its exchanges in order, each with the plan step that sent it (`query`, `pages`, `next`, `final`, `kill` or `logout`), the request (method, path, allow-listed headers, body) and the answer (status, allow-listed headers, body).
A body that is not JSON, such as the empty answer to a kill, is kept as `{"text": ...}`.

## The scrub

Every exchange passed through the harness's scrub before it was written (C23).
Only the named request headers (`content-type`, `x-databend-client-caps`, `x-databend-session`, `x-databend-query-id`, `x-databend-warehouse`), the named answer headers (`content-type` and the `x-databend-query-*`, `x-databend-session*` and `x-databend-version` headers) and the named fields of the request and of the answer are kept; `dropped` lists the field names that were not.
`authorization`, cookies and dates never reach a file.
Query, session and node ids become `<query-N>`, `<session-N>` and `<node-N>`, the same placeholder for the same id across every file of a run, inside links, `session.internal` and the base64 `x-databend-session` header too, which is encoded again with its `=` padding so a replay can send it.
IP addresses become `<ip-N>`, user names `<user-N>` and a Cloud tenant `<tenant>`.
Locally `<user-1>` is the default user `libredb` and `<user-2>` is `studio_reader`; on Cloud `<user-1>` is `studio`, `<user-2>` is `studio_reader` and `<user-3>` is `studio_scratch`, the user the wrong password is sent for.
The `x-databend-warehouse` request header shows what each Cloud request named: the tenant's own warehouse becomes `<warehouse>`, while the stock name `default` and the plan's unknown `studio_no_such_wh` are kept as sent, and `no-warehouse` sends none.
The harness wrote nothing at all while any file held a password or a `user:password`, raw, percent-encoded in either case, form-encoded, in standard or URL-safe base64 with or without padding, or escaped inside a JSON text, the host, the tenant, the warehouse, the region, an email address or the egress IP.
Keys were read as well as values, and a string that read as base64, or one of up to 64 KiB that was a JSON text, was read decoded too, up to four layers deep.
A warehouse named `default`, Databend Cloud's stock name, was not looked for, since every catalog a capture shows is named so; the host still carries the tenant and the region, and they were.
An error the harness stopped on was printed with the same names replaced, so a DNS or TLS failure did not show the host on the terminal either.

## The scenarios

| Scenario | What it shows |
|---|---|
| `version` | `SELECT version()`, the source of the manifest's server version |
| `select-pages` | 25 rows over three pages with `max_rows_per_page: 10`, the `next_uri` chain to the final link |
| `every-type` | Every row of `libredb_demo.every_type` in the `display` result mode: unsafe `Int64`, `UInt64` at its maximum, `NaN` and both infinities, nested NULLs, upper-case hex `Binary`, `UInt16` and `UInt32` at their maximum, `Interval`, `Geometry` and `Geography` as GeoJSON, `Vector(2)`, `Timestamp_Tz` with its offset, `Variant`, `Array`, `Map`, `Tuple` and the `Bitmap` placeholder |
| `show-create-every-type` | The DDL the replay re-creates the every-type table from |
| `show-create-materialized-view` | `SHOW CREATE MATERIALIZED VIEW` of `libredb_demo.every_type_mv`, backticked DDL |
| `ddl` | A `CREATE TEMP TABLE` answer: `has_result_set: false` and `need_keep_alive: true`, then the logout |
| `dml` | An `INSERT` answer, one row in the column `number of rows inserted` |
| `temp-table-logout` | A temporary table that `need_keep_alive` keeps, its logout, and the 1025 Unknown table that follows in the same session |
| `begin` | `BEGIN` answering `txn_state: Active`, then `ROLLBACK` answering `AutoCommit` |
| `session-echo` | Pinned session settings echoed back, the unknown `no_such_setting` dropped from the echo |
| `error-position` | An in-body 1005 over HTTP 200 whose message carries `--> SQL:1:10` |
| `auth-401` | A wrong password: HTTP 401 with 5100; on Cloud the gateway's `AuthorizationFailed` envelope, with the 5100 in its message |
| `kill` | A running query, its kill (an empty 200), and the 400 its next page answers afterwards |
| `final` | A query closed by its final link after the first of three pages, and the 400 its next page answers afterwards |
| `reader` | `studio_reader` reading `libredb_demo` as `studio_ro` |
| `insert` | Local only: an `INSERT` into `studio_demo.notes`, a table that outlives the client session, answering one row in `number of rows inserted` with `need_keep_alive: false`, so no logout follows |
| `final-kill` | Local only: the `final` flow, `Running` with 10 of 25 rows, its final, and the 400 its next page answers, then the kill of the closed query, an empty 200 |
| `no-warehouse` | Cloud only: no `x-databend-warehouse` header, refused by the gateway with HTTP 400 and `error.kind` `WarehouseHeaderRequired` |
| `unknown-warehouse` | Cloud only: `x-databend-warehouse: studio_no_such_wh`, refused with HTTP 400 and `error.kind` `BadWarehouse`, the name in the message |
| `forbidden` | Cloud only: `SHOW WAREHOUSES` as `studio`, refused with HTTP 403 and `error.kind` `ForbiddenAccessUser` |

The answer's `error` keeps `code`, `kind`, `message` and `detail`: the Cloud gateway's own refusals carry a `kind` and no `code` (I19).

The harness wrote nothing but temporary tables it created, which end with their client session, plus the `insert` scenario's rows in `studio_demo.notes` of the local fixture, which `docker/databend/seed.sh` resets.
