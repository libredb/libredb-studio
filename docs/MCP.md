# MCP server

Studio serves the Model Context Protocol at `/api/mcp`, so an AI client of your own reads schemas and runs bounded, read-only statements, each in its engine's own language, on the connections an operator opts in, and, where the operator allows it, on the connections a user ticks for their own tokens.
The database credentials stay on the server, and no answer carries them.
Studio runs no model for MCP: the model runs in your client, so MCP needs no LLM provider.
MCP is separate from Studio's in-app agent ([AGENT.md](./AGENT.md)); the two share the read-only execution path.

## Enabling it

MCP is off by default and has four settings, read on every request:

| Variable | What it sets |
| --- | --- |
| `LIBREDB_MCP_ENABLED` | `true`, `on` or `1` serves `/api/mcp`; unset, empty, `false`, `off` or `0` leaves it off; any other value answers every authenticated request with HTTP 500 naming the variable. |
| `LIBREDB_MCP_URL` | The address clients use: an absolute http or https URL ending in `/api/mcp`, with `BASE_PATH` when one is set, and no user name, password, query or fragment. Every token is bound to it. |
| `LIBREDB_MCP_TOKEN_LABEL` | Any non-empty value; the token signing key is derived from `JWT_SECRET` under it. |
| `LIBREDB_MCP_TOKEN_TTL_DAYS` | How many days a token is valid, 1 to 365, 30 by default. |

