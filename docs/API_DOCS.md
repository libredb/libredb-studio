# API reference

Studio's server is a Next.js app, and every route is a file `src/app/**/route.ts`: all of them under `/api/`, except `/health`.
This page lists each route with who may call it and what it does; the route file is the authority for its body and its answers.
Bodies are JSON unless a row says otherwise.
[`tests/unit/api-docs-routes.test.ts`](../tests/unit/api-docs-routes.test.ts) holds the table to the route files: one row per file, with the methods the file exports.

## Authentication

[`src/proxy.ts`](../src/proxy.ts) runs before every route and is the authority for which paths are public.
Any other request needs one of these:

- The session cookie, a signed JWT set by a sign-in route (`local`, `oidc` or `openshift`, `NEXT_PUBLIC_AUTH_PROVIDER`; [OIDC.md](OIDC.md), [OPENSHIFT.md](OPENSHIFT.md)).
  Without one an API request is answered 401 with the code `AUTH_REQUIRED`, and a page is redirected to the sign-in page.
- An identity provider's access token as `Authorization: Bearer <token>`, on API routes only, while that channel is turned on ([OIDC.md](OIDC.md)).
- For `/api/mcp` only, an MCP token a signed-in user minted at `/api/mcp/token`; no cookie is read on that path.

The proxy is not the only check: every route that reaches a database or a model verifies the session again and applies its rate limit ([`src/lib/api/require-session.ts`](../src/lib/api/require-session.ts)).
An agent route that starts model work is counted with the questions (20 in 60 seconds by default); one that reads what is stored, runs a recorded statement again or stops a run is counted with the queries (120 in 60 seconds).
`/api/admin/settings`, `/api/admin/settings/copy` and `/api/admin/settings/revert` share a limit of their own, 120 in 60 seconds for all their methods, which no setting changes; the model test is counted with the questions.
An administrator-only route answers a signed-in user without the `admin` role with 403 and the code `ADMIN_REQUIRED`.

A state-changing request (any method but `GET`, `HEAD` and `OPTIONS`) must come from Studio's own host: its `Origin` or `Referer` host must match, or it must carry neither and be `application/json`.
Behind a reverse proxy that rewrites the host, set `ALLOWED_ORIGINS` to the public origin ([REVERSE_PROXY.md](REVERSE_PROXY.md)); a mismatch is answered 403 with the code `ORIGIN_MISMATCH`.

## Errors

An error is answered with a JSON body and the HTTP status:

```json
{ "error": "A sentence for a person", "code": "QUERY_ERROR", "statusCode": 400 }
```

- `error` is always present; `code` is one of `ApiErrorCode` ([`src/lib/api/error-codes.ts`](../src/lib/api/error-codes.ts)) where the route names one.
- `retryable: true` marks an error worth retrying as it is, such as a timeout or a lost connection.
- A database error also carries `kind` and `outcome`, its error record: what kind of failure it was and whether the statement may have reached the database ([`src/lib/api/error-body.ts`](../src/lib/api/error-body.ts)).
- `details` carries what a route adds. Where the database refuses a request's one statement, or the engine's provider package refuses it before sending it, `details.position` is where the fault is placed in the request's `sql`: from 1, in UTF-16 code units, one past the last where the statement ends too early. It is left out where the engine's provider package states no place, where the engine's grant does not let Studio answer the engine's own words, and where the place is in text Studio added to the statement, such as its row limit. An engine counts a few faults in a text of its own, such as the definition of an index it rebuilds, and their place is answered as the engine gave it. A statement refused by the check before the run, with the code `STATEMENT_REFUSED`, carries no `details`.

| Status | Meaning |
|---|---|
| 400 | The request is malformed, a statement failed, or the engine does not offer what was asked |
| 401 | No session, or the database refused the credentials (`AUTH_ERROR`, sometimes with a `fixStatement`) |
| 403 | Not allowed: the role, the origin, or the database's own permission |
| 404 | No such route or record, or a feature this server has turned off |
| 409 | The browser's workspace belongs to another account than the one signed in (`WORKSPACE_OWNER_MISMATCH`), a storage route has nothing to serve an OIDC user yet (`STORAGE_OWNER_PENDING`, `STORAGE_OWNER_ISSUER`, [STORAGE.md](STORAGE.md#oidc-users)) or an `own:` connection holds a secret the server could not open ([Naming a connection](#naming-a-connection)) |
| 413 | The body is larger than the route reads |
| 429 | Rate limited (`RATE_LIMITED`) |
| 499 | The query was cancelled (`QUERY_CANCELLED`) |
| 501 | The engine's package does not support the call |
| 503 | The database, its package or a store Studio needs is unavailable |
| 504 | A deadline passed (`TIMEOUT_ERROR`) |

## Naming a connection

A route that reaches a database takes the connection as an inline `connection` record or as a `connectionId`.
A `connectionId` is `seed:<id>`, a connection from the operator's seed file ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md)), or `own:<id>`, the connection with that `id` in the signed-in user's own server storage.
An inline record whose `id` is in either namespace is resolved by that id, and its own fields are ignored.
`/api/db/connection-containers` takes only an inline record outside both namespaces, and answers any other with 400.

An `own:` id is opened only from the caller's own storage row, while `GET /api/connections/policy` answers `ownConnections.available: true`:

```json
{ "customConnections": true, "ownConnections": { "available": false, "unmet": ["STORAGE_LOCAL", "SWITCH_OFF"] } }
```

