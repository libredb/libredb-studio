# SQLite provider package

`@libredb/provider-sqlite` is the SQLite provider of LibreDB Studio as a provider package: a database file on the Studio server or an in-memory database, opened through the runtime's `node:sqlite`, a file's statements run in a child process the host can stop, the object tree and the Source tab, four monitoring panels, vacuum, analyze, reindex and the integrity check, the agent's reads under SQLite's own read-only open, and the built-in "Sample (Employees)" database.
It is built against contract 0.1 of `@libredb/provider-sdk`, and its build writes one ES module, `dist/index.mjs`, the manifest's `runtime.entry`.
Every fact below that the manifest states is the manifest's: `libredb-provider.json` is the source, and this page points to it rather than restating it where it can.

## The engine

The package serves one engine, `sqlite`, displayed as SQLite.
The manifest's `compatibility` names one product, SQLite, at the library `node:sqlite` carries in the runtime that serves Studio: 3.53.4 in Node v24.22.1 and in Bun 1.4.4.
The package has no run-time dependency: the driver is Node's own `node:sqlite`, under Node and under Bun alike, and the child process is started from `node:child_process`.
It imports no `bun:` module, which Studio's admission refuses in a package.

## Connection

The connection has one field, `database`: a path to a database file, or `:memory:` for an in-memory database.
A connection string is accepted in its place, with a leading `file:` removed.
The package opens the file Studio admitted (`ctx.admittedFile`) and nothing else: Studio resolves the path against its working directory and refuses a reserved path, a NUL byte and a path its check cannot read before the package is called, so an open handed no admitted file is refused by name.
Whether the caller may open a file at all, the file access posture, is Studio's check before the open, read from the manifest's grants (`readsFileAccessPosture`, `deniedFileAccessRefusal`).
The manifest does not offer the SSH tunnel: SQLite opens a file on the Studio server, so there is no address to forward to, and the refusal sentence says how to clear a tunnel a stored connection still carries.
A file the process cannot write is opened read-only; an open waits up to `SQLITE_OPEN_BUSY_TIMEOUT_MS` for another connection's lock during its PRAGMAs and then sets the wait back to 0.

## Where a statement runs

`node:sqlite` is synchronous: a long statement holds the thread that called it.
So a file's statements run in a child process, started as `node -e` with its program inline, which a cancel or a deadline stops by killing it; the next statement starts a fresh child.
Under Node the child is the running executable, and under Bun it is a real `node` from `PATH`.
An in-memory database stays in Studio's process, since a child cannot share it, and so does a file when `LIBREDB_SQLITE_WORKER` turns the worker off.
Such a session's open states that its statements run on the host's thread and withdraws `console.cancel`, so the editor shows Cancel as unavailable rather than offering it.
The child's environment is exactly the names the manifest's `runtime.env` declares, read through the call's declared environment and never from the process:

| Name | Purpose |
|---|---|
| `LIBREDB_SQLITE_WORKER` | `0`, `false`, `no` or `off` runs a file's statements in Studio's own process, which a cancel cannot stop; unset or any other value runs the child |
| `LIBREDB_SQLITE_WORKER_TIMEOUT_MS` | a watchdog in milliseconds on every request to the child: an answer that has not arrived by then kills it; unset, or a value that is not a positive number, sets none |
| `PATH` | handed to the child, whose spawner resolves the `node` executable against it |
| `SYSTEMROOT` | handed to the child as `SystemRoot` on Windows, which the Node runtime needs to load its own libraries |
| `TEMP` | handed to the child on Windows, where SQLite places its temporary files |
| `TMP` | handed to the child on Windows, where SQLite places its temporary files |
| `TMPDIR` | handed to the child on POSIX, where SQLite places its temporary files |
| `HOME` | handed to the child on POSIX, which the Node runtime reads for its home directory |
| `USERPROFILE` | handed to the child on Windows, which the Node runtime reads for its home directory |
| `ELECTRON_RUN_AS_NODE` | handed to the child so a child of an Electron host, the VS Code extension's backend, starts as Node |