Each is a variable of the environment, or a value an administrator saves on Admin, Settings, which needs server storage ([STORAGE.md](STORAGE.md)); a variable wins over a saved value and locks its field.
On that page **Turn on** needs nothing else: with the switch it saves the address in your browser and a new label, unless you type others or they are set already.
Where it saves either of them it needs a sign-in from the last ten minutes; **Turn off** never does.
A program saves the same with `POST /api/admin/settings` ([API_DOCS.md](API_DOCS.md#saving-settings)).
While `LIBREDB_MCP_URL` is neither set nor saved, a Studio started with `npx` uses the launcher's own address, made from `--host` and `--port`.
While the settings store has not answered since the start, or the record found at the start is refused, Studio does not use that address: every token gets HTTP 401 and minting one answers 409.
The Helm chart writes all four from `mcp.enabled`, `mcp.url`, `mcp.tokenLabel` and `mcp.tokenTtlDays`, and refuses to render with `mcp.enabled=true` and no URL or label.
The desktop app listens on another port after every start, so an address saved there is wrong after the next start: save the new one, and every token made before stops working.
Governance mode, the Kubernetes access review and a sign-in mode other than `local` or `oidc` in `NEXT_PUBLIC_AUTH_PROVIDER` each hold MCP off, whatever the settings say.

## Opting connections in

MCP reaches seed connections whose entry says `mcp: true` and whose `roles` admit the role of the caller's token, and a user's own connections ticked for MCP ([A user's own connections](#a-users-own-connections)):

```yaml
version: "1"
connections:
  - id: "orders"
    name: "Orders"
    type: postgres
    host: db.internal
    port: 5432
    database: orders
    user: "${ORDERS_USER}"
    password: "${ORDERS_PASSWORD}"
    agentUser: "${ORDERS_READER_USER}"
    agentPassword: "${ORDERS_READER_PASSWORD}"
    roles: ["admin", "user"]
    mcp: true
```

The opt-in is per connection; `defaults.mcp` is refused.
The seed file keeps `mcp: true` as written, also on an engine whose record does not expose it to MCP clients: `list_connections` lists such a connection with `unavailable`, and no MCP tool opens it.
On an engine whose record requires a read credential (`agentUser` and `agentPassword`) or read roots (`agentReadRoots`) the entry does not give, an MCP tool refuses the connection when it opens it.
Where a connection has an agent credential, MCP reads under it.
Which engines are exposed, and which run statements for MCP clients, is in [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md); the seed fields are in [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md).

A connection no MCP read can serve is still listed, with `unavailable` set to a sentence saying what an operator changes.
After the seed file or a ticked connection changes, a client reconnects to read the new tool list.

### A user's own connections

A user who keeps connections in Studio's server storage can expose one to their own MCP tokens.
The server allows it only while all of these hold, and `/settings/mcp` names each one that does not:

- `LIBREDB_AI_ON_USER_CONNECTIONS` is `true`, in the environment or saved on **Admin, Settings**; it is off by default and takes the spellings `ALLOW_CUSTOM_CONNECTIONS` takes.
  It is off too while Studio does not know its stored value, and the screen says that.
- `STORAGE_PROVIDER` is `sqlite`, `libredb` or `postgres`, so the server holds the connection ([STORAGE.md](./STORAGE.md)).
- Custom connections are on (`ALLOW_CUSTOM_CONNECTIONS`, [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#custom-connections)).
- None of the holds in [Enabling it](#enabling-it) applies.

The switch only adds reach: MCP still needs the settings above.
In the standalone app the user ticks Expose to MCP clients in the connection dialog's AI access panel; it is off by default.
Editing a connection loads its own tick, and a save writes what the box shows; where no panel is drawn, as in the published library, an edit saves the tick as it was loaded.
A duplicate starts unticked and keeps the source's agent credential.
An import fills only a new connection; while a connection is being edited it fills nothing.
It keeps the type, the environment, a name already typed, the read-only and object scan choices and the query timeout, clears every other field, the tick and the agent credential included, then fills the entry's fields and its SSL mode, and never sets the tick.
A ticked connection is listed after the seeds, under the id `own:<id>`, to its owner's tokens alone: no other user's token lists or opens it, an admin's included.
Every call reads the owner's stored connections again and checks the ticked ones as the agent does: the agent credential against its engine's form, each secret the server could not open, and the engine's grants.
One that fails a check is still listed, with `unavailable` saying what keeps it from being read.

## Getting a token

A signed-in user mints a token on the MCP settings screen, `/settings/mcp`, which also shows whether MCP is ready and, when it is not, which setting is wrong.
The screen calls `POST /api/mcp/token`, which:

- mints only for a browser session signed in within the last ten minutes, and answers 403 otherwise; changing your own account does not count as a sign-in;
- answers 409 with the configuration's problems while MCP is not ready;
- records the mint in the audit log, then shows the token once.

The screen reads its status from `GET /api/mcp/token`, which reads the seed file and the caller's stored connections on each request.
Its count of the connections a token reaches includes the user's own ticked connections while the server allows them.
When a read fails the count is unknown, and the answer's problems name the read that failed, the seed file or the stored connections; the count sentence on the screen does not say which.

A token carries its owner's role at minting time and is valid at most until it expires or the label or the address changes.
Turning MCP off refuses every token, and turning it on again accepts the same ones.
With OIDC sign-in it also names its owner's subject at the identity provider, and a token without one, such as one 2.3.0 or an earlier release minted, answers 401: mint another.
Nothing about a token is stored, so there is no list of tokens and no per-token revocation.
Changing the label or the address, in the environment or on Admin, Settings, ends every token; the MCP card asks before it saves such a change, and the preview of going back to a version and the panel for stored settings that are not in force say so too.
A label that was used before makes its old, unexpired tokens work again, so choose a new one each time.
Saving another address on the server replaces a saved label with a new one, unless the same save names a label.
So does saving an address while none is in force, also the one from before.
Saving another address or label there needs a sign-in from the last ten minutes.
While a variable holds the label, Studio cannot replace it: an address that was used before accepts the unexpired tokens of its time again.
Change the variable to end them.
Another replica on the same store follows a saved change with the first request more than 5 seconds after its last check, and a token made there in the meantime stops working too.
A replica that cannot reach the store keeps the label it has.
With local sign-in it then answers 503 to every token; with OIDC sign-in it goes on accepting the old tokens until the store answers again.
To end them at once, set the label's variable and restart.
Without server storage, or with OIDC sign-in, a token outlives the person's removal, so to offboard one, stop them signing in, then change the label once ten minutes have passed.
A token of an account in the server store ends sooner, at its next call once the account is deleted, disabled, given another role, has its password reset or has a passkey removed.
A token is a bearer credential: give an https address unless Studio runs on the same computer.

## Tools

`tools/list` holds only the tools the caller's token can use.
Studio serves these tools on every engine:

| Tool | What it does |
| --- | --- |
| `list_connections` | The connections the token's role reaches, paged, with each one's engine, its `read_tool` and, where no read can serve it, `unavailable`. |
| `inspect_schema` | One connection's schemas, tables, columns and, on request, indexes and foreign keys, paged. |

Each statement tool comes from the statement language a provider package declares for its engine, and is listed only while a connection the token reaches is served by it.
A connection's `read_tool` names the statement tool that serves it, or is null where `inspect_schema` is the only read.
Each statement tool's description and input schema state its language, its forms and its bounds.

## Client configuration

The MCP settings screen shows the entry for Claude Code, Codex, Cursor, VS Code, Gemini CLI and OpenCode, filled with this server's address.
Every entry sends the token as `Authorization: Bearer <token>`, read from the `LIBREDB_MCP_TOKEN` environment variable where the client expands one.
Studio serves no OAuth metadata, so a client needs that static header.

## Plugin and skill

This repository is also a Claude Code plugin marketplace.
Its plugin, `plugins/libredb-studio/`, installs a skill that tells the model how to use the tools, and one MCP server entry, `libredb`:

```text
/plugin marketplace add libredb/libredb-studio
/plugin install libredb-studio@libredb
```

Claude Code asks for the MCP address and the token, and keeps the token in its credential store.
Use the plugin or a manual `libredb` entry, not both.
Another host that reads skills takes the directory `plugins/libredb-studio/skills/libredb-studio/`.
The plugin's [README](../plugins/libredb-studio/README.md) is its privacy statement.

## Limits

- One request is one JSON-RPC message: a batch is refused.
- A statement read answers at most `max_rows` rows, 100 by default and 500 at most, and every answer is at most 32 KiB; `truncated` and the answer's `pagination` say how to read on.
- `list_connections` and `inspect_schema` answer one page at a time; when `has_more` is true, pass `next_offset` as `offset`.
- `timeout_ms` bounds a call, at most 30000 ms and at least 500 ms unless a statement tool's schema states a larger least; a timeout ends the wait, not the read, which may still run on the database.
- Every `POST` spends one slot of the per-user database rate limit (`RATE_LIMIT_QUERY_MAX` and `RATE_LIMIT_QUERY_WINDOW_SEC`), shared with the user's own sessions.
- Nothing is written: a write is refused, by the engine's read-only session or by Studio before it is sent.
  A read can still change state an engine keeps, such as a lock or a billed query; the engine's provider document says where.
- A value a provider returns as a typed value, such as a binary or a large number, is answered as plain JSON or as a tagged value in the form `@libredb/provider-sdk/values` writes.
- Every tool call is recorded in the audit log under the token's user: its decision before any provider is reached and its outcome after.

## Troubleshooting

| Status | Meaning |
| --- | --- |
| 200 `-32603` | `tools/list` answered with a JSON-RPC internal error: Studio cannot read its seed file, or the user's stored connections; the server log says why. |
| 307 | A redirect to the sign-in page: the configured address is outside `/api`, so it is not the MCP address. |
| 400 | A malformed request: invalid JSON, a batch, or a missing or invalid MCP protocol header. |
| 401 | The token is missing, expired, revoked or minted for another address, or the address in the client is not exactly the MCP address of the server. |
| 403 | The request's `Origin`, or on a loopback bind its `Host`, is not allowed; a browser-based client needs its origin in `ALLOWED_ORIGINS`. |
| 404 | MCP is off on that server, Studio does not know its stored switch, or the address is not its MCP address. |
| 405 | A `GET` or `DELETE`: only `POST` is served. |
| 413 | The request body is too large. |
| 415 | The request is not JSON. |
| 429 | The per-user rate limit is spent; wait as long as `Retry-After` says. |
| 500 | `LIBREDB_MCP_ENABLED` has an unrecognized value, or the server has no version; the body names which. |
| 503 | The account store cannot be read, so the token's owner cannot be checked. |

A user's own connection that `list_connections` does not show is not ticked, is outside the call's `environment` filter, or the server does not allow user connections, which `/settings/mcp` names by condition.
A token whose caller has no owner key on this server, such as one minted under another sign-in mode or issuer, lists none of the user's own connections.
A ticked record without a text `id`, `type` or `name`, with an empty `id`, or with an `environment` or `database` that is not text, cannot be listed, so it is left out with a warning in the server log; so is a stored element that is not an object.
A ticked id in the `seed:` namespace is an editable seed copy, never a user's connection, and is left out without a warning.
Every other ticked connection that fails a check is listed, with its refusal as `unavailable`.
Any other error of a check, and a store that cannot be read, fails the whole listing, seed connections included: `tools/list` answers the `-32603` above, every tool answers that the connection configuration could not be read, and the server log has a line.

A tool answer that starts with "The database refused or failed the call:" carries the engine's own error.
An answer saying a statement was refused before it was sent means nothing reached the database.
