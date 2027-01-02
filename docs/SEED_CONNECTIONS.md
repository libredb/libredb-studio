# Seed connections

An operator gives users their database connections in a YAML or JSON file, the seed file, and Studio can add the databases a CapRover server or a Kubernetes cluster runs.
Each user sees the connections their roles admit as soon as they sign in, with no setup of their own.
Every variable named here is documented, with an example, in [`.env.example`](../.env.example), except the two build-time `NEXT_PUBLIC_MANAGED_*` constants, which are stated where they apply.

## Quick Start

```yaml
version: "1"

connections:
  - id: "prod-db"
    name: "Production Database"
    type: postgres
    host: "${DB_HOST}"
    port: 5432
    database: "${DB_NAME}"
    user: "${DB_USER}"
    password: "${DB_PASSWORD}"
    roles: ["*"]
```

Mount the file at `/app/config/seed-connections.yaml`, or name its path in `SEED_CONFIG_PATH`, and set the variables it references in Studio's environment.
After sign-in the connection is in the sidebar with a lock icon.
With `seedConnections.enabled: true` the Helm chart renders the file from one source: inline `seedConnections.config`, an existing ConfigMap (`existingConfigMap`), or an existing Secret (`existingSecret`) for a file that holds passwords ([HELM_CHART.md](HELM_CHART.md#8-seed-connections)).
The other ways to run Studio are in [DISTRIBUTION.md](./DISTRIBUTION.md).

## Sources

Studio lists connections in this order: the seed file's, then the databases [CapRover discovery](#platform-discovery-caprover) finds, then those [Kubernetes discovery](#platform-discovery-kubernetes) finds, then the [built-in samples](#built-in-sample-connections).
A discovered connection whose id the seed file declares is dropped and reported as skipped, with the reason "id taken by the seed file".
A server whose store is created while a seed file or a discovery is configured has every engine in use, since those connections may be of any ([PROVIDER_HOST.md](PROVIDER_HOST.md#the-engines-a-new-server-begins-with)); configured later, they change no choice, and a connection of an engine not in use is marked so.

### Governance mode

With `GOVERNANCE_SOURCE` set, the governance source is the only catalog of connections ([GOVERNANCE.md](./GOVERNANCE.md#what-governance-mode-switches-off)).
Studio then reads no seed file, not even at the default path, no discovery export and no sample, and [custom connections](#custom-connections) are off, whatever their variables say.
`GET /api/admin/seed-sources` answers `{ "sources": [] }` and `GET /api/admin/discovery` answers `{ "discovery": null, "kubernetesDiscovery": null }`, so the admin Overview shows none of the cards described here.

### The seed file

`SEED_CONFIG_PATH` names the file, and `/app/config/seed-connections.yaml` is read when it is unset or empty.
A name that ends in `.json` is read as JSON, any other as YAML.
A file that does not exist means no seed connections and no error: the warning `Seed config file not found, seed connections disabled` is logged once per path, and again only after the file has appeared and gone.
Any other read error, a parse error or a schema error fails the whole file (see [Error Handling](#error-handling)).

### Literal values

`SEED_LITERAL_VALUES=true` makes every value of the seed file a literal: Studio resolves no `${ENV_VAR}` and no `${vault:...}` reference in it, neither when it lists connections nor when it opens one.
`user: "${DB_USER}"` then connects as a user literally named `${DB_USER}`, an unset variable skips nothing, and Vault is never asked.
`true`, `1`, `on` and `yes`, trimmed and in any case, turn it on; `false`, `0`, `off`, `no` and empty leave it off.
Any other value leaves it off and logs one warning per process that names the value.
The first load in literal mode logs one `info` line that says so, and the plaintext-password warning is not logged.
The chart writes the variable from `config.seedLiteralValues`.

The mode is for a seed file a platform writes from data its users control, such as the database and user names they choose.
Resolving a reference there would hand Studio's environment to whoever controls the field: a database user named `${JWT_SECRET}` would make Studio send its session signing secret, as that user name, to a database the platform user runs.
In literal mode a connection with an empty password never signs in with the server's own cloud identity, because the empty field is the platform user's choice, not the operator's grant.
A hand-written file that relies on references stops resolving them, so turn the mode on only for a file in which every value is meant literally.
Keep such a file managed, the default, and mount it read-only.

The switch is read on every request: each fill of the seed cache runs with one reading, and a request that reads the other value starts a new fill.
Discovered connections are always literal, whatever the switch says.

### Diagnostics

The Seed sources card on the admin Overview (`/admin/overview`), fed by `GET /api/admin/seed-sources` (admin only), shows the seed file's state (Loaded, Empty, Not found or Failed), its path, an error with its code, the connections it lists, those it lists as unavailable and those it skipped, each with its reason.
A skip for an undefined `${ENV_VAR}` names the variable, and the endpoint's record also names the field.
Every message names files, variables, fields and ids, never a value, with one exception: an entry listed as unavailable is shown with its type as written.
The card hides itself when the file is absent at the default path with nothing skipped, and refreshes once a minute.
`GET /api/connections/managed` carries no status, because every role can read it.

## Config File Format

```yaml
version: "1"

defaults:                    # Optional: merges managed, environment and ssl only
  managed: true
  environment: production
  ssl:
    mode: require
    rejectUnauthorized: true

connections:
  - id: "analytics-pg"       # Required, unique, lowercase slug [a-z0-9-]
    name: "Analytics DB"      # Required, display name in UI
    type: postgres            # Required: the type id of an engine (docs/DATABASE_PROVIDERS.md)
    host: "${PG_HOST}"        # host to password: connection fields this engine declares
    port: 5432
    database: analytics
    user: "${PG_USER}"
    password: "${PG_PASSWORD}"
    environment: production   # production|staging|development|local|other
    group: "Data Team"        # Group label in sidebar
    color: "#10B981"          # Hex color for environment badge
    roles: ["admin"]          # Who can see this connection
    managed: true             # Admin-controlled: not editable in the UI (default from `defaults`)
    ssl:
      mode: require
      rejectUnauthorized: true

  - id: "dev-mysql"
    name: "Dev MySQL"
    type: mysql
    host: "${MYSQL_HOST}"
    port: 3306
    database: devdb
    user: "${MYSQL_USER}"
    password: "${MYSQL_PASSWORD}"
    roles: ["*"]              # Everyone can see this
    managed: false            # User gets an editable copy
    environment: development
```

### Field Reference

| Field | Required | Description |
|-------|----------|-------------|
| `version` | Yes | `"1"` |
| `defaults` | No | `managed` (default `true`), `environment` and `ssl`, used where a connection omits them. No other field is merged, and `mcp`, `agentColumnValues`, `readOnly`, `agentUser`, `agentPassword` and `agentReadRoots` are refused here |
| `connections` | Yes | At least one connection |
| `id` | Yes | `[a-z0-9-]`, 1 to 64 characters, unique in the file; the browser names the connection `seed:<id>` |
| `name` | Yes | Display name, at most 128 characters |
| `type` | Yes | The type id of an engine an admitted provider package serves, as [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md) lists them for the bundled packages ([a type no provider serves](#a-connection-whose-type-this-studio-has-no-provider-for)) |
| `roles` | Yes | Who sees the connection ([Role-Based Access Control](#role-based-access-control)) |
| `managed` | No | `true` keeps the connection locked and its secrets on the server; `false` gives each user an editable copy ([Managed and unmanaged connections](#managed-and-unmanaged-connections)) |
| `readOnly` | No | `true` refuses every write ([A read-only cluster for everyone](#a-read-only-cluster-for-everyone)) |
| `environment` | No | `production`, `staging`, `development`, `local` or `other`, shown as a badge |
| `group` | No | Sidebar group label, at most 64 characters |
| `color` | No | Badge color as `#RRGGBB` |
| `ssl` | No | `mode` (`disable`, `require`, `verify-system`, `verify-ca` or `verify-full`), `rejectUnauthorized`, and `caCert`, `clientCert` and `clientKey` as PEM or as a reference. The provider gets them only in a mode its engine lists, the "TLS modes" row of [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md). Never inline a private key in a ConfigMap |
| `skipObjectScan` | No | `true` reads no catalog when the connection opens; the object tree offers a load action instead. It changes nothing on an engine that lists no objects |
| `mcp` | No | `true` makes the connection visible to MCP clients ([MCP opt-in](#mcp-opt-in)) |
| `agentColumnValues` | No | `true` sends the values of columns with few different values to the agent's model ([Column values for the agent](#column-values-for-the-agent)) |
| `agentUser`, `agentPassword` | No | The login the agent and MCP use on this connection ([An agent credential](#an-agent-credential)) |
| `agentReadRoots` | No | Where the agent and MCP may read, on an engine that needs it ([Read roots](#read-roots)) |
| Any other field | No | A connection field the engine's provider package declares, such as `host`, `port`, `database`, `user`, `password` or `connectionString`: the "Connection fields" row of its engine in [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md) |

### A field its engine does not declare

A connection may carry the fields every entry has, listed above, and the connection fields its engine's provider package declares; what each one means is in that package's own document.
Any other key fails the whole file with `Seed connection "<id>": <key> is refused: the <type> engine's provider package declares no such connection field, so its provider would never read it. Remove <key> from this connection.`
A key another package declares as seed-only for its own engine is refused with the sentence that package declares.
`connectionString` is refused the same way on an engine that does not declare it, except where the engine opens a local file named by the string.
An entry is also held to its engine's field rules and to the choices of each select field, as the connection dialog is, and a package may run a seed check of its own.
Each refusal names the connection and the field, never the value.

### A connection whose type this Studio has no provider for

An entry may name a type no admitted provider serves: an engine of a newer Studio, one not installed here, or a typo.
When that type is text shaped as a type id, at most 64 ASCII letters, digits, `.`, `_`, `-` and spaces, only that entry is refused and the rest of the file loads.
A type that is missing, empty, not text or of another shape, such as a connection URL put in `type` by mistake, fails the whole file, and the error names `connections.<n>.type` without quoting the value.

```yaml
version: "1"
connections:
  - id: "events"
    name: "Events"
    type: "acmefoo"           # no admitted provider package serves this type
    host: "events.internal"   # neither checked nor listed while the type has no provider
    roles: ["admin"]
```

Only `id`, `name`, `roles`, `environment`, `group`, `color`, `mcp` and `agentColumnValues` are checked on such an entry; every other field is neither checked, resolved nor listed, so no unvalidated credential reaches a browser.
Once a provider for the type is installed, the entry is checked whole at the next read.
It is listed for the roles it names, after the file's other connections, managed whatever the file says, and shown Unavailable with the reason, as [STORAGE.md](./STORAGE.md#connections-whose-type-this-studio-has-no-provider-for) describes for a stored connection.
Opening it, reading from it or running on it is answered, after the role check, `400 PROVIDER_UNKNOWN` with a sentence such as `No provider for the connection type "acmefoo" is installed in this LibreDB Studio.`, and with `mcp: true` every MCP tool refuses it with that sentence.
Each read of the file logs it once at warn, and the Seed sources card lists it.

An entry of an engine that is on the server and not in use is listed the same way, with the reason that it is not in use, and opening it, reading from it or running on it is answered `400 ENGINE_NOT_IN_USE`.
It is checked whole once the engine is in use.

Two routes answer every seed by its id alone, such an entry too.
`POST /api/db/disconnect` answers `200`, whether or not anything of it is open, and `POST /api/db/connection-containers` answers `400 CONFIG_ERROR`, since it lists names only for a connection typed in the dialog.

### MCP opt-in

An MCP client reaches a seed only when its entry says `mcp: true` and its `roles` admit the role the client's token carries.
`defaults.mcp` is refused, because a default would opt in every connection the file later gains, and a value that is not a boolean fails the whole file.
No built-in sample carries it.
Whether MCP may use an engine at all is the "Exposed to MCP clients" row of [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md); on an engine Studio does not offer, the file loads and `list_connections` shows the connection as unavailable with a sentence that tells the operator to remove `mcp`.
On an engine whose grant lets MCP read only under an agent credential or beneath read roots, an MCP tool refuses a connection that lacks them.
A user's own connections reach MCP as [MCP.md](./MCP.md#a-users-own-connections) describes.

### Column values for the agent

With `agentColumnValues: true`, a question asked with **Can read data** also sends the agent's model the values of columns with few different values, such as an order's statuses.
A value that repeats can be sent whatever it is, a person's name among them.
Without it no values are sent with the schema.
It has an effect only on an engine whose provider package declares how to read those values; there the agent's panel says before the first question that such values are sent, where a question would send them.
AI access in the connection dialog says whether the setting is on, where the connection can be edited: a managed one cannot.
Columns a masking rule names are left out, also while masking is switched off.
Where the masking policy has a rule that is a pattern, not a plain column name, no values are sent.
`defaults.agentColumnValues` is refused, and a value that is not a boolean fails the whole file.

### An agent credential

`agentUser` and `agentPassword` give a seed a second login, beside its own `user` and `password`.
Every query and reading of the agent, in every execution profile, and every MCP call on the connection then sign in with it, while the editor, the tree and the monitoring panels keep the connection's own login.
So the agent can run as a least-privileged principal while the connection keeps a wider one; the provider package's own document says what its engine's read-only proof needs.
A connection without one runs its agent and MCP calls under its own login.

Which fields an engine takes is the "Agent credential form" row of [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md):

- `pair`: `agentUser` and `agentPassword` together.
- `dedicated-user`: both, with an `agentUser` other than the connection's own `user`.
- `token` or `service-account-key`: `agentPassword` alone, the agent's token or key.
- `none`: neither.

```yaml
version: "1"
connections:
  - id: "prod-orders"
    name: "Orders (production)"
    type: postgres
    host: db.internal
    port: 5432
    database: orders
    user: "${ORDERS_OWNER_USER}"
    password: "${ORDERS_OWNER_PASSWORD}"
    agentUser: "${ORDERS_AGENT_USER}"
    agentPassword: "${ORDERS_AGENT_PASSWORD}"
    roles: ["admin"]
    managed: true
    mcp: true
```

Both fields resolve as `user` and `password` do, and `agentPassword` is never sent to the browser.
The load refuses, naming the connection and the field and never the value:

- a field the engine's form does not take, or one half of a pair, an empty string counting as absent;
- an `agentUser` equal to the connection's `user`, ignoring case and surrounding space, where the form is `dedicated-user`;
- either field beside `connectionString`, or beside a field the engine's provider signs in with in preference to a user and password;
- an agent secret beside a literal `user` on an engine that takes the secret alone and keeps the connection's user beside it;
- a user and password that are a published default the engine declares;
- either field on a connection whose `managed` is false, because an unmanaged seed is copied into the browser of every user its roles admit;
- either field in `defaults`.

A reference passes the load, and the resolved credential is checked against the engine's form when the connection opens, before it connects.
An `agentPassword` that resolves to text shaped as a storage envelope, `v` and digits before its first colon such as `v2:x`, is refused at open with `AGENT_CREDENTIAL_UNRESOLVABLE`.
A connection a user keeps in server storage takes the same form in the AI access panel of the connection dialog ([AGENT.md](./AGENT.md)).

### Read roots

On an engine whose grant holds the agent and MCP to read roots, `agentReadRoots` lists the node ids or paths beneath which they read.

```yaml
version: "1"
connections:
  - id: plant-a
    name: Plant A
    type: opcua
    host: opc.tcp://plc.plant-a.internal:4840/
    roles: ["admin"]
    agentUser: "${PLANT_A_AGENT_USER}"
    agentPassword: "${PLANT_A_AGENT_PASSWORD}"
    agentReadRoots:
      - "nsu=http://microsoft.com/Opc/OpcPlc/;s=Telemetry"
      - "i=2256"
```

The list holds 1 to 64 texts of 1 to 1024 characters, none only white space; anything else fails the whole file, naming the field and the rule and never a root.
The grammar of a root is the engine's, stated in its provider package's document, and the package may check the roots further at load.
The field is refused on an engine whose grant reads no roots and in `defaults`, and a reference in it is never resolved.
The roots never leave the server: `GET /api/connections/managed` does not list them, so a Duplicate never copies them, and a connection the browser supplies inline with `agentReadRoots` is refused with 400.
The provider package answers every agent and MCP read only beneath them, and a read-only session on a connection without roots sends nothing.
A run reads the roots each time it is driven, so a narrowed root applies from the run's next step; MCP sees a changed file after `SEED_CACHE_TTL_MS`.

### A read-only cluster for everyone

`readOnly: true` refuses every write, value edit and maintenance operation on the connection before any request reaches the server.
It loads on an engine whose write reach is `guarded` or `none`, the "Write reach" row of [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md); on an `open` engine it fails the file, naming the type and the field.
The recipe is two seeds of one cluster: a read-only one every role reaches, and one for the people who may write.

```yaml
version: "1"
connections:
  - id: "cluster-read"
    name: "Cluster"
    type: etcd
    host: etcd.internal
    port: 2379
    user: "reader"
    password: "${ETCD_READER_PASSWORD}"
    ssl:
      mode: verify-full
      caCert: "${ETCD_CA}"
    roles: ["*"]
    managed: true
    readOnly: true
  - id: "cluster-write"
    name: "Cluster (write)"
    type: etcd
    host: etcd.internal
    port: 2379
    user: "writer"
    password: "${ETCD_WRITER_PASSWORD}"
    ssl:
      mode: verify-full
      caCert: "${ETCD_CA}"
    roles: ["admin"]
    managed: true
```

`readOnly` is a literal boolean, set per connection and never in `defaults`, and only on a managed connection: an unmanaged seed's copy carries its credentials to the browser, where a Duplicate could clear the flag.
The mode protects only a server that authenticates its clients with a secret the seeds alone hold; on a server that authenticates nobody, a user who knows the address can connect with a connection of their own.
Where a provider package declares a published default login, or an engine that accepts a connection with no secret, the load refuses a read-only seed whose literal credential matches it or whose password is absent or empty, naming the connection and `password`.
A reference cannot be checked at load: once it resolves, the provider refuses a matching or empty credential before anything is dialled.
A read-only connection shows a Read-only marker beside its name in the sidebar and the editor header.

## Credential Management

Keep the credentials of a file you write by hand out of the file, as `${ENV_VAR}` references:

```yaml
connections:
  - id: "prod-db"
    password: "${PROD_DB_PASSWORD}"        # Resolved from process.env at runtime
    connectionString: "${MONGO_URI}"       # Also works for connection strings
    user: "${DB_USER}"                     # Any resolvable field below can use ${} syntax
```

A reference is the whole value, `${` then an upper-case name of letters, digits and `_`, then `}`; there is no interpolation inside a longer text.
References are resolved from Studio's environment each time the seed cache is filled, at most once per `SEED_CACHE_TTL_MS`.
An undefined variable skips only the connection that names it, and the Seed sources card names the variable.
A literal `password` or `agentPassword` is used as written and logs one warning per connection and field.

The resolvable fields are `password`, `connectionString`, `user`, `host`, `database`, `warehouse`, `apiPath`, `privateKey`, `privateKeyPassphrase`, `role`, `agentUser`, `agentPassword`, `ssl.caCert`, `ssl.clientCert`, `ssl.clientKey`, and each field the connection's engine declares resolvable.
In Kubernetes, put the values in a Secret and pass it to the pod with the chart's `extraEnvFrom`; an External Secrets Operator can fill that Secret from another secret manager ([chart README](../charts/libredb-studio/README.md#external-secrets)).

### Vault References

A resolvable field can take its value from HashiCorp Vault:

```yaml
connections:
  - id: "prod-db"
    password: "${vault:secret/data/prod/postgres#password}"
    connectionString: "${vault:secret/data/prod/postgres#dsn}"   # Same path, one request
```

The part before `#` is a KV v2 path, `<mount>/data/<name>`, and the part after it is the key in the secret's data; Studio reads `GET <VAULT_ADDR>/v1/<path>` and takes `data.data.<key>`.
Only KV v2 is read: a v1-shaped path, or a reference with no `#key`, fails with a message naming the expected shape.
Quote the value, because YAML reads an unquoted `#` as the start of a comment.

A Vault reference is read when a connection is opened, never when connections are listed:

1. `GET /api/connections/managed` makes no Vault request, and an unmanaged connection reaches the browser with the reference, not the secret.
2. Opening a connection, from the editor or an MCP tool, reads its path once and caches the answer per path for `VAULT_CACHE_TTL_MS`.
3. A failure, such as Vault unreachable, a missing path or key, or a refused token, fails that one connection with an explicit error and no fallback; it never affects the boot or another connection.
   An MCP tool's answer names the connection, and the cause goes to the server log only.
4. The resolved value is never logged, never put in an error and never written to the audit log.

Vault credentials come from the environment, never from the seed file: `VAULT_ADDR`, then `VAULT_TOKEN`, or `VAULT_ROLE` for Kubernetes auth with the pod's service account token, plus `VAULT_K8S_TOKEN_PATH`, `VAULT_K8S_AUTH_PATH`, `VAULT_NAMESPACE` and `VAULT_CACHE_TTL_MS`.
Prefer `VAULT_ROLE`, so the credential is a lease Studio renews rather than a long-lived token, and give its policy one read on each path the file names.
The chart mounts the service account token only with `serviceAccount.automountServiceAccountToken: true`; otherwise project one through `extraVolumes` and point `VAULT_K8S_TOKEN_PATH` at it.
A reference used without `VAULT_ADDR` fails with a message naming the variable, and with no reference in the file Studio never contacts Vault.

A rotated secret is used within `VAULT_CACHE_TTL_MS`, one minute by default, with no restart and no change to the file.
Until then Studio opens each new connection with the old password, so keep it valid that long.
`docker-compose.vault-demo.yml` at the repository root starts Studio, a database and a dev-mode Vault to try it; its header says how to rotate the password, and its dev-mode Vault is never a production configuration ([HashiCorp's production hardening guide](https://developer.hashicorp.com/vault/tutorials/operations/production-hardening)).

## Role-Based Access Control

Each connection's `roles` decides who sees it and who may open it:

| Config | Who sees it |
|--------|-------------|
| `roles: ["*"]` | Every signed-in user |
| `roles: ["admin"]` | Admins only |
| `roles: ["user"]` | Standard users only |
| `roles: ["admin", "user"]` | Both, as `["*"]` |
| `roles: ["team:analytics"]` | Users holding the custom role `team:analytics` |

There is no admin bypass: an admin sees a connection only when it lists `admin` or `*`.
The roles come from the signed-in session on the server, never from the request.
A custom role must start with `OIDC_ROLE_PREFIX`, be 1 to 64 bytes and hold no control character; with OIDC sign-in off or no prefix set, a custom role fails the file ([OIDC.md](./OIDC.md#custom-seed-roles-with-oidc_role_prefix)).
The browser receives each connection's `roles` cut down to `*` and the roles the caller holds, so other teams' role names never reach it.

A request for a seed the caller's roles exclude is answered 403 with no credential, and logged at warn as `Seed connection access denied`; under governance or the [Kubernetes access review](#kubernetes-access-review) it is answered as an unknown id, `404 CONNECTION_NOT_FOUND`, and recorded as a `permission_denied` audit event.

## Managed and unmanaged connections

| Behavior | `managed: true` (default) | `managed: false` |
|----------|---------------------------|------------------|
| In the sidebar | Locked, with a lock icon | An editable copy of the user's own |
| Credentials in the browser | Never | Copied once with the connection |
| A change to the file | Reaches every user | Applies when the copy opens; the fields it shows stay as copied, except `agentColumnValues`, which follows the file |
| Removed from the file | Disappears for everyone | The copy stays listed and no longer opens (404) |
| User deletes it | Not possible | Dismissed for good |

The server opens an unmanaged copy by its `seed:<id>` from the file and ignores the copy's own fields, and the agent does not answer questions about a copy whose fields no longer reach the seed's database.

`GET /api/connections/managed` removes from a managed connection every field Studio classes as secret: `password`, `connectionString`, `privateKey`, `privateKeyPassphrase`, `agentPassword`, `ssl.clientKey`, and each field the engine declares secret; the server resolves them when the connection is opened.
That covers what the API returns, not what a database answers: an engine that reveals its own configuration to a statement can reveal the seed's password, so give a managed seed a least-privilege login.
Mount the seed file read-only.

Deleting an unmanaged copy records its id in the browser's `libredb_dismissed_seeds` storage key, so it is not imported again; there is no button to undo it.
A connection whose type names no provider is listed managed whatever the file says, and never copied.

## Custom Connections

`ALLOW_CUSTOM_CONNECTIONS` decides whether a signed-in user may open a connection of their own, one that is not a seed.
It is on when unset; `false`, `0`, `off` or `no`, trimmed, in any case and with one pair of surrounding quotes stripped, switch it off, and `true`, `1`, `on` or `yes` keep it on.
Any other value switches it off and logs one error naming the value, so a typo never leaves it open.
It is always off in [governance mode](#governance-mode), and the chart writes it from `config.allowCustomConnections`.

Switch it off where Studio shares a network with services its users must not reach, such as a platform's overlay network or a cluster namespace: with it on, anyone who can sign in can connect to any host and port that network reaches.
It limits the connections Studio opens, not what a seeded engine can reach itself, through a foreign data wrapper or a federated table say, so grant a seed's login only what its users may reach.

Switched off, every route that builds a provider refuses a connection the request supplies with `403` and `{ "error": "Custom connections are disabled on this server", "code": "CUSTOM_CONNECTIONS_DISABLED", "statusCode": 403 }`; the role check's 403 carries `AUTH_ERROR` instead.

| Connection | With custom connections off |
|------------|-----------------------------|
| A managed seed, discovered connections included | Listed and opened |
| An unmanaged seed and its copy | Listed and opened; as with the switch on, the server resolves the copy's id `seed:<id>` from the file and ignores the copy's own fields |
| A built-in sample | An unmanaged seed, as above |
| A connection the user created, or a duplicate | Hidden in the editor and refused by the server |
| A connection the user keeps in server storage | Not opened for the agent or MCP ([MCP.md](./MCP.md#a-users-own-connections)) |

The editor reads the switch from `GET /api/connections/policy` once per page load, and hides New connection, Add Connection, the command palette's New Connection, Edit and Duplicate; Delete stays.
The admin pages, the monitoring page and the schema diff follow the same rule.
The user's own connections stay in storage while hidden, and come back in their place when the switch is turned on.

## Hot Reload

The seed file is re-read at most once per `SEED_CACHE_TTL_MS`, 60000 by default, and concurrent requests share one read; a read that fails is never cached.
A new connection appears, a removed one disappears and a changed credential applies at the next read, with no restart.
A mounted ConfigMap reaches the pod at the kubelet's next sync, so a change there can take a minute or two more.

An open tab asks for the managed list again every `SEED_CACHE_TTL_MS` while it is visible, at least 5 and at most 60 seconds apart, and at once when it regains focus.
The 5-second floor is `NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS`, inlined at build time, so it changes only a source build or a test, never a packaged artifact.
A refresh merges the answer as a page load does: an unmanaged seed keeps its copy, a dismissed one stays dismissed, and the open connection stays open while it is listed; when it is withdrawn, the first connection listed becomes active and Studio says so once.
A refresh that fails changes nothing and the next one tries again, except an ended session, which sends the tab to the sign-in page.

A `roles` change that moves a seed between admins only and a non-admin role changes the file-access posture its sessions open under, or whom an engine that confines a session opens for.
On an engine that keeps one handle per file, the next request then closes the open handle and opens a new one: a statement still running on it does not complete, and its session state is lost.

### Linking to a connection

`/?connection=<id>`, under `BASE_PATH` when one is set, opens the editor on one connection, where `<id>` is `seed:<seed id>` for a seed, and the colon may be written `%3A`.
The editor removes the parameter once it has read it, and a link opened without a session returns to it after sign-in.
When the connection is not listed yet, the editor opens it at the first refresh that lists it; after one seed-cache lifetime it shows a notice that reads the same whether the id does not exist, the user's roles exclude it, or custom connections are off.
A connection the user chooses meanwhile cancels the link.
The embeddable `StudioWorkspace` component ignores the parameter.

## Platform discovery (CapRover)

Studio can list the databases a CapRover server runs as managed connections for the admin role, with no seed file and no typed password.
An exporter reads the Docker socket and writes a file, the export, and Studio turns every database it recognises there into a connection.
It is off unless `SEED_DISCOVERY_PATH` names the export inside Studio's container, and always off in [governance mode](#governance-mode).
The template `deploy/caprover/libredb-studio-autoconnect.yml` sets it up, and [`deploy/caprover/README.md`](../deploy/caprover/README.md#auto-connect-variant) describes it and how to add discovery to an existing install.
What the Docker socket costs is in [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md#known-limits).

### The exporter

`docker/discover.mjs` ships in every image as `/usr/local/lib/libredb-studio/discover.mjs`, owned by root.
Run it from the same image version as Studio, and upgrade Studio first: an older Studio can refuse a newer exporter's export as `invalid_export` and withdraw every discovered connection.
It must run as root with the Docker socket mounted, so it replaces the image entrypoint, which drops every command to uid 1001; it sends only GET requests to the Docker Engine API v1.44 and has no listening port.
Outside CapRover, share a volume between the two containers and put Studio on the network the databases are on:

```yaml
services:
  libredb:
    image: ghcr.io/libredb/libredb-studio:<version>
    environment:
      SEED_DISCOVERY_PATH: /app/discovery/services.json
    volumes:
      - discovered:/app/discovery
    networks:
      - default
      - captain-overlay-network
  discovery:
    image: ghcr.io/libredb/libredb-studio:<version>
    entrypoint: ["node", "/usr/local/lib/libredb-studio/discover.mjs"]
    environment:
      DISCOVERY_NETWORK: captain-overlay-network
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - discovered:/app/discovery
volumes:
  discovered:
networks:
  captain-overlay-network:
    external: true
```

It lists Swarm services, so it runs on a swarm manager.
It refuses to start unless the directory of `DISCOVERY_OUTPUT` is owned by its own uid and not writable by group or others, so the web process can never plant a link for it; the images never create `/app/discovery`, and a named volume mounted there starts root-owned.
Run one exporter per shared volume, because its temporary file has a fixed name.

Every `DISCOVERY_INTERVAL_MS`, 10 seconds by default, it keeps the services attached to the network named exactly `DISCOVERY_NETWORK`, except CapRover's own (`captain-` prefix), Studio's image and the apps named in `DISCOVERY_EXCLUDE`, and writes for each its name, app name, host alias, image and task counts.
Of a service's environment it forwards only the keys the bundled provider packages declare for container discovery, and it never logs one.
It writes the export atomically with mode 0600, owned by `DISCOVERY_FILE_UID:DISCOVERY_FILE_GID` (1001:1001 by default), and lists the excluded app names, nothing else about them.
On a Docker error it keeps its last good scan and updates only the status.
A setting out of range stops it at start with a line that names the variable.

### Engine detection

Each bundled provider package declares in its manifest the image repositories of its engine and the environment key that marks one in an image CapRover built itself; which ones is stated in the package's own document.
Studio matches a service's image repository, without registry, tag, digest or a leading `library/`, against those declarations.
An image CapRover built (`img-captain-*`) is matched by its environment instead, and listed only once a TCP connection to its port opens within 1 second, because many apps carry such keys without being a database.
A service two engines both claim is skipped with a reason naming both, and an image no engine declares is ignored.
A service of an engine that is on the server and not in use is skipped with that reason.
The matched package builds the connection from the service's environment; a value it needs that is missing skips the service with a reason naming the key.
Credentials are a snapshot: a password changed later inside the database makes the connection fail to authenticate.

### What every discovered connection gets

- id `caprover-<app name>`, name `<app name> (<label>)` and group `CapRover`;
- the exporter's host alias, which must be lower-case letters, digits and inner hyphens, at most 253 characters, and `ssl: { mode: "disable" }`;
- `managed: true`, `roles: ["admin"]`, no `mcp`, no `readOnly` and no `connectionString`, set in code and never read from the export;
- literal values: a discovered `${NAME}` or `${vault:...}` is sent to the database as written, because any app on the network can set it.

Two services that map to one id keep the first in the export's order, and the later ones are skipped with "id taken by another discovered service".
Each connection is validated on its own, and a bad one is skipped with its reason.
An admin's connection of an engine that reads files on Studio's host can read the export file, so the admin login holds every discovered database's password.

### Freshness and state

Studio re-reads the export at most once per `SEED_CACHE_TTL_MS`, and a copy that has turned stale at most every 5 seconds, so discovered connections are withdrawn once the file is older than `SEED_DISCOVERY_MAX_AGE_MS`, 60 seconds by default.
Keep the exporter's interval well below that age.

| Condition | State | Discovered connections |
|-----------|-------|------------------------|
| `SEED_DISCOVERY_PATH` unset | off (`discovery: null`) | none |
| Export file missing | `waiting` | none |
| File unreadable, over 2 MiB, not JSON or not the expected shape | `error`, `invalid_export` | none |
| Exporter reports an error before any good scan | `error`, the exporter's code | none |
| `generatedAt` older than the maximum age | `stale` | none, withdrawn |
| Fresh, and the exporter reports an error | `error`, the exporter's code | the last good scan |
| Fresh and ok | `ok` | listed |

The exporter's codes are `socket_unavailable`, `swarm_unavailable`, `api_version`, `network_not_found`, `docker_error` and `limit_exceeded`.
An unexpected failure inside the source shows `discovery_failed`; no discovery failure ever hides the seed file's connections or the samples.

`GET /api/admin/discovery` (admin only) and a card on the admin Overview show the state and its message, the last good scan, the exporter's error, the connected databases and the skipped ones with their reasons, never a host beyond app names and never an environment value.
While the session cookie can travel over plain HTTP and a database is connected, the card warns that the cookie unlocks every discovered database: enable HTTPS in CapRover and set `AUTH_COOKIE_SECURE` to `true`.
With the template's values, an exporter scan every 10 seconds and `SEED_CACHE_TTL_MS=5000`, a database appears or disappears in an open tab within about 20 seconds.

## Platform discovery (Kubernetes)

Studio can list the databases Kubernetes operators run as managed connections, with no seed file and no typed password.
The kinds of resource it reads are declared by the bundled provider packages (`resourceDiscovery` on an engine); a package of the operator's providers directory declares none that is read.
`KUBERNETES_DISCOVERY_KINDS` names the kinds to discover by slug, `cnpg` alone by default, and a kind whose CRD the cluster does not serve withdraws every namespace, so name only the operators the cluster runs.
An exporter with a ServiceAccount of its own reads the credential Secrets in the namespaces a cluster owner opted in and writes them into one Secret, which Studio's pod mounts as a file, so Studio's own pod never holds a token that can read a database Secret.
It is off unless `SEED_KUBERNETES_DISCOVERY_PATH` names that file, and always off in [governance mode](#governance-mode).
With the [Kubernetes access review](#kubernetes-access-review) on, a discovered database is listed and opened only for a person the cluster lets `get` its credential Secret; with it off, for the admin role only.
The Helm chart renders the exporter, its RBAC, the export Secret and the mount from `discovery.kubernetes` ([RANCHER.md](RANCHER.md#rancher-mode-values)); [OPENSHIFT.md](./OPENSHIFT.md#supported-database-operators) covers the kinds on OpenShift.

### The Kubernetes exporter

`docker/discover-kubernetes.mjs` ships in every image as `/usr/local/lib/libredb-studio/discover-kubernetes.mjs`, owned by root.
Without the chart, run it from Studio's image version as a Deployment of one replica with the command `["node", "/usr/local/lib/libredb-studio/discover-kubernetes.mjs"]` and a ServiceAccount of its own, as any non-root user.
It reads its token from the default path, or from `KUBERNETES_DISCOVERY_TOKEN_PATH` and `KUBERNETES_DISCOVERY_CA_PATH`, again for every request, so a rotated projected token is used at once.

Every `KUBERNETES_DISCOVERY_INTERVAL_MS`, 30 seconds by default, it lists each kind in each namespace of `KUBERNETES_DISCOVERY_NAMESPACES`, turns each resource into one row, or one per database user for a kind that declares users, checks each row, and writes one export into the Secret `KUBERNETES_DISCOVERY_EXPORT_SECRET` names, under the key `export.json`.
Create that Secret empty in Studio's namespace first: the exporter never creates it.
The exporter needs these rights and no others, each Role bound to its ServiceAccount in the Role's namespace:

```yaml
# In each discovered namespace, team-a here:
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: libredb-studio-discovery
  namespace: team-a
rules:
  # One list rule per kind of KUBERNETES_DISCOVERY_KINDS, for the API group and resource its package declares;
  # the default kind, cnpg, here.
  - apiGroups: ["postgresql.cnpg.io"]
    resources: ["clusters"]
    verbs: ["list"]
  - apiGroups: [""]
    resources: ["secrets"]
    verbs: ["get"]
  - apiGroups: [""]
    resources: ["services"]
    verbs: ["get"]
---
# In Studio's namespace:
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: libredb-studio-discovery-export
  namespace: libredb-studio
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["libredb-studio-discovery-export"]
    verbs: ["get", "update"]
```

Studio mounts the export Secret read-only and points `SEED_KUBERNETES_DISCOVERY_PATH` at its `export.json`.

The exporter checks each row in this order, and the first failure is the row's problem, exported without a value:

1. a resource, user, database or Secret name Studio would refuse leaves the row out, and no request is built from it;
2. `unsupported_name` or `other_namespace`: a user's Secret the operator would have to rename, or one in another namespace;
3. `no_database`: a user that lists no database, on a kind that reads users' databases;
4. `reserved_name`: a Secret name reserved for an operator's own credentials ([below](#reserved-secret-names)), never requested;
5. `service_invalid_name`, `service_forbidden`, `service_not_found`, `service_external_name` or `service_not_controlled`: the row's Service is not a valid name, cannot be read, does not exist, is an ExternalName, or has no selector and is not controlled by the row's resource;
6. `forbidden` or `not_found`: the credential Secret cannot be read or does not exist;
7. `wrong_type` or `not_owned`: the Secret is not of its row's type, or not tied to the resource;
8. `unexpected_key`, `missing_key` or `invalid_value`: the Secret holds a key outside its declared set, lacks a required one, or holds a value over 1024 bytes or not UTF-8.

A Secret belongs to its resource when it carries an ownerReference to the resource or the owner label its kind declares, or, for a Secret the resource's author supplies, is tied to nothing.
Without that rule, whoever may create a resource in a discovered namespace could name another workload's Secret and have its credentials sent to a Service of their choosing.
The rule proves less than ownership: an untied `kubernetes.io/basic-auth` Secret of another workload in the same namespace passes it, so discover only namespaces whose editors may already read each other's Secrets, which the built-in `edit` role allows.
The Service check is no boundary on its own either: an editor may forge a Service's controller ownerReference, may write a selector-less Service's endpoints on a cluster upgraded from before Kubernetes 1.22 or through a database pod's ServiceAccount, and a Service with a selector routes to any pod of the namespace that carries its labels.
An egress NetworkPolicy that limits Studio's pod to the discovered namespaces is the network control for the Service check.

A 403, a 404 for a missing CRD, a list over 16 MiB a page or over 100 pages of 10 (more than 1000 resources of one kind), or more than 4096 reserved names withdraws that one namespace as `forbidden`, `crd_missing` or `limit_exceeded`, and the others are exported.
Any other failure, such as an unreachable API server, a 401 or a 5xx, fails the scan, and the export keeps its last good scan.
Past 500 databases or 983040 bytes of export, the namespaces share the bound fairly and the status is `limit_exceeded`, so the editors of one namespace cannot push another's databases out.
A write that crosses another one is refused, read again and retried once; a write that fails, to a missing export Secret say, writes nothing and is logged.
It never logs a value, and a setting it cannot honour stops it at start with exit code 2 and a line naming the variable.

#### Reserved Secret names

RBAC cannot narrow `get secrets` by name, and resource editors choose part of every per-user Secret name, so the exporter never requests a Secret whose name is reserved for an operator's key material or internal credentials.
Each kind declares the names it reserves: spec fields that name such a Secret, whole names and suffixes, and the exporter reserves the union over every kind it discovers.
Only the listed kinds reserve, so discover every operator kind that runs in a discovered namespace.
A Secret that some other field names and that is tied to nothing passes the ownership rule, which is a [known limit](./SECURITY_CONTROLS.md#known-limits).
Because every page is listed before any Secret is requested, an editor of any listed resource can withdraw another row of the namespace by naming its Secret in such a field; the row's reason names that resource, so an admin can find it.

### What every Kubernetes-discovered connection gets

- id `k8s-<slug>-` and the first 32 hex characters of the SHA-256 of `<namespace>/<name>`, or `<namespace>/<name>/<user>` for a kind with one row per user; name `<key> (<label>)`, its start cut to `…` when longer than 128 characters; group `<namespace>`;
- the host built from the resource's names under the Service the exporter checked, a fully qualified name with a trailing dot, never a host copied from a Secret;
- its kind's TLS mode and the fields its package's function built, `managed: true`, no `mcp`, no `readOnly` and no `connectionString`, set in code;
- with the access review on, a role reserved for the review, which no file, session or claim can hold, so the review is its only gate; with it off, `admin`;
- literal values, as for CapRover, and the Secret its credentials came from, which the review asks about; the browser sees neither marker nor the reserved role.

The link `/?connection=seed%3A<id>` opens one ([Linking to a connection](#linking-to-a-connection)).
Two rows that map to one id are both left out, because list order, which the namespaces' editors control, would otherwise pick the winner.
A TLS mode that is on does not verify the server's certificate, because an operator's CA Secret can also hold the CA's private key, which the exporter never reads; a kind that declares a TLS switch field (`tlsField`) connects with TLS only while its resource turns that switch on.
`SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN`, `cluster.local` by default and `discovery.kubernetes.clusterDomain` in the chart, is the domain every host ends in; a value that is not a DNS name, or whose first label is `svc`, lists no discovered database and reports each as skipped.

### Kubernetes freshness and state

The export's cache, freshness and states are [CapRover's](#freshness-and-state), with `SEED_KUBERNETES_DISCOVERY_MAX_AGE_MS`, 180 seconds by default, as the maximum age and a 1 MiB file bound.
A changed Secret reaches the pod only at the kubelet's next sync, which took up to 85 seconds on k3s, so keep the maximum age above `KUBERNETES_DISCOVERY_INTERVAL_MS` plus 90 seconds.
A role removed in the cluster does not wait for the export: the access review decides each list and open within its own cache lifetime.
The exporter's codes are `api_unreachable`, `credentials_unavailable`, `unauthorized`, `api_error` and `limit_exceeded`, and an export of a format version other than 2 is refused as `invalid_export`.
`GET /api/admin/discovery` reports this source under `kubernetesDiscovery`, and the admin Overview shows it in a card of its own: the state, the last good scan, each namespace it could not read with the reason, the connected databases and the skipped ones, never a host or a Secret value.

## Kubernetes access review

With `KUBERNETES_ACCESS_REVIEW=on`, Studio asks the Kubernetes API who may use a connection whose credentials come from a Kubernetes Secret, instead of deciding it from Studio roles.
It is off by default.
In openshift sign-in mode it is always on, and asks with the person's own token ([On OpenShift](#on-openshift-openshift-sign-in)).
[RANCHER.md](./RANCHER.md) walks through a Rancher setup.

### Who sees a reviewed connection

A reviewed connection is one that names the Secret its credentials come from; only [Kubernetes discovery](#platform-discovery-kubernetes) sets that, and a seed file cannot.
It is listed, and opened by any route, only for a session the review allows to `get` that Secret, admins included.
The admin Overview and Admin, Engines still name it to every administrator, without a host or a credential.

- The review is a SubjectAccessReview with `user` set to the ID token's `sub` and `groups` set to its `groups` claim at sign-in, and nothing else, which is the identity Rancher impersonates on a downstream cluster.
- It never asserts a group that starts with `system:`: Rancher adds `system:authenticated` and `system:cattle:authenticated` to every request, and asserting them would allow a Rancher user with no role in the cluster.
  So a Secret readable only through those groups is denied in Studio although Rancher allows it.
- Every error, timeout, answer that is not 2xx, malformed answer, or answer that does not echo the asked attributes denies; a session without a subject or a groups record is denied without a request.
- A denied connection answers exactly as an unknown id, `404 CONNECTION_NOT_FOUND`, and so does a seed the caller's role may not see; each miss is audited as `permission_denied` on `kubernetes-access/connection`.
  Only the timing differs: an open of an existing reviewed id that a review is sent for, with no answer cached from a list or an earlier open, takes at least one review round trip longer than an open of an unknown id.
- An answer is kept for `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS`, 30 by default and at most 60, per subject, groups and Secret, so a removed binding reaches the next list or open within that time.
- One list runs at most 16 reviews at a time.

An ID token whose `groups` claim names a `system:` group, is not a list of names, lists more than 512 groups or one longer than 1024 bytes, or holds more than 64 KiB in all is refused at sign-in with `oidc_groups_refused`; an absent claim is an empty list.

### Sign-in

With the review on, signing in through the identity provider is not enough.
The callback refuses with `oidc_no_role` a subject that is empty, starts with `system:`, is longer than 255 bytes or holds a control character, and then a person the sign-in review, `KUBERNETES_ACCESS_REVIEW_SIGN_IN`, does not allow.
That review is written as `kubectl auth can-i` takes it and defaults to `list navlinks.ui.cattle.io`, which every role a Rancher cluster grants allows.
On a cluster without Rancher, set it to something every intended user may do, such as `get services/libredb-studio -n libredb-studio` with a RoleBinding for them.
Password sign-in is off and answers 403, audited as `password_login_disabled`.

### Admin

A Studio admin is whoever the review allows to `update` Studio's own Deployment, `KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT`, for a Helm install, or its LibreDBStudio resource, `KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO`, for an operator install, each written `<namespace>/<name>`; exactly one is set.
It is decided at each sign-in, and a sign-in whose review fails is a user.
Whoever may update that Deployment can already change Studio's environment and image, so the rule grants nothing the pod spec does not.
No claim and no password makes an admin: `OIDC_ROLE_CLAIM`, `ADMIN_PASSWORD` and `USER_PASSWORD` are refused at boot.

### Sessions

The groups of each sign-in are kept in the server's memory, at most 4096 subjects, for the session's lifetime.
A restart empties that memory, so the next request of a session signs in again, silently with `OIDC_PROMPT=omit` and `OIDC_AUTO_REDIRECT=true`; when the record is gone again right after, the login page shows `oidc_groups_lost`, which means more than one replica.
A session keeps the groups it signed in with, so a session lasts at most 900 seconds (`AUTH_SESSION_TTL_SECONDS`).
A password session minted before the review was switched on is refused, and an OIDC one keeps the role it was minted with until it expires, so rotate `JWT_SECRET` in the upgrade that switches the review on.
Run one replica.

### What the review switches off

MCP and the agent stay off whatever `LIBREDB_MCP_ENABLED`, `LIBREDB_AGENT_ENABLED` and the AI configuration say, because an MCP token or an agent run carries no groups for a review; `GET /api/agent/config` answers `ACCESS_REVIEW_HOLD`.
A built-in sample offered to any role but admin is off unless its `<ENGINE>_EMBEDDED_SAMPLE` is exactly `true`, because it names no Secret and every signed-in person would see it.

### Boot checks

With the review on, the server refuses to start, naming every variable to fix, when:

- `KUBERNETES_ACCESS_REVIEW` holds a value other than `on`, `true`, `1`, `off`, `false` or `0`;
- `GOVERNANCE_SOURCE` is set;
- `NEXT_PUBLIC_AUTH_PROVIDER` is neither `oidc` nor `openshift`;
- `ADMIN_PASSWORD`, `USER_PASSWORD`, `OIDC_ROLE_CLAIM` or `OIDC_BEARER_AUDIENCE` is set;
- `LIBREDB_MCP_ENABLED` or `LIBREDB_AGENT_ENABLED` switches either on;
- in OIDC mode, `AUTH_SESSION_TTL_SECONDS` is unset or above 900;
- the two admin variables are both set, both unset, or the one set is invalid;
- `KUBERNETES_ACCESS_REVIEW_SIGN_IN` or `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS` is invalid;
- in OIDC mode, `KUBERNETES_ACCESS_REVIEW_API_URL` is invalid, the token file cannot be read or is empty, or the CA file cannot be read or holds no certificate.

### Setting it up

In OIDC mode Studio sends its reviews to `KUBERNETES_ACCESS_REVIEW_API_URL`, `https://kubernetes.default.svc` by default, with its pod's ServiceAccount token, `KUBERNETES_ACCESS_REVIEW_TOKEN_PATH`, trusting `KUBERNETES_ACCESS_REVIEW_CA_PATH`; both files are read again for every review, so a projected token can rotate.
The ServiceAccount needs one right, which also lets whoever holds the token ask what anyone may do in the cluster:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: libredb-studio-access-review
rules:
  - apiGroups: ["authorization.k8s.io"]
    resources: ["subjectaccessreviews"]
    verbs: ["create"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: libredb-studio-access-review
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: libredb-studio-access-review
subjects:
  - kind: ServiceAccount
    name: libredb-studio
    namespace: libredb-studio
```

The Helm chart renders that role, its binding, a projected token and these variables from `accessReview`, and refuses to render every combination the boot checks refuse ([RANCHER.md](RANCHER.md#rancher-mode-values)).
In OIDC mode the review refuses to run on OpenShift, which it detects by `config.openshift.io/v1`, and denies every review with a logged error that says to use openshift sign-in.
The review's answers were compared with Rancher's for local Rancher users; access granted through the group principals of an external identity provider connected to Rancher is not tested yet.

### On OpenShift (openshift sign-in)

With `NEXT_PUBLIC_AUTH_PROVIDER=openshift` the review is always on, and each decision is a SelfSubjectAccessReview made with the signed-in person's own OpenShift token, so it equals `oc auth can-i` run as them; [OPENSHIFT.md](./OPENSHIFT.md#database-access-and-studio-admins) describes the setup.

- The review names only the five resource attributes, and Studio's ServiceAccount needs no review rights.
- The token is read from the session's server-side record before every decision and goes only to `OPENSHIFT_API_URL`, trusting `OPENSHIFT_API_CA_FILE` alone, with no proxy and no redirect, never into a log, response, URL, cookie or storage.
- An answer is kept per session and user uid for `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS`, 15 by default in this mode.
- Every error, timeout, answer that is not 2xx and malformed answer denies, and a `101` protocol switch denies at once.
  A 403 means the token lacks `user:check-access`, and is logged as an error.
- A 401 ends the session's record: the rest of that list is denied without a request, and the session signs in again at its next request.
- An admin, decided as under [Admin](#admin) with the person's own token, is checked again on every request of an admin session, and loses the right after one cache lifetime with `403 ADMIN_REQUIRED`; a user session is never promoted mid-session.
- `KUBERNETES_ACCESS_REVIEW_SIGN_IN` is unset by default; when set, a sign-in it does not allow is refused with `openshift_no_access`.
- With `SEED_CACHE_TTL_MS` unset, an open tab refreshes every 10 seconds, so a removed RoleBinding leaves the list within about 25 seconds.
- The 900-second session bound does not apply, and MCP, the agent, password sign-in and the non-admin samples stay off as in OIDC mode.

The server also refuses to boot in this mode when `KUBERNETES_ACCESS_REVIEW` is `off`, `false` or `0`, or when `KUBERNETES_ACCESS_REVIEW_API_URL`, `KUBERNETES_ACCESS_REVIEW_TOKEN_PATH` or `KUBERNETES_ACCESS_REVIEW_CA_PATH` is set.

Known limits:

- Within the cache lifetime a removed right still answers from the cache.
- An open of an existing reviewed id that a review is sent for, with no answer cached from a list or an earlier open, takes at least one review round trip longer than an open of an unknown id.
- An outage of the cluster's OAuth API makes the API server answer 401 for every token, so every session signs in again after it recovers.
- API server load grows with people times reviewed connections over the cache lifetime; Studio keeps at most 10,000 answers.
- Token records and answers live in one process, so this mode runs one replica.

## Built-in Sample Connections

A standalone server also lists built-in sample connections, which are not part of the published `@libredb/studio` package surface.

### A sample a provider package declares

A sample is the `sample` member of an engine in the manifest of a provider package Studio's distribution bundles: its listed `name`, the copy's `fileName`, the `asset` path inside the package's artifact, its `sha256` digest and its size in `bytes`.
Studio declares no sample of its own and reads none from a package of the operator's providers directory.
Everything else follows from the engine id:

- the seed id is `<engine id>-embedded-sample`, so the connection id is `seed:<engine id>-embedded-sample`;
- `<ENGINE>_EMBEDDED_SAMPLE` switches it, and `<ENGINE>_EMBEDDED_SAMPLE_PATH` overrides its path, `<ENGINE>` being the engine id in upper case;
- its roles are `["admin"]` where the engine refuses a handle under a denied file-access posture, and `["*"]` otherwise;
- samples are listed last, in the order of `distribution/sample-order.json`, and a sample whose engine it does not list follows the listed ones.

At boot Studio copies each enabled sample's file from the package's artifact into the data directory, as `<data dir>/<fileName>` unless its path override names another, without waiting for the copy and without opening a database.
A file already there is never touched, so a user's edits survive restarts.
The copy checks the asset's size and digest and is published by an atomic rename, so a sample file is always complete; a temporary file a crashed copy left behind stays until removed by hand.
While a copy runs, `GET /api/connections/managed` lists the seed id in `pendingSeeds`, and the browser polls every second, up to 30 times, so the connection appears without a reload; that interval is `NEXT_PUBLIC_MANAGED_POLL_MS`, inlined at build time, so it changes only a source build or a test.

### Who sees a sample

A sample is an unmanaged seed, listed once its file exists, which is checked on every request: editable, dismissed for good when deleted, and never visible to an MCP client.

- In [governance mode](#governance-mode) no sample is created or listed, and the boot check refuses an `<ENGINE>_EMBEDDED_SAMPLE` set to anything but `false`.
- With a choice of engines that leaves its engine out, under Admin, Engines or in `LIBREDB_ENABLED_PROVIDERS`, it is neither created nor listed.
- Otherwise only the exact value `false` turns it off.
- With the [Kubernetes access review](#kubernetes-access-review) on, a sample offered to any role but admin is off unless its switch is exactly `true`.

The server decides each sample's switch, path and admission once at boot, so a change to these variables takes effect at the next restart.
The launcher resolves a relative `_EMBEDDED_SAMPLE_PATH` against the directory it was run from.

### A sample that could not be created

A sample that cannot be created is logged once as the warning `Embedded sample unavailable`, with its reason and its target path, and boot continues.
`GET /api/connections/managed` lists it in `unavailableSamples`, for the roles it is offered to, with a reason and a sentence that names no path, and the sidebar shows it as an Unavailable row whose title is the sentence.
It is never a connection: no picker, route or MCP tool reaches it.
A restart retries the copy; a sample whose file exists is never copied again.

| Reason | What happened, and what to do |
|--------|--------------------------------|
| `asset-missing`, `asset-unreadable`, `digest-mismatch` | The package's artifact lacks the file, holds a link there, cannot be read or holds other bytes. Reinstall Studio, or rebuild its payload, so the bundled providers directory is the one the release ships |
| `copy-failed` | The data directory could not take the copy; the sentence names the code, such as `EACCES`, `EROFS` or `ENOSPC`. Fix access or space and restart |
| `copy-defect` | The copy met an error it does not know, a defect in Studio; the server log shows it as an unhandled rejection. Report it with that log |
| `target-unreadable` | The path could not be checked (`EACCES`, `ENOTDIR`, `ELOOP`): correct the `_PATH` override or the data directory and restart |
| `target-reserved` | The path names Studio's SQLite or LibreDB store file, a file its engine keeps beside it or the bootstrap credentials file, in any letter case or Unicode normalization form. Point it elsewhere |
| `target-conflict` | The path is another sample's, or differs from it only in letter case or Unicode normalization form, which name one file on macOS or Windows. Give each sample its own |
| `target-lost` | The file was in place and a later request could not find or check it. Restore access, or restart to copy it again |
| `provider-refused` | The provider package of an engine `distribution/sample-order.json` lists was refused at boot, shown to admins only as `Sample (<engine id>)` with the refusal codes. Find the refusal in the server log, correct or reinstall the package and restart |

## Error Handling

A problem in the seed file fails the whole file, so a file read in part never lists a subset that looks complete: `GET /api/connections/managed` answers 500 with `reason: "seed-config-unreadable"`, logs the details on the server, and the Seed sources card shows the error with its code.
The checks across the file, a repeated id and a `readOnly` or agent credential on an unmanaged connection, run once every connection's own fields are valid, so a field error in one connection can hide them until it is fixed; a connection refused only by its engine's rules does not.
Two problems skip a single connection instead, and discovered connections are always validated one by one.

| What | Effect |
|------|--------|
| File missing | No seed connections; Empty at the default path, Not found at a named one |
| File unreadable, a directory say | The whole file fails, code `unreadable` |
| Invalid YAML or JSON | The whole file fails, code `unparseable`; a YAML error names its code and line, never a value |
| `TAG_RESOLVE_FAILED at line L, column C` | A value YAML reads as a tag, one that starts with `!` or carries a tag such as `!!int`: quote it. Code `unparseable` |
| Any field the schema refuses, including `version` other than `"1"` | The whole file fails, code `invalid`; the message names the fields, never a value |
| A repeated id | The whole file fails, naming the id, such as `connections.1.id: Connection id "pg" is declared more than once` |
| A type shaped as a type id that no provider serves | That connection is listed unavailable and opened by no route ([details](#a-connection-whose-type-this-studio-has-no-provider-for)) |
| An undefined `${ENV_VAR}` | That connection is skipped, and the card names the variable |
| A `${vault:...}` that cannot be read | The connection fails when it is opened; listing and other connections are unaffected |
| A role that does not admit the caller | Not listed; opening it answers 403, or 404 under governance or the access review |
| A discovered service or database that cannot be mapped | Skipped with its reason in the discovery card; the others are listed |

## Troubleshooting

### Connections don't appear after login

1. Read the Seed sources card on the admin Overview: it shows the file's state, its path and any error or skip.
2. A file that is not found logs `Seed config file not found` once per path, so a long-running server may not show it among recent lines.
3. A skipped connection names the `${ENV_VAR}` it lacks; set it in Studio's environment.
4. Check the connection's `roles` against the user's role, remembering that an admin sees only `admin` and `*` connections.
5. A `${vault:...}` reference never hides a connection; opening it fails with the Vault error.
   Check `VAULT_ADDR`, the KV v2 shape of the path and the token's read policy.

### A connection shows Unavailable

Its type names no provider this Studio has: the engine of a newer Studio, one not installed here, or a typo.
Hover the marker, or read the Seed sources card, for the type; correct it, or run a Studio with that provider.
A connection marked Not in use is of an engine this server has and does not use; an administrator adds it under Admin, Engines, or in `LIBREDB_ENABLED_PROVIDERS` where that is set, and restarts Studio.
A built-in sample shows Unavailable for the reasons [above](#a-sample-that-could-not-be-created).

### Credentials not updating after config change

A managed connection picks up a change after `SEED_CACHE_TTL_MS`, or after `VAULT_CACHE_TTL_MS` for a Vault value.
An unmanaged copy opens with the file's values after the same wait, but the fields it shows stay as copied, except `agentColumnValues`, and the agent does not answer questions about a copy whose fields no longer reach the seed's database.
To bring a copy up to date with browser storage, remove it from the browser's `libredb_connections` storage key and its id from `libredb_dismissed_seeds`, then reload, because deleting it in the sidebar only dismisses it.
With server storage the next load restores both from the server, so edit the copy's fields to match the file instead, or, with `ALLOW_CUSTOM_CONNECTIONS` off and Edit hidden, delete the copy and undo its dismissal as below.
A deleted unmanaged seed that does not come back is in `libredb_dismissed_seeds`: with browser storage, remove its id there and reload.
With server storage the next load restores that list from the server too, so replace it with `PUT /api/storage/dismissed_seeds` and a body of `{"data": [...]}` holding only the ids to keep, sent from the signed-in browser, then reload.

### Discovered CapRover databases don't appear

1. Sign in as an admin: discovered connections are never listed for the standard user.
2. Read the discovery card on the admin Overview; there is none while `SEED_DISCOVERY_PATH` is unset.
3. `waiting`: the export does not exist yet.
   Check that the `-discovery` app runs on the same node as Studio.
   If its log says `refusing to start: /app/discovery is owned by uid 0`, it was started through the image entrypoint: set `entrypoint:` as in [the exporter](#the-exporter).
4. `socket_unavailable`: the exporter must run as root with `/var/run/docker.sock` mounted.
5. `swarm_unavailable`: the exporter runs on a worker node; pin both apps to one manager node.
6. `network_not_found`: no network is named exactly `DISCOVERY_NETWORK`; CapRover's is `captain-overlay-network`.
7. `invalid_export`: Studio refused the file, and the message says why.
   Check that `SEED_DISCOVERY_PATH` is the exporter's `DISCOVERY_OUTPUT`, that `DISCOVERY_FILE_UID` is the user Studio runs as, and that both run one image version.
8. `api_version`: the Docker on the manager does not serve Engine API v1.44.
   `docker_error`: the message is the daemon's own.
   `limit_exceeded`: more than 500 services, an export over 2 MiB or a Docker answer over 16 MiB, and the services past the cut are missing.
9. `stale`: the exporter stopped writing, or its scans have failed for longer than `SEED_DISCOVERY_MAX_AGE_MS`; its log says why.
10. A skipped database carries its reason; an app in `DISCOVERY_EXCLUDE` is skipped as "listed in Apps to skip", and an image no engine declares is not listed at all: add it to the seed file.

### Discovered Kubernetes databases don't appear

1. With the access review off, sign in as an admin; with it on, as a person `kubectl auth can-i get secret/<secret name> -n <namespace> --as <user>` allows.
2. Read the Kubernetes discovery card on the admin Overview; there is none while `SEED_KUBERNETES_DISCOVERY_PATH` is unset.
3. `waiting`: check that Studio mounts the export Secret where `SEED_KUBERNETES_DISCOVERY_PATH` points, and that the exporter logs `scan ok`.
4. `stale`: the exporter stopped, or logs `write failed`, such as for an export Secret that does not exist or a Role without `update` on it.
5. A namespace with `forbidden` lacks the exporter's `list` right, with `crd_missing` lacks the kind's operator, and with `limit_exceeded` holds too many or too large resources; `service_forbidden` on every row means the Role lacks `get` on Services.
6. A skipped database carries its reason: a Secret that does not exist, cannot be read or does not belong to its resource, a missing key, an id the seed file already uses, or an engine that is on the server and not in use.