Every value crosses the line to the child in the SDK's value codec, so a 64-bit integer past 2^53 and a BLOB keep their exact value.
A statement still running in the child when Studio's process is killed runs to its end, since the driver has no interrupt; the child exits then.
Nothing is written to a log: where the child dies before answering, its last stderr text is carried in the failure's message.

## The calls

### Console execute, cancel and the end of a scope

`console.execute` honours `params` and `readOnly`.
The manifest states host paging, so Studio writes a SELECT's page before the statement is sent, and the package sends every statement exactly as it receives it.
A result's columns carry the type the engine declared where it declared one.
`console.cancel` is offered on a file's session and kills its child; a cancelled statement is answered as cancelled.
`console.endScope` rolls back a transaction a script left open.
No transaction call is offered.

### The tree and the Source tab

SQLite has zero container levels: a connection addresses one database, and every object in it is addressed by a bare name.
The manifest states four kinds, table, view, index and trigger, the trigger under the object it fires on; a table takes row writes and a view does not.
The Source tab shows the definition `sqlite_schema` stores, the author's own text.

### Maintenance and monitoring

The manifest offers vacuum over the whole database, analyze and reindex per table and over the whole database, and the integrity check.
The overview, tables, indexes and storage panels are offered; performance, slow queries and sessions are not, since SQLite keeps no statement statistics and serves one process.
Sizes come from the page counters and from `dbstat` where the runtime's SQLite carries it.

## Errors

A statement the engine refused is a `query` error in SQLite's own words, read from `node:sqlite`'s extended result code.
A configuration the package refuses before it opens anything is `config`, and a file that could not be opened is `connection`.
A statement stopped by a cancel is `cancelled`, one stopped by the child's watchdog `timeout`, and a child that stopped or could not be reached is `database`, its message naming why.

## Agent mode and MCP

A session opened under the read-only policy opens the file with SQLite's own read-only open, so the engine refuses a write and a missing file is never created, and sets `PRAGMA query_only`, read back at open and before every read-only statement, which refuses a write to any file, `VACUUM INTO` included.
An in-memory target is refused with `PROFILE_UNSUPPORTED_TARGET`: a read-only open of an anonymous database can only yield an empty one.
Each read-only statement runs under the call's deadline, which kills the child, and its answer is refused, never cut, past the row or byte budget.
The agent's catalog reads, the catalog capture, its table profile's two shape tests and its statistics reading are functions of the record's function table (`src/overlay.ts`, with the DDL reader in `src/ddl.ts`), under the names the manifest's `agent.overlay` states.
Row estimates are read from `sqlite_stat1` where the database holds it; SQLite records no per-column statistics.
On MCP, `run_read_query` runs a SELECT (a WITH is fine), VALUES, or EXPLAIN, as the manifest's `sqlText.readQueryForms` states, and Studio pages it with `LIMIT n OFFSET m`.

## The built-in sample

The manifest's `sample` declares the "Sample (Employees)" database: `sample/employee.db`, with its SHA-256 digest and size, which Studio copies from the admitted artifact into its data directory at boot.
The file is the Employees Sample Database in WAL journal mode, redistributed under CC BY-SA 3.0; `sample/ATTRIBUTION.md` beside it names its sources and the changes made to it, and the artifact's `THIRD_PARTY_NOTICES.txt` names its license.
`node generate-sample.mjs` rewrites it from the rollback template by setting header bytes 18 and 19 to 2, and `--out <file>` writes the same bytes elsewhere; a change is a rerun and a new digest and size in the manifest.

## Measurements

| Constant | Value | What it bounds |
|---|---|---|
| `SQLITE_OPEN_BUSY_TIMEOUT_MS` | `2000` | the time an open's PRAGMAs wait for another connection's lock |

## The build

`node build.mjs --outdir <absolute directory>` bundles `src/index.ts`, the SDK included, into `dist/index.mjs` with esbuild, writes `THIRD_PARTY_NOTICES.txt` beside it, and copies the sample and its attribution.
The bundle includes nothing from under `node_modules`, and the build refuses one that would.

## Tests

`tests/unit` holds the package's modules, the manifest and the record's rules, and `tests/integration` drives the record as Studio's host serves it, on an in-memory database and on files, with the child process, and under a real Node child for the in-process handle.