`unmet` lists every condition that keeps it off, in this order: `GOVERNANCE_HOLD`, `ACCESS_REVIEW_HOLD`, `SIGN_IN_MODE_HOLD`, `CUSTOM_CONNECTIONS_OFF`, `STORAGE_LOCAL`, `SWITCH_OFF` (`LIBREDB_AI_ON_USER_CONNECTIONS` is off) and `SETTINGS_UNKNOWN` (Studio does not know the stored value of that switch, and keeps it off).
While any is unmet an `own:` id is answered 403 `OWN_CONNECTIONS_UNAVAILABLE`, with a sentence for each condition.
An empty id after `own:`, or one that starts with `seed:`, is answered 400; an id the caller has no connection under is answered 404 `CONNECTION_NOT_FOUND`, whoever else may hold it; a store that cannot be read is answered 503.
A stored connection that breaks a rule, such as an agent credential its engine does not take, is answered 400 with what to change, and one with a secret the server could not open is answered 409 naming the field to enter again ([STORAGE.md](STORAGE.md#connections-the-server-opens-for-their-owner)).

## Routes

Access: **public** needs nothing, **session** needs a signed-in user, **admin** needs the `admin` role, **MCP token** is the machine credential above.

| Path | Methods | Access | What it does |
|---|---|---|---|
| `/health` | GET | public | Liveness, with no dependency. |
| `/api/health` | GET | public | The same liveness answer. |
| `/api/masking-policy` | GET, PUT | session / admin | Reads the deployment-wide display masking policy; saves it (admin, server storage only). |
| `/api/ready` | GET | public | Readiness: the process's governance state, for an orchestrator's probe ([GOVERNANCE.md](GOVERNANCE.md)). |
| `/api/auth/login` | POST | public | Signs in with email and password (local mode). |
| `/api/auth/logout` | POST | public | Signs out, and under OIDC answers the identity provider's sign-out address. |
| `/api/auth/me` | GET | public | The signed-in user, or none. |
| `/api/auth/launch` | POST | public | Signs in with a platform's launch token ([LAUNCH.md](LAUNCH.md)). |
| `/api/auth/oidc/login` | GET | public | Starts OIDC sign-in. |
| `/api/auth/oidc/callback` | GET | public | Ends OIDC sign-in and sets the session cookie. |
| `/api/auth/openshift/login` | GET | public | Starts OpenShift sign-in; 404 outside that mode. |
| `/api/auth/openshift/callback` | GET | public | Ends OpenShift sign-in; 404 outside that mode. |
| `/api/auth/passkey` | GET, POST | session | Lists the user's passkeys; registers, renames or removes one ([PASSKEYS.md](PASSKEYS.md)). |
| `/api/auth/passkey/sign-in` | POST | public | Signs in with a passkey. |
| `/api/auth/totp` | GET, POST | session | The user's TOTP status; begins, confirms or disables enrolment ([MFA.md](MFA.md)). |
| `/api/admin/accounts` | GET, POST | admin | Lists the stored accounts; creates one. |
| `/api/admin/accounts/[email]` | PATCH, DELETE | admin | Changes or removes one stored account. |
| `/api/admin/audit` | GET, POST | admin | Reads the audit display buffer; adds a display-only entry. |
| `/api/admin/discovery` | GET | admin | The status of each platform discovery source. |
| `/api/admin/fleet-health` | POST | admin | Checks the health of many connections at once, up to a bound. |
| `/api/admin/governance` | GET | admin | The governance status. |
| `/api/admin/providers` | GET | admin | The provider packages the server's boot admitted, left out or refused, named only by their lock entries, each with its `state` (`admitted`, `not-in-use` or `refused`) and with `reservedWithoutLine`, the engine ids it serves that are reserved for another package and not handed to it, and the provider install screen's state ([PROVIDER_HOST.md](PROVIDER_HOST.md)); in store mode `install.desiredIsEmpty` says whether the desired set names no package, and `install.bundledInSet` lists each package of it that Studio ships, as `name`, `setVersion`, `bundledVersion` and `bundledIsOlder`. Where the newest version of the set cannot be read, `install.unreadable` is its number. `choice` says what decided the engines in use at start. Its `source` is `variable`, with the engines in `types` and the entries no package names in `unknown`; `governance`, `browser-storage` or `none`, where every engine is in use; `stored`, a saved choice with its `version`, `digest`, `types`, the `newEngines` that came with Studio after it and the packages it names that are `absent`; `store-unreadable`, with `attempts` and `sentence`; or `choice-unreadable`, with `version`, `digest` and `refusals`. Under the last two every engine is in use. |
| `/api/admin/engines` | GET, POST | admin | The engines on the server, which are in use, chosen and depended on, and the earlier choices; saves a choice, adds the engines of one package to it or goes back to an earlier one ([Choosing the engines](#choosing-the-engines)). |
| `/api/admin/providers/catalog` | GET | admin | The newest provider catalog the installer verified, each row with whether this Studio could install it, and each desired set package the catalog no longer lists. |
| `/api/admin/providers/plans` | POST | admin | Plans one install, upgrade, removal or revert of the provider set and tries it in an installer child; the request waits for a catalog read and the trial, each bounded at 120 s, so a proxy in front must allow up to four minutes; a client that stops waiting ends the trial, since the server aborts the request's signal when its client disconnects (measured on the standalone server, Next.js 16.5.1 on Node.js 24), and a running trial is answered 409 `trial-cancelled` and not stored, while a trial that had already ended has stored its plan, which expires unapplied; a trial that left no report is answered 502 `trial-no-report` with `installerOutput`, the installer's last 20 stderr lines with server paths named and a URL's user and password redacted; an installer whose admission module is gone is answered 500 `installer-incomplete` before any child runs, as is the catalog; a package Studio ships is removed only from a set that holds it, with `removal` null since its engines stay, and is otherwise answered 409 `bundled`; the report states such a package of the set with the outcome `bundled` and `bundledVersion`. |
| `/api/admin/providers/plans/[id]/apply` | POST | admin | Applies a plan as the next provider set version. |
| `/api/admin/providers/packages/[name]` | DELETE | admin | Applies a removal plan, `?plan=<id>`, of one provider package. |
| `/api/admin/providers/rollout` | GET | admin | The desired provider set version, each replica's report with its failed install, if any, and the set's history; `unreadableVersions` are the numbers of the versions that cannot be read. |
| `/api/admin/seed-sources` | GET | admin | The operator's seed sources and what each loaded ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md)). |
| `/api/admin/settings` | GET, POST | admin | Every setting of the server: its value, or only that it is set, and where it comes from; saves the ones the page edits ([Saving settings](#saving-settings)). |
| `/api/admin/settings/copy` | POST | admin | Copies settings from the environment of the server into its store ([Copying settings from the environment](#copying-settings-from-the-environment)). |
| `/api/admin/settings/model-test` | POST | admin | Asks the AI model once whether the agent can work with it, also with values that are not saved ([Testing the AI model](#testing-the-ai-model)). |
| `/api/admin/settings/revert` | GET, POST | admin | What going back to an earlier version of the stored settings changes, and going back ([Going back to an earlier version](#going-back-to-an-earlier-version)). |
| `/api/admin/storage-owners` | GET, POST | admin | Lists the storage rows an earlier release filed under an OIDC user's claims and who offered for them; approves, rejects or deletes them ([STORAGE.md](STORAGE.md#rows-filed-under-an-earlier-key)). |
| `/api/engines` | GET | session | The engine catalog the browser reads: every engine the server serves, with its declared data, and by name each one that is on the server and not in use. |
| `/api/connections/managed` | GET | session | The connections the operator seeded that this user may use. |
| `/api/connections/policy` | GET | session | What the server allows this user to do with connections, with `ownConnections`, as above ([Naming a connection](#naming-a-connection)). |
| `/api/connections/import` | POST | session | Reads connections from an imported file's text. |
| `/api/connections/paste` | POST | session | Reads one connection from a pasted connection string. |
| `/api/db/test-connection` | POST | session | Opens a connection once and reports whether it works. |
| `/api/db/connection-containers` | POST | session | Opens a typed connection once and answers the names its container field can take. |
| `/api/db/health` | GET, POST | GET public, POST session | GET is liveness; POST checks one connection's database. |
| `/api/db/provider-meta` | POST | session | A connection's engine facts, without opening it. |
| `/api/db/query` | POST | session | Runs a statement in the editor's session and answers one page of rows. |
| `/api/db/schema-migration` | POST | session | Applies a migration Schema Diff wrote, or with `mode: "dry-run"` runs it in one transaction and rolls it back, after a confirmation it always asks for, which says in `strategy` how the migration runs, and answers what became of each statement; 409 for a dry run of a migration that cannot run in one transaction, 409 while the connection has an open transaction (`TRANSACTION_OPEN`) or another migration runs on it (`TRANSACTION_CALL_RUNNING`); a 4xx without `outcome` sent nothing, and any other failure on a resolved connection states in `outcome` whether something can have been sent. |
| `/api/db/multi-query` | POST | session | Runs a script statement by statement ([What a script answers](#what-a-script-answers)). |
| `/api/db/transaction` | POST | session | Begins a transaction, runs a statement or a script in it, commits or rolls it back ([What a script answers](#what-a-script-answers)). |
| `/api/db/cancel` | POST | session | Cancels a running query by its id. |
| `/api/db/disconnect` | POST | session | Closes the caller's sessions of a connection. |
| `/api/db/statement/analyze` | POST | session | Reads a statement's text: its parts and whether it writes, for the confirmation. |
| `/api/db/sql-writing` | POST | session | SQL the server writes with an engine package's own functions: an export's SQL, a migration, an inline edit. |
| `/api/db/profile` | POST | session | Profiles a table's columns. |
| `/api/db/monitoring` | POST | session | The monitoring panels of a connection; admin only under governance. |
| `/api/db/pool-stats` | POST | session | The connection pool's statistics. |
| `/api/db/maintenance` | POST | admin | Runs a maintenance operation the engine offers. |
| `/api/db/maintenance/preview` | POST | admin | Shows what a maintenance operation would run. |
| `/api/db/keys/scan` | POST | session | One page of a resumable walk of an engine's key space. |
| `/api/db/objects/containers` | POST | session | The containers under a parent, or the top level. |
| `/api/db/objects/counts` | POST | session | Per-kind object counts of one container, for the tree's badges. |
| `/api/db/objects/list` | POST | session | The objects of one kind in one container, names only. |
| `/api/db/objects/describe` | POST | session | One object's columns, indexes and foreign keys. |
| `/api/db/objects/search` | POST | session | Searches object names across containers. |
| `/api/db/objects/inventory` | POST | session | The bulk inventory the agent, the diagram and the schema diff read. |
| `/api/db/objects/source` | POST | session | One object's definition text. |
| `/api/db/objects/content` | POST | session | What one object's stored bytes are, or the object as a file, whose size is in `X-LibreDB-Object-Size`: a client that received fewer bytes has no whole file. While the stored download limit is not known, both answers are 503 `SETTINGS_UNKNOWN`. |
| `/api/db/objects/upload` | POST | session | Puts a file under an object's name, whole or in parts, after a look at what it would replace: `action` is `look`, `whole`, `begin`, `part`, `finish` or `abort`. A write answers what it stored, `changed`, nothing stored, or `unconfirmed`, it may be stored; after any answer that is not Studio's it may be stored too, so look before you send it again. While the stored upload limit is not known, every action but `abort` answers 503 `SETTINGS_UNKNOWN`. |
| `/api/db/objects/request` | POST | session | The request text an engine's dialect writes for an object or a row action. |
| `/api/db/objects/edit-plan` | POST | session | Builds a sealed plan for an edited definition. |
| `/api/db/objects/edit-apply` | POST | session | Applies a sealed plan exactly as previewed. |
| `/api/ai/explain` | POST | session | Explains a query plan with the configured model. |
| `/api/ai/describe-schema` | POST | session | Writes documentation for a schema or a table with the configured model. |
| `/api/ai/query-safety` | POST | session | Asks the configured model whether a statement is risky. |
| `/api/agent/config` | GET | session | Whether this server runs agents. |
| `/api/agent/window` | GET | session | How many tokens the configured model is served with, who said so, and under 32,768 how to raise it (`fix`). |
| `/api/agent/containers` | POST | session | The schemas, databases or keyspaces a question can be limited to, as the agent's own user is listed them: `{ "connectionId", "catalog"?, "parents"? }`, `catalog` as for a run. Without `parents` it answers the top level and, where the engine has two, what lies below the one the session is in; with 1 to 20 `parents`, each a path, what lies directly below each. Answers `{ "listings": [{ "parent": [], "containers": [{ "path": ["erp"], "isDefault": true }] }] }`: `isDefault` marks where the session is, a parent that is not listed holds nothing, one that could not be listed has a `failure` in the place of `containers`, and one answer names at most 10,000, with the number of the others of a list in `notNamed`. A top level that cannot be listed fails the request. |
| `/api/agent/containers/counts` | POST | session | How many tables, views and other relations each of 1 to 10 `containers` holds, beside `connectionId` and `catalog`: `{ "counts": [{ "container": ["erp"], "kinds": [{ "label": "Table", "labelPlural": "Tables", "count": 120, "held": 0 }] }] }`. `atLeast` marks a count that stopped early, a kind without `count` could not be counted, `held` is always 0 here, and a container that could not be counted has a `failure` in the place of `kinds`. |
| `/api/agent/conversations` | GET | session | Lists the session's conversations, newest first, one that is being answered included, each with its `state`: `working`, `answered`, `not-answered`, `failed` or `stopped`, and with its `catalog` where its connection reaches a whole server, absent for what an earlier Studio recorded. `connectionId`, with `catalog` on such a connection, lists only the conversations about that database, and `others=true` beside them only those about every other one; `catalog` or `others` without `connectionId`, an empty value and another value of `others` are a 400. Pages by `limit` and `cursor` within what was asked for, as the list of runs does. |
| `/api/agent/conversations/[conversationId]` | GET | session | One conversation with its turns: each question, its `permission` (null for a run an earlier Studio opened), its `attachments`, its state, what the run recorded, the `notes` on its work and the answer's text. `earlierShortened` is how many earlier questions the model did not get in full, and is absent where it got all of them, where the run has not ended and where it recorded nothing. A schema capture is sent as the stream sends it. Another person's conversation answers the 404 of one that does not exist. The end of a run that failed because of the model's server holds `modelError`, for an administrator only: [what the model's server said](#what-the-models-server-said). |
| `/api/agent/runs` | GET, POST | session | Lists the session's finished runs, each with its `catalog` where its connection reaches a whole server, absent for what an earlier Studio recorded; opens a run. A run is opened with a `permission`: `read-data`, `suggest-only` or `server-activity`; a body without one is a 400. `conversationId` asks a further question of a conversation: 409 with `workingRunId` while one is being answered, and the 404 of a conversation that does not exist for another person's. `attachments` is a list of at most four: text of an editor tab, an error, a table or the statement of a result ([what goes with a question](./AGENT.md#what-a-person-attaches-to-a-question)); one that is too long is a 400 that says the number. `columnValues` is `{ "except": ["column name"] }`, only with `read-data`: it lets the schema show the values of columns that hold few, where the connection allows it, but not those of the named columns, compared in any letter case ([what the model sees of a schema](./AGENT.md#what-the-model-sees-of-a-schema)). It takes at most 500 names of 1 to 128 characters; anything else is a 400, and without it no values are read. `containers` limits the question to schemas or databases ([a question about chosen schemas](./AGENT.md#a-question-about-chosen-schemas)): a list of 1 to 100 paths, such as `[["erp"], ["ods"]]`, or `[["Sales", "dbo"]]` where the engine has two levels, each name at most 1,000 characters. It is a 400 with `server-activity`, for an empty name, for a path deeper than the engine's levels, on an engine without such a level or whose requests Studio cannot read for names, and for a name the agent's user is not listed, there with `refused: "containers-not-listed"`; where that list cannot be read, `read-data` is refused with the failure and `suggest-only` is asked as it was sent. The 202 answer and the run repeat `containers` as they were taken, without repeats and without one that lies in another chosen one. |
| `/api/agent/runs/[runId]` | GET, PATCH, DELETE | session | One run's state; pauses or resumes it; asks it to stop, which also aborts the model call where this process drives the run. A resume is 409 with `workingRunId` while another question of the conversation is being answered, and 409 without it where a later question continued the conversation. GET sends a schema capture as the stream does. An administrator also gets [what the model's server said](#what-the-models-server-said). |
| `/api/agent/runs/[runId]/stream` | GET | session | The run's timeline as newline-delimited JSON, until it ends, and between its lines the text of the answer while it is written: `{"kind":"answer-text","turn":4,"text":"..."}`, and `{"kind":"answer-text-end","turn":4,"final":false}` when that turn was not the answer. The notes on the work come there too, each with its time in `atMs`: `schema-looked-up`, `text-before-call` and `request-shortened`. Every request starts from the beginning. A schema capture is sent with an empty `objects` list and the number of its objects, `objectCount`. An administrator also gets [what the model's server said](#what-the-models-server-said). |
| `/api/agent/runs/[runId]/artifacts/[correlationId]` | GET | session | The rows of one result the run stored, for up to one hour after the run ends. |
| `/api/agent/runs/[runId]/results/[resultId]/read` | POST | session | Runs the statement behind one result of a run again, read-only and as the signed-in person, and answers its rows. Never a statement from the request. A 409, and a 400 of the database, names its `reason`; a 404 and a 403 carry only their sentence, except the 404 [while the agent is off](#while-the-agent-is-off). |
| `/api/mcp` | GET, POST, DELETE | MCP token | The MCP server, for a user's own MCP client. |
| `/api/mcp/token` | GET, POST | session | Whether MCP is ready for this user; mints a token. |
| `/api/storage/config` | GET | public | Which storage mode the server runs ([STORAGE.md](STORAGE.md)). |
| `/api/storage` | GET | session | All of the user's stored collections. |
| `/api/storage/[collection]` | PUT | session | Replaces one stored collection. For `connections`, 422 `CONNECTIONS_PARTLY_STORED` means that the list is stored without the connections `refused` names, each with its `id`, `reason`, `message` and `stored`, whether an earlier version of it is kept; do not send it again unchanged. |
| `/api/storage/owner` | GET | session | Whether the user's earlier rows wait for an administrator ([STORAGE.md](STORAGE.md#rows-filed-under-an-earlier-key)). |

## What a script answers

`/api/db/multi-query`, and `/api/db/transaction` with a text of more than one statement, run the statements in order and stop at the first one that fails.
`statements` holds each statement that ran, with its first rows: as many as `options.limit` asks for, 500 where the request states none.
The last statement is read as `/api/db/query` reads one, so its bound can be written into its text.
Every statement before it is sent as it was written and runs to its end, however few of its rows the answer holds.
`rowCount` is then the statement's own count, and `pagination.wasLimited` says that it has more rows than the answer.
Where an engine runs a script in batches, a batch counts as one statement: it answers the first result among its statements, and `rowCount` counts that result's rows.
The last statement that succeeded is also the script's result: its `rows`, `fields`, `rowCount` and `pagination` stand beside `statements`.
The rows of all statements together take at most 32 MiB.
Where a later statement needs that room, the earliest ones keep their `rowCount` and answer no `rows`, with a warning that says so.
The same happens to a statement while a later one runs, where the server needs the memory for the rows of another answer.
`pagination.hasMore` is always false: a script has no next page, because reading one would run every statement again.

## A migration whose transaction ended early

`/api/db/schema-migration` runs a migration in one transaction where the engine can.
When a statement succeeds and that transaction is already over, before Studio has sent COMMIT, the server may have committed it or rolled it back, and Studio does not know which.
The answer then has the `status` `interrupted`, and its `message` names that statement.
The statements that ran are in `unconfirmedStatements`, never in `appliedStatements`, also when the last statement was the one.
The statements after it are not sent and are in `notExecutedStatements`.
`rollback` is `{"attempted":false,"outcome":"unknown"}` and `schemaRefreshRecommended` is true: the refreshed schema shows whether the migration was applied.
The outcome event in the audit log is a failure with the reason `schema_migration_outcome_unknown`.

## Answers sent in pieces

`/api/db/query`, `/api/db/multi-query`, `/api/db/transaction` and `/api/db/objects/inventory` send their answers piece by piece, each piece once the client took the one before it.
The status is sent before the first piece, so a connection that breaks after it leaves a 200 whose body is not whole JSON: only a body that parses is an answer.
Studio gives up an answer of which its client takes next to nothing for a minute, and that client finds the connection broken when it reads on.

## While a setting of the model or the agent is not known

When Studio does not know the value of a stored `LLM_*` setting, it asks no model server.
The three `/api/ai` routes and every `/api/agent` route except `/api/agent/config` and the stop of a run (`DELETE /api/agent/runs/[runId]`) then answer 503 `LLM_CONFIG`, and `error` is a sentence that names the reason.
The agent routes give this answer to every signed-in person before they look anything up, so it does not say whether a run or a conversation exists.
While the stored value of `LIBREDB_AGENT_ENABLED` is not known, the agent routes answer the same, and the `/api/ai` routes go on.
`/api/agent/config` answers 200 with the reason `SETTINGS_UNKNOWN`, and an administrator also gets the sentence.

## While the agent is off

While the agent is switched off, held off or without a model, every `/api/agent` route except `/api/agent/config` answers 404 to every signed-in person, and `code` tells it from a run or a conversation that does not exist, which has none.
`AGENT_OFF` says that the agent is switched off or held off on this server, and `LLM_UNCONFIGURED` that no model is set up.
`DELETE /api/agent/runs/[runId]` still stops a run, unless a mode of the server holds the agent off ([AGENT.md](AGENT.md#turning-it-on)).

## What the model's server said

When a run fails because the model's server refused, broke or could not be reached, its last event, `run-finished`, holds `modelError`: `{"status":401,"code":"invalid_api_key","message":"..."}`.
`status` and `code` are there only when the server stated them, and `message` is cut at 512 characters and says so.
A message that holds the model's key, a user name, a password or the query of `LLM_API_URL` or a credential of the connection is replaced whole, and a word that shows a part of a key is written `***`.
A `code` that holds or shows any of these is left out.
A message that repeats 24 or more characters in a row of what the request held (the question, an attachment, a query or a result) is replaced whole too, and its status and code stay.
The headers are never recorded.
A connection that failed may name the server's address.

Only an administrator's session is sent the field, and only for a run of its own, because no other session can read one.
For anyone else the answer has no `modelError` and does not say that one was recorded.

The three `/api/ai/` routes answer `LLM_STREAM` with the server's words, and the log holds the same text.
The same rule holds there for the model's key and for the user name, the password and the query of `LLM_API_URL`, and the HTTP status, where it is known, stands before the sentence that replaces a text.
It also holds for the 422 of `POST /api/agent/runs`, which quotes why the server refused the check before a run.
An answer or a log line shows that address without its user name, password, query and fragment, so a text that only quotes the address keeps its other words.
Where the path of the address holds 8 or more characters in a row of the key, only its scheme, host and port are shown.

The key is found as it is, percent-encoded, in Base64 at the end of the encoded value, and with JSON escapes.
A word shows a part of a key when it has three or more stars or bullets in a row, dots beside the start or the end of the configured key, or 8 or more characters in a row of that key.
Not found are, among others, a key in upper case or in hex, a key split by blanks into pieces of fewer than 8 characters, one masked with other characters that leaves fewer than 8 in a row, and a value of the query that the server names without the rest of the query.
When the server fails after the answer began, the answer ends there without an error text, and only the log says why.

## Choosing the engines

`GET /api/admin/engines` answers everything Admin, Engines shows; the types are in [`src/lib/provider-install/engines-answer-types.ts`](../src/lib/provider-install/engines-answer-types.ts).
`access` says whether a choice can be saved and otherwise why not, `running` what this process decided its engines by at the start, `newest` the number of the newest version of the provider set, and `saved` its author and time where it holds a choice.
`rows` has an entry for each package, with its engines and whether each is in use.
`connections` names each stored connection by `owner`, `id`, `name` and `engine` and by nothing else, the connections of the operator apart, and the owners and sources that could not be read.
`copies` are the running copies of Studio seen in the last ten minutes, and `history` the newest versions.

`POST /api/admin/engines` saves one choice as a new version and answers as GET does.
Its body is one of three, and no other member is accepted:

```json
{ "from": 4, "inUse": ["@libredb/provider-postgres", "@libredb/provider-sqlite"] }
```

```json
{ "from": 4, "add": "@libredb/provider-kafka" }
```

```json
{ "from": 4, "restore": 2 }
```

- `from` is the `newest` the change was made on, 0 for a store without a version.
- `inUse` lists the packages to have in use; every other package on the server goes out of use.
- `add` is one package to have in use beside those of the newest version, which keeps every other entry as it is.
  It is refused where the newest version holds no choice, since every engine is in use then.
- `restore` is the version to go back to, 0 for every engine.

The choice applies to each copy of Studio when it restarts ([PROVIDER_HOST.md](PROVIDER_HOST.md#choosing-the-engines)).

A refusal carries `error` and `reason`, and nothing was saved unless its sentence says otherwise:

| Status | `reason` | When | More |
|---|---|---|---|
| 400, 413 | `invalid-body` | The body is not one of the three, or is over 128 KiB | |
| 400 | `choice-unknown` | A name of `inUse` is neither on this server nor in the newest version, or `add` names no package on this server that can be used | |
| 400 | `choice-empty` | No engine that can be used would be in use | |
| 400 | `choice-unchanged` | The newest version is the same, or every engine of the package `add` names is in use | |
| 404 | `choice-version` | There is no such version to go back to | |
| 409 | `choice-read-only` | `LIBREDB_ENABLED_PROVIDERS`, `GOVERNANCE_SOURCE` or browser storage decides, or the version cannot be read | |
| 409 | `choice-moved` | `from` is not the newest version | `newest`, with `version`, `author` and `createdAt` |
| 503 | `engines-store-unavailable` | The store did not answer, or did not confirm the save; with `nothingSaved` nothing was saved | `nothingSaved` |

Each save and each refusal in this table is one `provider_set` audit event with the action `choose`.
It says how many engines come into use and go out of it, and never names a connection.
Its reason on a refusal is `engine_choice_invalid`, `engine_choice_read_only`, `engine_choice_conflict` or `engine_choice_unavailable`.
Both methods answer with `Cache-Control: no-store`.

## Saving settings

`GET /api/admin/settings` answers every setting (`settings`), the record of the stored settings (`record`), why nothing can be saved here (`readOnly`, or null), what to know about the store (`warnings`), the newest 20 versions (`history`), whether the AI model, the agent and MCP work and otherwise why not (`states`), and whether this session signed in within the last 10 minutes (`signedInRecently`).
A line of `history` says when and by whom a version was saved, what for and which names it changed, and never a value; a version that is not as Studio signed it, or that a newer Studio saved, has only its number and its `state`.
The types are in [`src/lib/settings/answer.ts`](../src/lib/settings/answer.ts), and a row with a `control` can be saved.
`needsRecentSignIn` of a row says whether a change of it needs a sign-in from the last 10 minutes.
While the store does not answer, GET still answers 200, with the values read last or `record.state` `unread`, and `history` is null.
`history` is also null where the list does not agree with the newest version after three reads.

`POST /api/admin/settings` saves all of its body or nothing, and answers as GET does:

```json
{ "baseVersion": 7, "set": { "OBJECT_UPLOAD_MAX_BYTES": "1048576" }, "unset": ["OBJECT_DOWNLOAD_MAX_BYTES"] }
```

- `baseVersion` is the `record.version` the change was made on, 0 for a store without one.
- `set` maps names to texts, without the space around them, and `unset` lists the stored values to remove; both are optional.
  Together they name at most as many settings as have a `control`.
- `keyFor` says whom a key in `set` is for, such as `{ "provider": "openai", "address": "https://proxy.example.com/v1" }`: the provider and the address that hold with the change in it.
  `address` is `""` where none is set, so that the provider's own applies, and null where the row of `LLM_API_URL` does not show the address.
  A change with `LLM_API_KEY` in `set` needs it, also with `startOver`, and any other change is refused with it.
- `startOver: true` decides about a record that is not in force (`record.state` `refused`): `set` is then the complete new record, and an empty one discards every value.
  A stored key stays only where this Studio held it before and it was typed for the provider and the address of that record; `LLM_API_KEY` in `unset` removes it.

Of a value that is stored behind variables of the environment, `stored.usedOnce` on its row says what has to be so before it is used, such as `LLM_API_KEY and LLM_PROVIDER are gone from the environment`; it is null where none keeps the value out of force.

A key is taken and never answered: its row says only whether one is set and whether the stored one is in force.
It is stored for the provider and the address it is saved with.
Where those are not the ones in `keyFor`, nothing is saved: a restart with another environment can change them and leaves `baseVersion` as it is.
Another spelling of the same address is the same.
Over a stored provider this version does not know, a key needs `LLM_PROVIDER` in the same `set`.
A save that changes either of them without a new key removes the stored one, and so does starting over with others; another spelling of the same address changes nothing.
A model that still lacks a part, such as its key, is saved, and `states.ai` says what is missing.
So is a context window smaller than the agent starts with, and `states.agent` says so.
While the agent's switch is off, the `sentence` of `states.agent` is null, also where a model is missing or the run ledger cannot be written; where something holds the agent off whatever its switch says, the sentence names that.
MCP turned on without an address or a label is saved too, and `states.mcp` says what is missing; its `sentence` is null also while MCP is off by its switch alone.

Every MCP token is bound to `LIBREDB_MCP_URL` and `LIBREDB_MCP_TOKEN_LABEL`, so a change of either ends the tokens made before.
A save that changes the address in force and names no label replaces the stored label with a new one, such as `studio-2026-12-24-k7qf`, and so does the first address that comes into force beside a stored label.
A label in `set` is stored as it was typed, and typing one that was used before accepts the unexpired tokens of its time again.
Starting over keeps a label only where it is the one this Studio holds, the refused record shows the same one and the address in force stays, and replaces any other; a record of a newer Studio shows none.
A replaced label is part of the version, the audit event and the answer like any changed setting, and where no label is stored none is added.
While a variable holds the label, Studio cannot replace it ([MCP.md](MCP.md#getting-a-token)).
The address in force is that of the server that carries out the change: where the servers of one store have different variables, type a new label to end the tokens.

A save answers for the texts it changes: what is wrong with a variable, or was wrong before, stays on its row and holds nothing up.
A stored text is answered as a save would store it, and as null where a save would refuse it.
One that is stored in another spelling is not in force until it is saved as it is answered.

A saved value is in force at once on the replica that saved it, and [STORAGE.md](STORAGE.md#the-settings-tables) says when the others follow.
A save that changes nothing writes no version and no audit event.

A refusal carries `error` and `reason`, and nothing was saved unless its sentence says otherwise:

| Status | `reason` | When | More |
|---|---|---|---|
| 400 | `settings-invalid` | The body, a name or a value cannot be used | `problems`, a sentence for each name |
| 413 | `settings-invalid` | The body is over 256 KiB | |
| 403 | `settings-sign-in-again` | `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_API_URL`, `LIBREDB_MCP_URL` or `LIBREDB_MCP_TOKEN_LABEL` in `set` or `unset`, or `startOver`, without a sign-in from the last 10 minutes; an identity provider's access token never counts as one | |
| 409 | `settings-governance`, `settings-local-storage`, `settings-switched-off` | This server stores no settings | |
| 409 | `settings-locked` | A new value for a setting that a variable of the environment holds, `LLM_API_KEY` for the provider and the address too, `DB_HTTP_BLOCK_PRIVATE_HOSTS` for the address of the model, and what holds the agent or MCP off (`GOVERNANCE_SOURCE`, `KUBERNETES_ACCESS_REVIEW` or `NEXT_PUBLIC_AUTH_PROVIDER`) for its switch, and what holds the agent off for `LIBREDB_AI_ON_USER_CONNECTIONS` too; removing the stored one is allowed | `names` |
| 409 | `settings-conflict` | The store is at another version, `startOver` over a record that is in force, or a key in `set` that would go to another provider or address than `keyFor` names | `version` |
| 409 | `settings-record-refused` | The record is not in force and the save did not start over, or no version can follow the newest row | |
| 503 | `settings-store-unavailable` | The store did not answer, or did not confirm the save; with `version`, that version is saved and not read back yet, and with `nothingSaved` nothing was saved | `version`, `nothingSaved` |

Each save and each refusal in this table is one `settings` audit event, also as a line on stdout.
Its action is `save`, `start-over` or `discard`, its target `version <n>`, or `version unknown` for a body that cannot be read.
Its `settings` names the settings and never a value; names Studio does not know are only counted.
Its reason on a refusal is `settings_invalid`, `settings_sign_in_again`, `settings_unavailable`, `settings_locked`, `settings_conflict` or `settings_record_refused`.
Both methods answer with `Cache-Control: no-store`.

### Copying settings from the environment

`POST /api/admin/settings/copy` stores what the variables of the named settings hold, all of them or nothing, and answers as `GET /api/admin/settings` does:

```json
{ "baseVersion": 7, "names": ["LLM_API_KEY", "OBJECT_UPLOAD_MAX_BYTES"] }
```

A variable wins over a stored value, so nothing changes on a server that has these variables; a server beside it on the same store without them uses the copied values at once.
Once the variables are deleted from the environment and Studio is restarted, the copied values are used.
Each row of the answer has a `copy`, null where the variable is not set, the page does not edit the setting, or the stored record is not in force or not read:

- `stored` says whether the store holds nothing (`none`), something else (`other`) or already what a copy would leave there (`same`).
- `problem` says why the setting cannot be copied.
  A value that would mean something else once it is stored has one, such as a model's name with a space before it, and is never changed instead.
  Of a switch, `on` and `1` are stored as `true`, `off` and `0` as `false`, and another spelling has a problem.
  A value the page does not show has one too, because it may hold a password or a key; its variable goes on working.
- `removable` says that the variable can go from the server that answered: once every variable marked so is deleted there, everything in force on it stays as it is.

The token label and the address of MCP are stored as Studio reads them, and a copied label stays as it is, so the MCP tokens work on over the copy and once the variables are gone.

`LLM_API_KEY` takes `LLM_PROVIDER` and `LLM_API_URL` with it: those in the environment are copied too, and a stored one that is not in the environment is removed, because the key in the environment is used without it.
While `LLM_API_KEY` is in the environment and not copied, neither of the two is `removable`: without its variable the key would go to the default provider.
Delete `LLM_API_KEY` first or together with `LLM_PROVIDER` and `LLM_API_URL`: while it is there, these two count only from the environment.
With `DB_HTTP_BLOCK_PRIVATE_HOSTS` on, the address stays in the environment, and so does a provider that needs one and has none there.

The refusals are those of a save without `settings-locked`, and the audit event has the action `copy`.
`settings-invalid` also answers for a name whose variable is not set, and `settings-sign-in-again` for the key, the provider and the address of the model, and for the address and the token label of MCP.
Nothing is copied while the stored record is not in force.

### Going back to an earlier version

`GET /api/admin/settings/revert?version=5` answers what going back to version 5 would change, and changes nothing:

- `changes` compares each value this Studio holds (`now`) with that of the version (`after`), and where it holds none after a start on a record that is not in force, the value that record shows.
  Null stands for the default, `shown: false` for a value that is not shown, and `lockedBy` for the variable that keeps it out of force.
  A stored secret other than the model's key that would be deleted is listed too, with `shown: false`.
  `renewed: true` stands only on `LIBREDB_MCP_TOKEN_LABEL` and says that the write makes a new label; `after` is null there, because no text is known yet.
  With `lockedBy` beside it the label in force does not change, and the tokens of the address the version has work on.
  `nowKnown` is false where Studio holds no values and cannot read the stored ones.
- `key` says what becomes of the saved key of the AI model: `none`, `stays` or `removed`.
- `mcpLabel` says what becomes of the MCP token label: `none` when none is left, `same` when the version has the one stored now, `kept` when it has another one and the one stored now stays, and `new` when Studio makes one.
  `changes` has no line for a label that is `same` or `kept`.
- `problems` holds a sentence for each value that cannot be used, and `needsRecentSignIn` says whether going back needs a sign-in from the last 10 minutes.

`POST /api/admin/settings/revert` writes the values of version 5 as version 8 and answers as `GET /api/admin/settings` does:

```json
{ "baseVersion": 7, "version": 5, "at": "2026-12-24T11:02:41.518Z", "key": "stays", "mcpLabel": "kept" }
```

`baseVersion` is the `base` of the preview, and `at`, `key` and `mcpLabel` are what it said.
Where the version, or what becomes of the key or the label, is another one by then, nothing is saved and the answer is 409 `settings-conflict`, so what was approved is what happens.

The new version has exactly the values of the older one, those behind a variable and those of names Studio does not know included, each as a save would store it, except for the MCP token label.
Where the version has a label, the one this Studio holds stays, whatever the version's is, so the tokens of now work on.
A new one is made where the address in force changes, where this Studio holds no label, and where a record that is not in force shows another one or none.
A version without a label removes it.
So no token of an earlier time is accepted again, unless a variable holds the label, or held the address in force while the stored one changed behind it ([Saving settings](#saving-settings)).
A version names its key and does not hold it, so the key that is stored now stays only for the provider and the address it was typed for, and one that was removed does not come back.
All of the version is taken or nothing: a value that cannot be used refuses it, unless the record in force has the same text.
Going back is also a way out of a record that is not in force.
It then deletes what the new version does not name, as starting over does.
A Studio that started on the refused record holds no key to compare with, so the stored one stays only where it is the one the version was saved with, and where the provider and the address after going back are those it was typed for.

Both methods refuse as a save does, with these differences:

- A `version` that is no whole number from 1 to 2147483647 is 400 `settings-invalid`.
- A version the store does not hold, that is not as Studio signed it, or that a newer Studio saved is 409 `settings-record-refused`.
- 403 `settings-sign-in-again` is for a version with another provider or address of the model, or another address of MCP, or with a token label of MCP where none is stored now or the other way round, or with a value of a name Studio does not know that differs, for a key that would be removed, and for a record that is not in force; only `POST` answers it.
- No variable refuses it, so there is no `settings-locked`.

Each `POST` that changes something or is refused is one `settings` audit event with the action `revert`; its `details` names the version gone back to.

## Testing the AI model

`POST /api/admin/settings/model-test` asks the model one fixed question that offers one tool, with no question of a user, schema or row in it, and saves nothing:

```json
{ "baseVersion": 7, "set": { "LLM_MODEL": "gpt-4o" }, "unset": ["LLM_CONTEXT_WINDOW"] }
```

`set`, `unset` and `keyFor` are those of a save, for the settings of the AI model alone, and the test runs with what a save of them would give.
With neither, or with both empty, it tests what is in force, also on a server that stores no settings.
`baseVersion` is the `record.version` of the answer the test was made on, which is 0 on a server that stores no settings, and a test of what is in force names it too.
Where this Studio is at another version, also once it has read the store again, nothing is tested.
A key in the body goes only to the provider and the address in `keyFor`: where the settings with the change name others, nothing is tested.
A key in the environment and a saved key never go to a provider or an address from the body: the first locks both, and the second is sent only to the place it was typed for.
A key in the body is used for this test and kept nowhere.

The answer is 200 with a `result`, a `sentence` that says what to do, and the HTTP `status` the model's server refused with, where it stated one.
Nothing else the server sent is answered, logged or audited, except that Studio's log names the scheme, host and port a redirect leads to.

| `result` | What was found |
|---|---|
| `ready` | The model called the tool, in an answer sent piece by piece |
| `no-tools` | The model answered without calling the tool; the agent asks it for each step as text |
| `unsuitable` | The answer was not sent piece by piece, or the call of the tool had values that do not fit |
| `request-refused` | The server refused the request (400 or 422), which some servers also do for a wrong key or model |
| `key-refused` | The server refused the key, or asks for one that is not set |
| `redirected` | The server sent Studio on to another scheme, host or port, which does not get the key, and that one refused the request (401 or 403) or gave no model's answer; Studio's log names the address |
| `not-found` | The server answered 404: it does not know the address or the model |
| `rate-limited` | The server answered 429 |
| `timeout` | No answer within the time of one model call (`AGENT_MODEL_TURN_TIMEOUT_MS`) |
| `configuration` | The settings cannot be used, and nothing was sent |
| `unreachable` | Any other error of the server, no usable answer, or one longer than 1 MiB |

A refusal is one of [Saving settings](#saving-settings) with the same status and `reason`, and nothing was sent.
`settings-conflict` over another version is checked before the names and the values, the one over `keyFor` after them, and `settings-invalid` also answers a setting of another part of Studio.
The test ends when the caller ends its request.

Each test and each refusal is one `settings` audit event with the action `model-test`.
Its target is `version <n>`, or `environment` on a server that stores no settings, its `settings` names the settings of the body and is absent for a test of what is in force, and its `details` is the result, `cancelled` for a test the caller ended and `failed` for one that Studio itself could not finish.
Every answer carries `Cache-Control: no-store`.
