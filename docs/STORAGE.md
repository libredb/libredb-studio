# Storage

Studio keeps each person's connections, saved queries, history and settings in one of these places, chosen with `STORAGE_PROVIDER`:

- `local` (the default): the browser's `localStorage`, with nothing on the server.
- `sqlite`: a database file on the server.
- `libredb`: a [LibreDB](https://github.com/libredb/libredb-database) database file on the server.
- `postgres`: a PostgreSQL database.

The server's own default is `local`; the npx, Homebrew, Linux package, snap, Windows and desktop launchers and the compose files use `sqlite` when you set nothing.
The mode is read at runtime, so one image serves every mode.
The browser learns the mode from `GET /api/storage/config`, which answers `{"provider":"sqlite","serverMode":true}` and needs no session.
Every storage variable is documented with an example in [.env.example](../.env.example); this guide says how to run each mode and what the operator decides.

## Contents

- [Which mode to use](#which-mode-to-use)
- [Local mode](#local-mode)
- [SQLite](#sqlite)
- [LibreDB](#libredb)
- [PostgreSQL](#postgresql)
- [Manual Table Creation](#manual-table-creation)
- [Moving from local to server storage](#moving-from-local-to-server-storage)
- [Accounts](#accounts)
- [Whose rows a session reads](#whose-rows-a-session-reads)
- [The browser copy](#the-browser-copy)
- [Connections whose type this Studio has no provider for](#connections-whose-type-this-studio-has-no-provider-for)
- [Saved queries whose type this Studio has no provider for](#saved-queries-whose-type-this-studio-has-no-provider-for)
- [Credential Encryption at Rest](#credential-encryption-at-rest)
- [Troubleshooting](#troubleshooting)

## Which mode to use

| Mode | For | Kept in | Separate workspace per person |
|------|-----|---------|-------------------------------|
| `local` | One person, a quick start | The browser profile | No |
| `sqlite` | One server, a small team | A file on the server | Yes |
| `libredb` | One server, a small team | A file on the server, and all of it in memory | Yes |
| `postgres` | Several replicas, production | A PostgreSQL database | Yes |

In `local` mode everyone who signs in on the same browser profile sees, and can open, the connections saved there.
A server store files every row under the signed-in user, so each person has a private workspace that follows them across browsers.
For a team, pair a server store with single sign-on ([OIDC.md](OIDC.md)) so every person has their own login and the audit trail names them.

## Local mode

With `STORAGE_PROVIDER=local` there is nothing else to configure: start Studio and the data lives in the browser.
It survives a reload, and is lost when the browser storage is cleared or the person moves to another browser or device.

## SQLite

```bash
STORAGE_PROVIDER=sqlite
STORAGE_SQLITE_PATH=/var/lib/libredb/storage.db   # optional, default ./data/libredb-storage.db
```

When it opens the store, Studio creates the directory and the file, turns on WAL mode, turns foreign keys on and checks that they are on, and creates the tables ([Manual Table Creation](#manual-table-creation)).
It opens the store at every start, before the provider packages are read, unless the provider installer is off and `LIBREDB_ENABLED_PROVIDERS` or `GOVERNANCE_SOURCE` is set.
There it opens it to read the stored settings, or at the first storage request where those are not used ([The settings tables](#the-settings-tables)).
The directory must be writable by the Studio process.

In a container, put the file on a volume, or it is lost when the container is replaced:

```yaml
services:
  app:
    image: ghcr.io/libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    mem_limit: 1g
    environment:
      - STORAGE_PROVIDER=sqlite
      - STORAGE_SQLITE_PATH=/app/data/libredb-storage.db
    volumes:
      - storage-data:/app/data

volumes:
  storage-data:
```

The same directory holds `auth-bootstrap.json` when Studio generates `JWT_SECRET` itself, which matters for backups ([What this does not protect](#what-this-does-not-protect)).

## LibreDB

```bash
STORAGE_PROVIDER=libredb
STORAGE_LIBREDB_PATH=/var/lib/libredb/storage.libredb   # optional, default libredb-storage.libredb in the directory of STORAGE_SQLITE_PATH
```

When it opens the store, Studio creates the directory and the file; there are no tables to create.
It opens the store at every start, before the provider packages are read, unless the provider installer is off and `LIBREDB_ENABLED_PROVIDERS` or `GOVERNANCE_SOURCE` is set.
There it opens it to read the stored settings, or at the first storage request where those are not used ([The settings tables](#the-settings-tables)).
The directory must be writable by the Studio process.
In a container, put it on a volume as for [SQLite](#sqlite).
The generated `auth-bootstrap.json` and the sample databases stay in the directory of `STORAGE_SQLITE_PATH`, wherever the store is.

LibreDB keeps the whole store in memory and its file is a log, which decides what to expect:

- **One process at a time has the store open.**
  Studio holds the lock file `<store file>.lock` until it stops, so a second Studio on the same file answers every request that needs the store with an error, and uses the store from the first request after the other one stopped.
  For more than one replica use `postgres`; the Helm chart refuses to render more than one with `libredb`.
- **A Studio that was killed leaves its lock file.**
  The next start takes it over on the same machine, and so does a container that is started again, by Docker or in its pod, also after the machine or the node went down.
  Where it cannot tell whether the killed one still runs, the store stays closed until you make sure that it does not and delete the lock file ([Troubleshooting](#libredb-the-store-is-open-in-another-process)): in a container or pod that replaced the killed one, on a machine whose host name has changed since, and on macOS or Windows when another program has got the process number of the killed one.
- **A value that was replaced or deleted stays in the file until Studio rewrites it.**
  That happens within the save that finds the file larger than twice what it held after the last rewrite and 4 MiB more, and at the end of a re-seal.
  It writes `<store file>.libredb-compact` beside the store and puts it in its place, so the volume needs room for both.
  When that fails, the log says so, the store keeps its old file and no save is lost.
- **The server needs memory for the whole store.**
  A store of 100 MB took 86 MiB more than the same data in SQLite, and 186 MiB more for a moment while it was opened (measured on 2026-12-26 on Linux), so give a container with a large store a higher memory limit.

To back up the store, copy the file; Studio may keep running, and a copy taken during a save opens as the store was before that save.
Leave the lock file out of the backup.
To restore it, stop Studio and put the copy in the place of the store file.

Each table under [Manual Table Creation](#manual-table-creation) is a collection of documents here, one for each row, with the columns as its members.
A document's key is the table's name, a colon and the row's primary key, which is written as a JSON list where the key has two columns.
LibreDB's command line tool reads them, also while Studio runs, and changes one only while no Studio has the store open:

```bash
npx @libredb/libredb inspect /var/lib/libredb/storage.libredb
npx @libredb/libredb get /var/lib/libredb/storage.libredb 'user_storage:["ada@example.com","connections"]'
npx @libredb/libredb delete /var/lib/libredb/storage.libredb storage_meta:credential_envelope
```

Where this guide gives a `DELETE` statement for one row of a table, the last command is its equivalent.
A Studio that is older than this storage does not know the value `libredb` and keeps the data in the browser, as with `local`; it leaves the store file as it is.

## PostgreSQL

```bash
STORAGE_PROVIDER=postgres
STORAGE_POSTGRES_URL=postgresql://libredb:secret@db.example.com:5432/libredb?sslmode=require
```

`STORAGE_POSTGRES_URL` has no default: without it the first storage request fails with `STORAGE_POSTGRES_URL is required when STORAGE_PROVIDER=postgres`.
The database must exist; Studio creates the tables in it when it opens the store, with `CREATE TABLE IF NOT EXISTS` on every start.
It opens the store at every start, before the provider packages are read, unless the provider installer is off and `LIBREDB_ENABLED_PROVIDERS` or `GOVERNANCE_SOURCE` is set.
There it opens it to read the stored settings, or at the first storage request where those are not used ([The settings tables](#the-settings-tables)).
Studio keeps a pool of up to five connections for each of its parts that opens the store, so one server can hold more than five.
A pooled connection the server drops while idle costs one log line and is opened again at the next request.

Studio alone decides the TLS of this connection from the URL's `sslmode`, `sslrootcert`, `sslcert` and `sslkey`, and removes them before the driver reads the URL:

| `sslmode` | TLS | Certificate and host name | Trust |
|---|---|---|---|
| `disable` | No | Not checked | None |
| `require`, `verify-ca`, `verify-full` | Required | Both checked | The runtime's roots plus `NODE_EXTRA_CA_CERTS`, or only the `sslrootcert` file when the URL names one |
| `verify-system` | Required | Both checked | The runtime's roots plus `NODE_EXTRA_CA_CERTS`; `sslrootcert` is refused |
| `no-verify` | Required | Not checked | None |
| not set | None for a local host, required for any other | Not checked | None |

Studio sets the driver's `ssl` and `sslnegotiation` options itself, so the driver reads neither `PGSSLMODE` nor `PGSSLNEGOTIATION`.
A local host is `localhost`, an IPv4 address that starts with `127.`, `::1`, Docker's host names such as `host.docker.internal`, or a unix socket.
A host name that starts with `127.`, such as `127.db.example.com`, and a short form such as `127.1` are not local hosts.
`sslcert` and `sslkey` name a client certificate and its key, and go together.
Studio reads the URL as URL parsing does, dropping leading and trailing blanks and every tab and line break, so a value read from a file with a trailing line break reads as written.

Studio refuses to start on any other TLS setting in the URL, and names the variable and the fix.
That covers `sslmode=allow`, `sslmode=prefer`, a value in another letter case, the `ssl` key, any other key starting with `ssl` in any letter case, `uselibpqcompat` and `requiressl` in any letter case, one of the four keys given twice, a file key without `sslmode`, `sslcert` without `sslkey` or the reverse, `sslrootcert` with `disable`, `no-verify` or `verify-system`, `sslcert` with `disable`, an empty file value, and a file that cannot be read, holds no PEM certificate or key, holds a certificate under the legacy `X509 CERTIFICATE` label, or leaves a certificate block unclosed.
A URL of only blanks and line breaks, or one the driver cannot parse, stops the boot too.
So does a URL that would end in a blank or control character once Studio takes the four keys out, since URL parsing drops what ends a string.
Studio reads no `PGHOST`, so a URL that names no host stops the boot, as does one that starts with neither a scheme such as `postgresql://` nor `/`, or one that holds only the four keys.
A unix socket directory in `host=`, such as `?host=/var/run/postgresql`, names a host, and so does a string that starts with `/`, such as `/var/run/postgresql studio`, which the driver reads as a socket directory and a database, with no keys.
Studio sets the pool's `max`, `idleTimeoutMillis` and `connectionTimeoutMillis` itself, so a URL that sets one of them as a query key stops the boot, and every other key reaches the driver as written.
A connection that is not made within 30 seconds is given up, and so is a request that waits that long for a free one.

The driver fills what the URL leaves out from its own variables: the user from `PGUSER`, or else the operating system user (`USER`, or `USERNAME` on Windows), the password from `PGPASSWORD` or from the file `PGPASSFILE` names (`~/.pgpass` without it), the database from `PGDATABASE` or else the user's name, and the port from `PGPORT`.
It takes the backslash escapes out of that file's fields, unless `PGPASS_NO_DEESCAPE` is set, to any value.
It sends `PGOPTIONS` and `PGREPLICATION` when the URL gives `options` or `replication` no value, and names the connections after `PGAPPNAME` when the URL gives `application_name` no value.
A part the URL gives a value is never read from a variable, and an empty value counts as none.

A compose file with its own database.
Its password is `STORAGE_POSTGRES_PASSWORD` in `.env`, in letters and digits only, because it is also part of the URL (`openssl rand -hex 24` makes one):

```yaml
services:
  app:
    image: ghcr.io/libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    mem_limit: 1g
    environment:
      - STORAGE_PROVIDER=postgres
      - STORAGE_POSTGRES_URL=postgresql://libredb:${STORAGE_POSTGRES_PASSWORD}@db:5432/libredb?sslmode=disable
    depends_on:
      db:
        condition: service_healthy

  db:
    image: postgres:18
    environment:
      - POSTGRES_DB=libredb
      - POSTGRES_USER=libredb
      - POSTGRES_PASSWORD=${STORAGE_POSTGRES_PASSWORD:?set STORAGE_POSTGRES_PASSWORD in .env}
    volumes:
      # PostgreSQL 18 images keep their data under /var/lib/postgresql.
      - pgdata:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U libredb"]
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  pgdata:
```

### A role of its own

Use the role in `STORAGE_POSTGRES_URL` for the store and for nothing else.
The tables hold Studio's accounts, so whoever may write them decides who is an administrator.
Database connections that people use in Studio sign in as another role, which has no rights on these tables.
That role is not a superuser, because a superuser reaches every table of its server.

On a server that also holds other data, give the store a database that its role owns:

```sql
CREATE ROLE libredb_app LOGIN PASSWORD '<a password used nowhere else>';
CREATE DATABASE libredb OWNER libredb_app;
```

The user that the `postgres` image creates is a superuser, so keep such a container for the store alone.

### Required privileges

The role in `STORAGE_POSTGRES_URL` needs:

| Privilege | Why |
|-----------|-----|
| `CREATE` on the schema | Every start runs `CREATE TABLE IF NOT EXISTS`, and PostgreSQL checks this privilege even when the table exists; the re-seal also creates its backup tables with it |
| `REFERENCES` on `accounts` | The foreign keys of the passkey tables, only while Studio creates those tables itself |
| `SELECT`, `INSERT`, `UPDATE`, `DELETE` on the twelve tables | Reading and writing them; `UPDATE` also covers the `LOCK TABLE ... IN EXCLUSIVE MODE` Studio takes while it applies a provider set, saves settings, writes an owner claim or re-seals the store |

A role that owns the tables it created has the data privileges already.
A role that does not own the schema needs `CREATE` granted on it, since a default `public` schema of PostgreSQL 15 or later grants other roles none.
A missing `CREATE` or `REFERENCES` fails every request that needs the store with an error that names the privileges and the manual DDL.

When a DBA creates the tables ([Manual Table Creation](#manual-table-creation)), the role needs no `REFERENCES`, and still needs `CREATE` on the schema:

```sql
GRANT CREATE ON SCHEMA public TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  storage_meta, user_storage, accounts,
  passkey_users, passkey_credentials, passkey_spent_challenges,
  provider_set_versions, provider_set_plans, provider_replicas,
  storage_owner_claims,
  settings_versions, settings_secrets
TO libredb_app;
```

Studio creates an index only when it is missing, because PostgreSQL checks table ownership before it honours `IF NOT EXISTS` on `CREATE INDEX`; so the DBA creates the indexes in the DDL together with the tables.

### A named schema (`STORAGE_POSTGRES_SCHEMA`)

Unset, the statements name the tables without a schema, and they land where the connection's `search_path` puts them, usually `public`.
Set `STORAGE_POSTGRES_SCHEMA=studio` to keep every table, foreign key, index and existence check in that schema.

Studio never creates the schema.
Create it owned by the role Studio connects as, and that role then needs no other privilege on the database:

```sql
CREATE SCHEMA studio AUTHORIZATION libredb_studio;
```

When the schema is missing, the first storage request fails with `schema studio does not exist: create it with CREATE SCHEMA studio AUTHORIZATION <role>`.
The value must match `^[a-z_][a-z0-9_]{0,62}$`; any other value stops the start.
The manual DDL below works in the schema once every table name in it, including those after `REFERENCES` and `ON`, is written as `studio.<name>`.

## Manual Table Creation

Studio creates every table it needs.
A [LibreDB](#libredb) store has collections in their place, under the same names, and needs none of this section's DDL.
An operator who keeps the schema under their own control, or runs Studio as a role that owns none of the tables, creates them first with the DDL below, which is exactly what Studio creates (`tests/unit/lib/storage/documented-schema.test.ts` holds this).
A store created this way holds no `created_by` row, and no `credential_envelope` row either, so run one re-sealing start on it ([Re-sealing the store](#re-sealing-the-store)) before setting `STORAGE_ENCRYPTION_REQUIRE_V2`.
It holds no first choice of engines either, so every engine is in use.

| Table | Holds |
|-------|-------|
| `storage_meta` | Facts about the store itself: `credential_envelope` records that version 1 credentials are retired ([Re-sealing the store](#re-sealing-the-store)), `created_by` names the Studio version that created the store, and `masking_policy` holds the deployment-wide display masking policy |
| `user_storage` | One row per user and collection, the collection as JSON; history keeps 500 entries, schema snapshots 50, the audit log 1000 |
| `accounts` | Local email and password accounts ([Accounts](#accounts)) |
| `passkey_users`, `passkey_credentials`, `passkey_spent_challenges` | Passkeys ([PASSKEYS.md](PASSKEYS.md)) |
| `provider_set_versions`, `provider_set_plans`, `provider_replicas` | The deployment's provider set ([The provider set tables](#the-provider-set-tables)) |
| `storage_owner_claims` | Whose the rows filed under an earlier key are ([The owner claims table](#the-owner-claims-table)) |
| `settings_versions`, `settings_secrets` | The deployment's settings ([The settings tables](#the-settings-tables)) |

Studio writes `created_by` once, together with the tables, because a store cannot be asked afterwards how old it is; a store that 2.9.0 or an older version created has no such row, and nothing reads it.

### SQLite tables

```sql
CREATE TABLE IF NOT EXISTS storage_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_storage (
  user_id    TEXT NOT NULL,
  collection TEXT NOT NULL,
  data       TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, collection)
);

PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS accounts (
  email         TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL,
  totp_secret   TEXT,
  totp_pending  TEXT,
  disabled      INTEGER NOT NULL DEFAULT 0,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- Every connection that deletes accounts must enforce foreign keys:
-- Studio's own do, the sqlite3 shell does not unless told.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS passkey_users (
  account_email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
  user_handle   TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS passkey_credentials (
  id              TEXT PRIMARY KEY,
  credential_id   TEXT NOT NULL UNIQUE,
  account_email   TEXT NOT NULL REFERENCES passkey_users(account_email) ON DELETE CASCADE,
  public_key      TEXT NOT NULL,
  sign_count      INTEGER NOT NULL,
  transports      TEXT NOT NULL,
  backup_eligible INTEGER NOT NULL,
  backup_state    INTEGER NOT NULL,
  rp_id           TEXT NOT NULL,
  name            TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_used_at    TEXT
);
CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email);
CREATE TABLE IF NOT EXISTS passkey_spent_challenges (
  challenge_hash TEXT PRIMARY KEY,
  expires_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at);

CREATE TABLE IF NOT EXISTS provider_set_versions (
  version    INTEGER PRIMARY KEY,
  document   TEXT NOT NULL,
  digest     TEXT NOT NULL,
  author     TEXT NOT NULL,
  action     TEXT NOT NULL,
  subject    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_set_plans (
  id           TEXT PRIMARY KEY,
  base_version INTEGER NOT NULL,
  document     TEXT NOT NULL,
  digest       TEXT NOT NULL,
  action       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  report       TEXT NOT NULL,
  author       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_replicas (
  replica         TEXT PRIMARY KEY,
  running_version INTEGER,
  running_digest  TEXT,
  state           TEXT NOT NULL,
  detail          TEXT,
  booted_at       TEXT NOT NULL,
  seen_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_owner_claims (
  legacy_key     TEXT NOT NULL,
  issuer         TEXT NOT NULL,
  subject        TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  evidence       TEXT NOT NULL,
  state          TEXT NOT NULL,
  blocked_reason TEXT,
  offered_at     TEXT NOT NULL,
  decided_at     TEXT,
  decided_by     TEXT,
  PRIMARY KEY (legacy_key, subject)
);
CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved';
CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved';

CREATE TABLE IF NOT EXISTS settings_versions (
  version    INTEGER PRIMARY KEY,
  document   TEXT NOT NULL,
  signature  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings_secrets (
  name       TEXT PRIMARY KEY,
  sealed     TEXT NOT NULL
);
```

### PostgreSQL tables

Create these before an image with passkey sign-in starts.

```sql
CREATE TABLE IF NOT EXISTS storage_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_storage (
  user_id    TEXT NOT NULL,
  collection TEXT NOT NULL,
  data       TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, collection)
);

CREATE TABLE IF NOT EXISTS accounts (
  email         TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL,
  totp_secret   TEXT,
  totp_pending  TEXT,
  disabled      INTEGER NOT NULL DEFAULT 0,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passkey_users (
  account_email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
  user_handle   TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS passkey_credentials (
  id              TEXT PRIMARY KEY,
  credential_id   TEXT NOT NULL UNIQUE,
  account_email   TEXT NOT NULL REFERENCES passkey_users(account_email) ON DELETE CASCADE,
  public_key      TEXT NOT NULL,
  sign_count      BIGINT NOT NULL,
  transports      TEXT NOT NULL,
  backup_eligible INTEGER NOT NULL,
  backup_state    INTEGER NOT NULL,
  rp_id           TEXT NOT NULL,
  name            TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_used_at    TEXT
);
CREATE INDEX IF NOT EXISTS passkey_credentials_account ON passkey_credentials (account_email);
CREATE TABLE IF NOT EXISTS passkey_spent_challenges (
  challenge_hash TEXT PRIMARY KEY,
  expires_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS passkey_spent_challenges_expiry ON passkey_spent_challenges (expires_at);

CREATE TABLE IF NOT EXISTS provider_set_versions (
  version    INTEGER PRIMARY KEY,
  document   TEXT NOT NULL,
  digest     TEXT NOT NULL,
  author     TEXT NOT NULL,
  action     TEXT NOT NULL,
  subject    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_set_plans (
  id           TEXT PRIMARY KEY,
  base_version INTEGER NOT NULL,
  document     TEXT NOT NULL,
  digest       TEXT NOT NULL,
  action       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  report       TEXT NOT NULL,
  author       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_replicas (
  replica         TEXT PRIMARY KEY,
  running_version INTEGER,
  running_digest  TEXT,
  state           TEXT NOT NULL,
  detail          TEXT,
  booted_at       TEXT NOT NULL,
  seen_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_owner_claims (
  legacy_key     TEXT NOT NULL,
  issuer         TEXT NOT NULL,
  subject        TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  evidence       TEXT NOT NULL,
  state          TEXT NOT NULL,
  blocked_reason TEXT,
  offered_at     TEXT NOT NULL,
  decided_at     TEXT,
  decided_by     TEXT,
  PRIMARY KEY (legacy_key, subject)
);
CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_key ON storage_owner_claims (legacy_key) WHERE state = 'moved';
CREATE UNIQUE INDEX IF NOT EXISTS storage_owner_claims_moved_subject ON storage_owner_claims (subject) WHERE state = 'moved';

CREATE TABLE IF NOT EXISTS settings_versions (
  version    INTEGER PRIMARY KEY,
  document   TEXT NOT NULL,
  signature  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings_secrets (
  name       TEXT PRIMARY KEY,
  sealed     TEXT NOT NULL
);
```

Timestamps outside `storage_meta` and `user_storage` are ISO-8601 text on both engines, so rows copy between them unchanged.

### The provider set tables

The provider set is the list of provider packages the whole deployment installs from the npm registry ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)) and which engines are in use ([PROVIDER_HOST.md](PROVIDER_HOST.md#choosing-the-engines)), both decided under Admin, Engines.
Every server store creates the tables; local mode has no server store, so nothing can be installed or chosen there.

- `provider_set_versions` only grows: each apply and each saved choice writes the version above the highest, and the highest is the one the deployment wants.
  In a store a start creates from nothing, version 1 is the list a new server begins with ([PROVIDER_HOST.md](PROVIDER_HOST.md#the-engines-a-new-server-begins-with)), written in the transaction that creates the tables.
- `provider_set_plans` holds candidate sets not yet applied; expired plans are deleted as new ones are written.
- `provider_replicas` holds one row per server process whose start asked the store, by host name, with what it runs and its state; rows not seen for a day are deleted.

The boot trusts these rows for nothing beyond the names and versions: it reads each document again, refuses a row whose digest is not its document's, and verifies every package as it verifies a set from Helm values.
A Studio of 2.9.0 or older with the installer on refuses a version that holds a choice and serves the packages it ships; with the installer off it does not read these tables.
A downgrade leaves the rows in place, and the next upgrade follows the newest version again.

### The settings tables

The two tables hold settings of the whole deployment.
Every server store creates them.
An administrator writes them on Admin, Settings, or through `POST /api/admin/settings` ([API_DOCS.md](API_DOCS.md#saving-settings)).
The rows of `GET /api/admin/settings` that have a `control` can be saved.
On the page, **Use default** empties a field, and saving its card removes the stored value.
A variable set in the environment always wins over a stored value.
`POST /api/admin/settings/copy` stores what a variable holds, so that its line can be deleted afterwards ([API_DOCS.md](API_DOCS.md#copying-settings-from-the-environment)).

- `settings_versions` holds one row per saved version: the settings as a JSON document, and Studio's signature over exactly that text.
  Versions start at 1 and only grow: each save writes the version above the highest and deletes none, and the highest is the one that counts.
  So every version is kept, about 2 kB each, and an administrator can go back to one, from the newest 20 under **History** on the page or to any by its number over HTTP ([API_DOCS.md](API_DOCS.md#going-back-to-an-earlier-version)), which writes its values as a new version.
  That works only while the key that signed it is in use: after `STORAGE_ENCRYPTION_KEY` changed, or `JWT_SECRET` where that is not set, no earlier version can be used.
- `settings_secrets` holds the current sealed value of each secret setting, by the setting's name.
  Replacing a secret overwrites its row and removing it deletes the row, so no version holds a secret.
  Each value opens only for its name and destination ([Where a sealed value opens](#where-a-sealed-value-opens)).
  A decision about a record that is not in force also deletes every row the new version does not name, those too long to be read included.
  Nothing else removes a row here, so whoever deletes versions with SQL leaves the sealed values in place.

The signature's key is derived from the same `STORAGE_ENCRYPTION_KEY` or `JWT_SECRET` as the key that seals credentials ([The key](#the-key)).
Studio refuses a document that was not signed with its key, so a row edited with SQL is not used, and neither is a row signed under another key.
A Studio that is running keeps the values it had in force, also when it finds the newest versions deleted.
A Studio that starts on a refused row uses none of the stored values, and a download and an upload answer 503 until the row is genuine again or an administrator decides about the record, unless `OBJECT_DOWNLOAD_MAX_BYTES` and `OBJECT_UPLOAD_MAX_BYTES` are in the environment.
Studio reads no document or signature longer than 1 MiB, and no sealed values longer than that together, so a longer document is refused too.

Studio reads the tables in one check when work begins, such as a request or an agent run, at most every 5 seconds, and nothing polls them.
So a change reaches another replica with its first request more than 5 seconds after its last check, or with the next request when that check failed.
A request waits at most 2 seconds for this check; while the store does not answer, requests stop waiting for it and the values read last stay in force.
Until the store has answered once since the start, Studio does not know what is stored: a download and an upload answer 503, unless both file limits are in the environment.
The agent, MCP, and AI on users' own connections are off in the same way unless their settings are in the environment ([AGENT.md](AGENT.md), [MCP.md](MCP.md)).
A rate limit that is not known has its default, so it stops no route.
A rate limit's window that is already running keeps its end; a limit above what is already counted, or 0, lets people in at once.

Servers that share a store need clocks that agree.
After an administrator has decided about a refused record on one server, another one that still runs can refuse the new version while its own clock is ahead, and the decision has to be made there again.

`LIBREDB_STORED_SETTINGS=false` is the way back to the environment alone when Admin, Settings or the store cannot help.
Studio then does not read the tables, and the stored values are used again once the variable is gone.
Stored settings are also not used under governance ([GOVERNANCE.md](GOVERNANCE.md#what-governance-mode-switches-off)).

The highest version Studio writes is 2147483647, and no save can follow it.
Studio never gets there by itself, so such a row was written outside Studio.
Delete it, with the table name schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set, and the version below it is the highest again:

```sql
DELETE FROM settings_versions WHERE version >= 2147483647;
```

In a `libredb` store the row is `settings_versions:2147483647`, which [LibreDB's command line tool](#libredb) deletes while Studio is stopped.

An older Studio does not read these tables, so a downgrade leaves the rows in place and the next upgrade finds them again.

### The owner claims table

`storage_owner_claims` records which provider subject the rows filed under an earlier owner key belong to ([Rows filed under an earlier key](#rows-filed-under-an-earlier-key)).
It is written only with OIDC sign-in and no governance.
Its `state` is `pending`, `blocked`, `moved` or `refused`, and the two unique indexes hold that one key moves to at most one subject and one subject receives at most one key.

Do not move rows by hand with `UPDATE user_storage SET user_id = ...`: a sealed credential opens only under the owner it was sealed for ([Where a sealed value opens](#where-a-sealed-value-opens)), so the moved connections lose their passwords.

## Moving from local to server storage

Set `STORAGE_PROVIDER` and restart.
At each person's first sign-in in a browser that holds local-mode data, Studio reads the account's server data first and then adds what only the browser holds.
Nothing the server holds is changed or removed: an entry both sides have keeps the server's version, and so does a single setting such as `active_connection_id` or `threshold_config`.
Display masking is a deployment-wide policy rather than a per-user collection: with a server store it lives in `storage_meta` (`masking_policy`) and is served to every signed-in user from `GET /api/masking-policy` (only administrators may write it via `PUT /api/masking-policy`).
On the first start after upgrading from an earlier release that kept per-user `masking_config` rows in `user_storage`, Studio adopts the row's patterns and role settings when exactly one admin row exists, and logs that it was adopted.
Masking stays on (`enabled: true`) even if the adopted row had it off, because the old toolbar toggle saved into that same row.
When several admin rows exist, Studio starts from `MASKING_POLICY_PATH` or the built-in defaults and logs a warning for review.
The old per-user `masking_config` rows are no longer read.
In `local` mode there is no server-side writable store, so the masking policy is read-only and comes from `MASKING_POLICY_PATH` (YAML or JSON, validated at boot) or the built-in defaults; a user's own on/off toggle preference stays in the browser (`libredb_masking_user_enabled`) and applies only when the policy enables masking and grants that role `canToggle`.
A connection copied from a seed the account dismissed is not added again.
The store is new, so the server begins with a few engines in use ([which ones, and when it does not](PROVIDER_HOST.md#the-engines-a-new-server-begins-with)).
A connection of another engine moves as well, its password sealed: it is marked Not in use, and opens once an administrator has added its engine under Admin, Engines and Studio has restarted.
A connection of an engine no package on the server has stays in that browser, and the others move.

Only the first account to sign in on that browser profile takes its local data.
Switching back to `local` does not bring the server data into the browser; the rows stay in the server store until you switch again.
No server store is copied into another either: after a change between `sqlite`, `libredb` and `postgres` the new store starts empty, with the accounts of the environment and the engines a new server begins with, and the old one keeps its rows.

### An upgrade that switched to SQLite

After 2.7.0 the npx and Windows launchers, the Homebrew and Linux package commands started directly, and the compose files use `sqlite` where no `STORAGE_PROVIDER` is set.
An installation of theirs that kept its data in the browser moves as described above, and these things change:

- The first account to sign in on a shared browser profile takes its connections, saved passwords included, so sign in as the person they belong to first.
- `ADMIN_PASSWORD`, `USER_PASSWORD` and the TOTP secrets are read at the first start with an empty store only ([Accounts](#accounts)).
  If the store already existed, for example from the Homebrew service, its passwords count: set `ADMIN_PASSWORD_RESET=true` for one start to apply yours.
- Keep `JWT_SECRET` the same between starts, or set `STORAGE_ENCRYPTION_KEY`: a new one makes the stored passwords unreadable ([Rotating a key](#rotating-a-key-invalidates-stored-credentials)).
- Unless a seed file or discovery is set, the server begins with a few engines in use, and a connection of another one is marked Not in use: add its engine under Admin, Engines and restart Studio.
- The data directory must be writable, or nobody can sign in.
- A `STORAGE_ENCRYPTION_KEY` of fewer than 32 characters stops the start.

`STORAGE_PROVIDER=local` keeps everything as it was.

## Accounts

With a server store, every `STORAGE_PROVIDER` but `local`, local email and password accounts live in the `accounts` table.
With `local` there is no server database, so `ADMIN_PASSWORD` and the optional `USER_PASSWORD` are read at every sign-in.
With `NEXT_PUBLIC_AUTH_PROVIDER=oidc` the table is neither read nor written: the identity provider is the only source of identities and roles.

At the first start with an empty table, `ADMIN_EMAIL` and `ADMIN_PASSWORD` (and `USER_EMAIL` and `USER_PASSWORD` when that password is set) are copied in, and then left alone.
Passwords are stored as scrypt with N=16384, r=8, p=1, a 16-byte salt and a 32-byte key, and a hash with other parameters is rewritten at the next successful sign-in.
TOTP secrets set in the environment are copied onto the seeded rows; after that each account enrols on its own, and the secrets are sealed with the same key as connection passwords ([MFA.md](MFA.md#when-accounts-live-in-the-server-store)).

Further accounts are created under **Admin, Accounts**.

- Disabling an account stops its sign-in and keeps its rows, so enabling it again restores its connections.
- Deleting an account deletes its `user_storage` rows in the same transaction, so a later account with the same email starts empty.
  Its passkeys go with it; a delete made outside Studio in the `sqlite3` shell must run `PRAGMA foreign_keys = ON` first, and one with LibreDB's command line tool takes the account's row alone.
  If a delete left passkeys behind, creating an account under that email removes them and logs a warning.
- The last enabled admin cannot be disabled, demoted or deleted, and the store decides this inside the write, so two requests at once cannot each remove one of the last two admins.

A session follows its account: it ends at its next request when the account is disabled, deleted, demoted or promoted, has its password reset by an admin, or has a passkey removed.
An admin who changes their own role or password keeps the session that made the change, and so does anyone who removes their own passkey.
MCP tokens of a stored account stop working the same way.
Removing passkeys and resetting a password are described in [PASSKEYS.md](PASSKEYS.md#admin-actions-and-recovery).

Once the table has rows, changing `ADMIN_PASSWORD` no longer changes the admin's password, and every start logs a warning when the two differ or `ADMIN_EMAIL` has no row.
To apply the environment again, for a rotated secret or an admin locked out, set `ADMIN_PASSWORD_RESET=true` and restart: `ADMIN_EMAIL` becomes an enabled admin with `ADMIN_PASSWORD`, `ADMIN_TOTP_SECRET` as its second factor or none, no passkeys, and its older sessions ended.
Remove the variable afterwards, because every start applies it again while it is set.

## Whose rows a session reads

Every row of `user_storage` carries the owner key of the person it belongs to, taken from the verified session and never from the request.

| Sign-in | Owner key |
|---------|-----------|
| Local accounts | The account's email |
| OIDC, OpenShift, or governance | `sub:` followed by the identity provider's subject |

### OIDC Users

With `NEXT_PUBLIC_AUTH_PROVIDER=oidc`, rows are filed under `sub:` and the provider's subject for the user ([OIDC.md](OIDC.md#session-identity)).
The email and username name the user on screen and in the audit trail, never their rows, so a changed email keeps the same rows and an email given to someone else opens none.

A subject is unique only within its issuer.
A session whose issuer is not `OIDC_ISSUER`, as a multi-tenant endpoint allows, signs in but gets no server storage: the storage routes answer 409 `STORAGE_OWNER_ISSUER`.
Set `OIDC_ISSUER` to the issuer the users' tokens carry.

The subject must stay the same for a user: where recreating the provider's client, or changing how it builds subjects, gives new subjects, every user is a new one with an empty workspace.
Native clients that sign in with an access token are filed under the same subject.
Such a request makes no offer for earlier rows ([Rows filed under an earlier key](#rows-filed-under-an-earlier-key)), so a user with earlier rows signs in on the web once before the client writes.

### Governance Mode

With `GOVERNANCE_SOURCE=postgres` ([GOVERNANCE.md](GOVERNANCE.md#sign-in)) rows are filed under `sub:` and the subject too, the key a control plane writes the user's grants under.
Rows a store filed under a username before governance was switched on stay where they are, and governance mode neither reads nor moves them.
A session without a subject is refused at sign-in.

### Rows filed under an earlier key

Studio 2.3.0 and earlier filed an OIDC user's rows under their email, username or bare subject, and a deployment that moved from local accounts has rows under emails.
Nothing in the store says which subject wrote them, so Studio serves them to nobody until it is decided whose they are.

At each sign-in Studio looks at the keys the ID token names and offers each that has rows, unless the user already has rows of their own:

| The key is the token's | Evidence | Moves at sign-in |
|---|---|---|
| `sub` | `subject` | Yes |
| `email`, marked verified | `verified-email` | With `STORAGE_LEGACY_OWNER_PROOF=verified-email` or `email` |
| `email`, with no `email_verified` | `email` | With `STORAGE_LEGACY_OWNER_PROOF=email` |
| `email`, marked unverified | `unverified-email` | No |
| `preferred_username` | `username` | No |

Nothing moves at sign-in when another user offered for the same key, or when the user has more than one open offer; an administrator decides those.
Set `STORAGE_LEGACY_OWNER_PROOF` only when the provider never gives an address to another person, and `email` only when it controls every address it sends.
Any other value stops the start, and so does setting it without OIDC sign-in, without a server store, or under governance.

While an offer is open and none of the user's has moved, the storage routes answer 409 `STORAGE_OWNER_PENDING` and read and write nothing, because a move never merges rows; the editor works on the browser copy alone ([While saved work waits for a decision](#while-saved-work-waits-for-a-decision)).

An administrator decides under **Admin, Storage owners** (`/api/admin/storage-owners`, [API_DOCS.md](API_DOCS.md)), shown only where earlier keys are decided.
It lists each key with what is saved under it, who offered for it, and what the evidence proves.
No decision can be undone, so each is confirmed first, and the evidence says what the token claimed, not who wrote the rows:

- **Approve** files the key's rows under one user who offered, and refuses every other offer for it.
- **Approve all uncontested** does that for each key only one user ever offered for, when that user waits for no other key.
- **Approve without the unreadable values** is for a move blocked because a credential does not open, such as after a key change: restore the key and approve again, or approve this way and have the user enter those credentials again.
- **Reject** ends one user's offer.
- **Delete** removes the rows of a key no open offer is on, after the key is typed.

A move refuses when the subject has rows of its own, and is blocked, moving nothing, when a connection cannot be sealed again for the new owner.
Each decision, and each move at sign-in, is a `storage_owner_claim` event in the audit trail.

To upgrade, stop every server of the earlier release first, since it keeps writing under the earlier keys.
Every OIDC user is signed out once and signs in again, which makes the offer.
Rows an earlier release writes under a key that already moved are offered to nobody: the list shows the key as `reappeared`, and the rows can only be deleted.
An earlier release finds no workspace for a user whose rows moved, so take a backup before you upgrade.

### Connections the server opens for their owner

While `LIBREDB_AI_ON_USER_CONNECTIONS` is on, the agent and MCP open a user's stored connection on the server as `own:<id>` ([AGENT.md](AGENT.md), [MCP.md](MCP.md#a-users-own-connections)).
The server reads the row of the owner key of the verified session, MCP token or run, so no one, an admin included, opens another user's connection.
A connection with a secret the server could not open is refused with a sentence that names the field; the owner enters it again in the connection dialog and saves.

## The browser copy

In every mode the browser keeps a copy of the workspace in `localStorage`, and the pages read that copy.
In server mode each change is sent to the server half a second after the last one, and the server's rows are pulled into the copy when a page loads.

### The browser copy belongs to the signed-in account

In server mode the copy is recorded as the signed-in account's, and every page that reads it checks the account first.

- The same account signing in again keeps the copy, sends the changes [recorded as unsent](#when-the-server-cannot-be-reached), then pulls.
  A copy that has never held the account's server data pulls first and sends only what it adds.
- A different account clears the copy first, open editor tabs and drafts included, and starts from its own server data.
- Signing out sends the pending changes while the session is still valid, ends the session, and then clears the copy.
  When the server store cannot be reached, or the session had already ended, the copy stays for that account with the unsent changes, and the sign-out says so.
  The same holds while the copy has a connection the server could not store and holds no version of.
  Local-mode data the server has not received yet stays too.
- A session that ends by itself, by expiry or because the server ended it ([Accounts](#accounts)), clears nothing: the copy stays in that browser until the next sign-in there.
  The same holds for **Sign in again** on Admin, Settings while something typed there is not saved, because that page stays open.
- When another tab signs in as a different account, every open page reloads before it can send anything, and the server refuses a request that names another account than the signed-in one with 409 `WORKSPACE_OWNER_MISMATCH`.

A copy written by Studio 2.5.0 or earlier pulls first once.
An unsent new entry in it is added; an unsent edit or deletion of an entry the server holds is not applied, nor is an unsent change of a setting the account already has there.

In local mode the copy is the only one, and it stays after sign-out, except for the id of the agent's last conversation.
The embedded `StudioWorkspace` of the npm package keeps no copy of the collections: its host supplies the connections.

### While saved work waits for a decision

With OIDC sign-in, a user's earlier rows can wait for an administrator ([Rows filed under an earlier key](#rows-filed-under-an-earlier-key)).
So the editor asks `GET /api/storage/owner` before it sends or reads anything, and works on the browser copy alone on any answer but `ready`:

| Answer | What the user sees |
|---|---|
| `pending` | A notice naming the earlier key and that an administrator has to confirm it |
| `issuer` | A notice that the account comes from another issuer than `OIDC_ISSUER` |
| An error or no answer, here, from the first read of the saved work, or from the read before a connection the server could not store is sent again | A notice that the saved work could not be read yet; the editor asks again by itself, after 1 second and then up to every 30 seconds |

The notice says that changes made meanwhile stay in this browser.
**Check again** asks at once; when the answer is `ready`, the copy opens, after a reload unless the server had only not answered.
A copy that has never held the account's server data also needs the reload: the notice says that the saved work is ready.
So does one with a [connection the server could not store](#when-the-server-cannot-be-reached), unless a connection was changed before the server answered.
When the user's rows have moved, the next load replaces the copy with them.
Otherwise a copy that has held the account's server data sends the changes made meanwhile as usual, and one that never held it only adds new entries.
An entry or a setting the account already has then keeps the server's version, so edits and deletions of saved entries made meanwhile are not kept; for such a copy the notice of a failed read and the one that the saved work is ready say so.
Signing out while an administrator's decision or the issuer is awaited clears the copy, with the changes made meanwhile.
While the server has only not answered, they are kept for the account, and the sign-out says they were not saved.

### When the server cannot be reached

The pages keep working on the browser copy.
A change the server did not take shows "Changes could not be saved." above the editor and stays in the browser.
After a 5xx, 401, 408 or 429 answer, or none, it is sent again after 1 second, doubling up to 30 seconds, while the page is open.
A page closed or reloaded before that succeeds can lose the change, since the next load takes the server's rows.
A second tab that loads or signs out before then can lose it too, and so can one that does so in the half second before a change is first sent.
Any other refusal is not sent again until that collection changes, and the browser records the collection as unsent, as it does for the changes made while the copy is held and those a sign-out keeps.
The next load of that account there sends a recorded collection whole before it reads the server's rows, so it replaces what another computer saved to that collection meanwhile.
A connection the server cannot store does not keep the others from being saved.
A row above the editor names it and says why.
When the server holds no version of it, it stays in that browser, and each load there reads the server's connections first, adds it and sends the list again.
A load that cannot read them does not send it, and a notice asks for a reload once the server answers.
When the server holds an earlier version, it keeps that one, and the next load takes it.
A connections list that Studio 2.9.0 or earlier recorded as unsent is joined with the server's in the same way, once, so a connection deleted there while the list could not be sent comes back once.
The server log names a connection that was not stored as `Connection write refused`, with the list index and the field.
A list in which such a connection has no id, or shares its id with another, is refused whole.

A page reads `GET /api/storage/config` once each time it opens, before it shows anything, and the editor takes that answer; a sign-out reads it again.
When it cannot be read, the pages show a message instead of the copy, since the server may hold work for the account, and ask again by themselves, after 1 second and then up to every 30 seconds.
When the browser refuses a step of opening the copy, such as a write to a full `localStorage`, the editor shows "This browser's saved work could not be opened." with the browser's message, sends nothing to the server, and **Reload** tries again.
When the browser's storage for the site is full, the notice says so, and room has to be made before a reload can help.

## Connections whose type this Studio has no provider for

A stored connection can name a `type` this Studio has no provider for: a newer Studio sharing the store saved an engine this one does not ship, or a tool wrote the record.
Studio keeps such a record in the browser and the server store as it was saved, and never rewrites its `type`.
A new one that has a field only its provider knows, and a credential or text in such a field, stays in that browser alone until the server serves its type ([When the server cannot be reached](#when-the-server-cannot-be-reached)).

Every list of connections shows it with an **Unavailable** marker whose tooltip gives the reason, such as `No provider for the connection type "acmefoo" is installed in this LibreDB Studio.`
It cannot be opened, edited or duplicated; a pick of it, a `?connection=` link to it, or a last-open connection naming it is refused with a **Connection unavailable** notice, and Studio never opens it by itself.
It can be deleted, favourited, grouped and reordered.
The API answers a request that sends it with 400 `PROVIDER_UNKNOWN`, before any provider is built or tunnel opened.
A Studio that has the provider lists and opens the same record as usual.
A connection of an engine that is on the server and not in use is shown as **Not in use** and answered with 400 `ENGINE_NOT_IN_USE`, and opens again when the engine is back in use.

A seed entry whose type names no provider is shown the same way ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#a-connection-whose-type-this-studio-has-no-provider-for)).
The embedded `StudioWorkspace` and the published components refuse such a connection the same way.
`StudioWorkspace` opens the first connection its host lists that a provider can open, or none.
`QueryEditor` throws `UnknownProviderError`, or `ProviderUnavailableError` when only refused provider packages name the engine, so the host's error boundary receives it.

## Saved queries whose type this Studio has no provider for

A saved query keeps the type of the connection it was saved from, and can name a type this Studio has no provider for.
Studio keeps it and **Export all** writes it.
Where the Saved tab or the command palette lists it, it carries an **Unavailable** marker, it is never loaded into the editor, and it can be deleted.

**Import JSON** skips an entry whose `connectionType` names no provider, or is missing or not text, imports the rest, and names each skipped entry under the Saved tab's buttons.
An entry with any other invalid field refuses the whole file.

## Credential Encryption at Rest

In every mode but `local`, credentials are sealed before they are written.
There is nothing to switch on.

### What is encrypted

| Field | What it is |
|-------|------------|
| `password` | The database password, or the token an engine takes in its place |
| `connectionString` | A URL that can embed `user:password@` |
| `agentPassword` | The password of the optional agent profile |
| `privateKey`, `privateKeyPassphrase` | A key-pair private key and its passphrase |
| `ssl.clientKey` | The TLS client private key |
| `sshTunnel.password`, `sshTunnel.privateKey`, `sshTunnel.passphrase` | The SSH credentials |
| `accounts.totp_secret`, `accounts.totp_pending` | An account's TOTP secret, and an enrolment not yet confirmed |
| `settings_secrets.sealed` | A secret setting of the deployment |

A field an engine declares for itself is sealed unless Studio's grant of the engine lists it as readable, and so is any other text field of a stored connection that neither core nor the engine names.
`src/lib/storage/secret-fields.ts` is the authority.

Everything else stays readable on purpose: `host`, `port`, `user`, `database`, `name`, the TLS certificates, and every other collection, so an operator holding a dump can tell which databases it names.

Each value is stored as `v2:<iv>:<ciphertext>`, AES-256-GCM with a fresh random IV, so two equal passwords look different and a tampered value is detected.
Releases before envelope v2 wrote `v1:<iv>:<ciphertext>`, which this version reads until the store is re-sealed and never writes.

### Where a sealed value opens

Each value opens only where it was sealed: for the same row owner, the same connection or account, the same field, and the same identity fields of the connection, the ones that decide where its credentials go and as whom (`type`, `host`, `port`, `user`, `database`, the TLS and SSH tunnel settings, and a few more that `src/lib/storage/secret-fields.ts` lists).
Anywhere else it is left out of the answer and named in the server log, never returned raw.

So an edit made in Studio seals the credentials again, because the browser sends them with the edit.
An edit made outside Studio to an identity field, a row copied to another owner, or a value copied to another connection leaves the value unreadable until the user enters it again.
A connection whose engine the server does not serve keeps what the store has: it is returned as stored, and a save keeps its sealed values.
Where the engine's provider package passed its lock entry and has a manifest this Studio accepts, the server knows how that package stores its fields, so a new connection of it is sealed like any other.
One that was deleted and that a page still open saves again is a new one.
A stored one is read and saved like any other when everything sealed in it opens that way, and it opens once the engine is served.
One that another version of the package stored otherwise stays as it is stored, and opens when a version that stores its fields that way is served again.
So does one that holds no sealed value and text in a field of its engine's own, while the store still accepts values stored unsealed: that text may be a credential.

A secret setting of the deployment opens only under its own name and for its own destination: the provider and the address it was typed for, where an empty address stands for the provider's own.
Two spellings of one address are the same: the letter case of the host, a default port and slashes at the end do not count.
Studio sends the model's key to the server of that address, which is its scheme, host and port: reading the context window also asks paths of that server outside the address.
A redirect to another server does not take the key along.
A proxy that the server's environment turns on for outgoing calls carries the call, and what goes to an `http://` address can be read on the way.
It opens only as a `v2` value, also in a store that still accepts version 1 and unsealed credentials.

### The key

| `STORAGE_ENCRYPTION_KEY` | Key used |
|--------------------------|----------|
| unset (default) | Derived from `JWT_SECRET` with HKDF-SHA256 |
| set, at least 32 characters | Derived from that value with HKDF-SHA256 |

Without `JWT_SECRET`, the first start generates one and keeps it in `<data dir>/auth-bootstrap.json`, so the key stays the same across restarts while that directory persists.
Set a dedicated `STORAGE_ENCRYPTION_KEY` (`openssl rand -base64 32`) when rotating the session secret must not touch stored credentials.
Introducing it is itself a key change.

### Rotating a key invalidates stored credentials

Changing the key in use makes every stored credential unreadable: rotating `JWT_SECRET` while `STORAGE_ENCRYPTION_KEY` is unset, changing `STORAGE_ENCRYPTION_KEY`, or losing `auth-bootstrap.json` on a container without a persistent volume.

- The connection survives; only the unreadable fields are left out, so the password box is empty.
- The server log names each value: `Stored connection secrets could not be decrypted: N field(s) were omitted: <id> <field> (unopenable), ...`.
- Nothing is deleted by the read.
- Stored settings are not in force under the new key ([The settings tables](#the-settings-tables)): an administrator has to confirm them, and a stored secret, such as the API key of the AI model, has to be typed again.
- An account with a second factor cannot sign in with its password until the key is restored or an admin clears the factor; for the environment admin, `ADMIN_PASSWORD_RESET` ([Accounts](#accounts)).

To recover, restore the previous key and restart before anyone uses the app: the first save of that collection writes the list without the missing values, and they are gone.
Without the old key, re-enter the affected passwords once; the agent and MCP refuse such a connection until then, naming the field.

### Re-sealing the store

A store that existed before envelope v2 still accepts version 1 values and values stored unsealed, and every server logs a warning at its first use of the store until it is re-sealed.
Every write produces a `v2` value, so a store moves to `v2` as it is used; the re-seal converts the rest and retires version 1.
A store created from nothing by this version records the retirement at its first start and needs no re-seal.

Once every server runs this version, set `STORAGE_ENCRYPTION_RESEAL=true` (also `1` or `on`) on every server, without `STORAGE_ENCRYPTION_REQUIRE_V2`, and restart them.
At its start, before it serves, the first server, holding the store's write lock in one transaction:

1. Writes a complete backup of the store.
2. Seals every version 1 and unsealed value as `v2` for the place it is stored in, and keeps every `v2` value that already opens there.
3. Records `credential_envelope = v2` in `storage_meta`, which retires version 1, and commits.

The other servers wait for the lock, find the store retired, and log that they read and backed up nothing.
Then remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2=true`, and start again ([Requiring version 2](#requiring-version-2)).
Do not leave `STORAGE_ENCRYPTION_RESEAL` set: while it is set without `STORAGE_ENCRYPTION_REQUIRE_V2`, every start that finds no `credential_envelope` row re-seals the store as it is then.

The re-seal binds each value to the record and field that hold it when it runs, so run it soon after the upgrade, under the key that sealed the store.

| Store | Backup | Where |
|-------|--------|-------|
| `sqlite` | `VACUUM INTO` a standalone file with the store file's permission bits | `<STORAGE_SQLITE_PATH>.pre-reseal-<UTC yyyymmddThhmmssZ>`, beside the store file |
| `libredb` | A copy of the store file with its permission bits; the store file is then rewritten, so none of the replaced values is left in it | `<STORAGE_LIBREDB_PATH>.pre-reseal-<UTC yyyymmddThhmmssZ>`, beside the store file |
| `postgres` | `CREATE TABLE <table>_pre_reseal_<stamp> AS TABLE <table>` for every store table, inside the transaction | The store's schema, for example `user_storage_pre_reseal_20261122t053000z` |

The re-seal refuses, rolls back and stops the start with a banner in these cases, leaving the store as it was and no backup:

- A version 1 value does not open under the key in use, most likely because another key sealed it: the banner names each one as `<owner> <connection id> <field>` or `<email> <field>`.
  Start again with the key that sealed them.
  To retire version 1 anyway, start with `STORAGE_ENCRYPTION_RESEAL=leave-unopened`: those values are left as they are, named, and stay unreadable even once their key is back.
- A connection of an engine this server does not serve holds a version 1 or unsealed value, since only its engine says which fields are credentials.
  Start again once every engine named is served, or those connections are deleted; `leave-unopened` does not lift this.
  An engine that is on the server and not in use has to be in use for this start, and can be left out again afterwards.
  Where `LIBREDB_ENABLED_PROVIDERS` decides, name it there; otherwise start once without `STORAGE_ENCRYPTION_RESEAL` and put it in use under Admin, Engines.
- An element of a `connections` row cannot be re-sealed or written back; the banner names the owner and the element.
- The value of `STORAGE_ENCRYPTION_RESEAL` is not one of `true`, `1`, `on`, `leave-unopened`, `false`, `0`, `off` or empty, `STORAGE_PROVIDER` is `local`, `STORAGE_ENCRYPTION_REQUIRE_V2` is set on a store with no `credential_envelope` row, the server has no usable key, the store cannot be opened, or the backup cannot be written.

Opening the store, which a start with `STORAGE_ENCRYPTION_RESEAL` or `STORAGE_ENCRYPTION_REQUIRE_V2` on does first, creates the tables this version adds when they are missing, so a refused start can leave them, empty, in a store an earlier version wrote.

A malformed value, or a `v2` value that opens nowhere, never stops the run: it is left as it is and named.
On a `libredb` store, an error in the log that the store file could not be rewritten means that the replaced values are still in it: start once more with `STORAGE_ENCRYPTION_RESEAL` set, which rewrites the file of a retired store too.
To start without re-sealing, remove `STORAGE_ENCRYPTION_RESEAL`; version 1 stays accepted and nothing is lost.

A value left by `leave-unopened` comes back only one of two ways:

- Stop every server, restore the key that sealed it, delete the `credential_envelope` row (`DELETE FROM storage_meta WHERE key = 'credential_envelope'`, schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set), and start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set; then set `STORAGE_ENCRYPTION_REQUIRE_V2` again.
  Values the servers sealed under the other key in between are lost.
- Or restore the re-seal's backup as [Downgrading](#downgrading) says, and re-seal once with that key; every change since the backup is lost.

The log lines, at warning level, start with `STORAGE_ENCRYPTION_RESEAL:`: one says what was backed up and re-sealed, one names the values left as they were for each reason, and the last asks to remove the variable and set `STORAGE_ENCRYPTION_REQUIRE_V2=true`.

On the Helm chart, add the variable to the `extraEnv` list of your values file, after the entries already there:

```yaml
extraEnv:
  # ...the entries you already have, such as STORAGE_ENCRYPTION_KEY...
  - name: STORAGE_ENCRYPTION_RESEAL
    value: "true"
```

Do not set it with `--set 'extraEnv[0]...'`: an index overwrites the entry already at it, which may be `STORAGE_ENCRYPTION_KEY`, and with `--reuse-values` it replaces the whole list.
A start without `STORAGE_ENCRYPTION_KEY` derives the key from `JWT_SECRET`, which opens none of the stored values.
Before the start, render the upgrade with `--dry-run` or `helm template` and check that the container's `env` carries every entry.
For a release installed with `--set`, write its values to a file first with `helm get values <release> -o yaml > values.yaml`.

### Requiring version 2

With `STORAGE_ENCRYPTION_REQUIRE_V2=true` (also `1` or `on`), a server reads no version 1 or unsealed value, whatever the store holds, and refuses its start unless the store records the re-seal with the `credential_envelope = v2` row.
Set it on every start after the re-sealing one, since the retirement is otherwise recorded only in that row, and a server that finds the row without the setting logs a warning.

The row is missing from a store never re-sealed, from one restored from a copy taken before its re-seal, and from one whose row was deleted.
If the store was re-sealed before, restore a backup taken after that re-seal.
To re-seal a store whose contents you know, start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then remove the first and set the second again.

A `credential_envelope` value this version does not know, written by a newer version, makes it refuse to open the store, so every request that needs the store fails while the health and readiness routes stay green.

Unset, empty, `false`, `0` and `off` leave the decision to the store's row.
Any other value stops the start, and so does setting it with `STORAGE_PROVIDER=local`.

### Upgrading to envelope v2

A `libredb` store needs none of this: no version that writes version 1 knows it, and Studio records version 1 as retired when it creates the store.

1. Back up the store.
   This version writes `v2` from its first save, which an older version cannot read, so this is the one backup an older version reads in full.
   For SQLite, stop the server and copy the store file with its `-wal` file, or take a consistent copy with `sqlite3 <store file> ".backup <copy>"`.
2. Stop every older server, then start the new ones.
   Old and new servers on one store lose credentials: an old server cannot read a `v2` value, and a browser that loaded from it drops that value at its next save.
   On Kubernetes, `kubectl scale deployment <name> --replicas=0`, upgrade, and scale back; the chart's PostgreSQL deployment rolls a new pod before it stops the old one.
3. Start every server once with `STORAGE_ENCRYPTION_RESEAL=true`, without `STORAGE_ENCRYPTION_REQUIRE_V2`, with every provider package the stored connections need and with their engines in use, under Admin, Engines or in `LIBREDB_ENABLED_PROVIDERS` where that list is set ([Re-sealing the store](#re-sealing-the-store)).
4. Remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2=true`, and restart every server.
   A server reads the store's state once, at its first use, so a server started before the re-seal keeps accepting version 1 until it restarts.
5. Keep the re-seal's backup as protected as the store until a downgrade is ruled out, since it holds every credential.
   Then drop the `*_pre_reseal_*` tables, or move the backup file off the server's volume.

#### Downgrading

Every value this version wrote is unreadable to an older version: the field is left out and the next save drops it, and an account with a second factor is locked until an admin clears it.
An older version does not read `STORAGE_ENCRYPTION_REQUIRE_V2`.
`helm rollback` to an older chart has the same effect, so roll back only this way.

Stop every server, then choose:

- Restore the step 1 backup: every change since the upgrade is lost, and the older version reads everything.
- Restore the re-seal's backup: every change since the re-seal is lost, and the older version leaves out what this version wrote as `v2` before the re-seal.
- Restore nothing: the older version leaves out every `v2` value.

Before the older version serves, make sure the store holds no `credential_envelope` row: delete it with `DELETE FROM storage_meta WHERE key = 'credential_envelope'` (schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set), or `sqlite3 <store file> "DELETE FROM storage_meta WHERE key = 'credential_envelope'"`.
A PostgreSQL dump taken before the upgrade holds no `storage_meta`, so restoring it into the same database keeps the row, `pg_restore --clean` included.
A row left in place makes the next upgrade refuse as `retired` every version 1 value the older version wrote.
After any of these, under `STORAGE_ENCRYPTION_REQUIRE_V2`, this version refuses to start until the store is re-sealed again.

For SQLite, a stopped server leaves `<store file>-wal` and `<store file>-shm` beside the store, and the `-wal` file holds committed changes.
Delete both before you put a backup in place of the store file, or SQLite replays them onto it; restore a copy taken with its `-wal` file together with that file.
Pointing `STORAGE_SQLITE_PATH` at a single-file backup needs no deletion.

For PostgreSQL, restore every store table from the re-seal's backup in one transaction, as the role that owns the tables, with `<stamp>` the backup's suffix and every name schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set:

```sql
BEGIN;
DELETE FROM settings_secrets;
DELETE FROM settings_versions;
DELETE FROM storage_owner_claims;
DELETE FROM provider_replicas;
DELETE FROM provider_set_plans;
DELETE FROM provider_set_versions;
DELETE FROM passkey_spent_challenges;
DELETE FROM passkey_credentials;
DELETE FROM passkey_users;
DELETE FROM accounts;
DELETE FROM user_storage;
DELETE FROM storage_meta;
INSERT INTO storage_meta SELECT * FROM storage_meta_pre_reseal_<stamp>;
INSERT INTO user_storage SELECT * FROM user_storage_pre_reseal_<stamp>;
INSERT INTO accounts SELECT * FROM accounts_pre_reseal_<stamp>;
INSERT INTO passkey_users SELECT * FROM passkey_users_pre_reseal_<stamp>;
INSERT INTO passkey_credentials SELECT * FROM passkey_credentials_pre_reseal_<stamp>;
INSERT INTO passkey_spent_challenges SELECT * FROM passkey_spent_challenges_pre_reseal_<stamp>;
INSERT INTO provider_set_versions SELECT * FROM provider_set_versions_pre_reseal_<stamp>;
INSERT INTO provider_set_plans SELECT * FROM provider_set_plans_pre_reseal_<stamp>;
INSERT INTO provider_replicas SELECT * FROM provider_replicas_pre_reseal_<stamp>;
INSERT INTO storage_owner_claims SELECT * FROM storage_owner_claims_pre_reseal_<stamp>;
INSERT INTO settings_versions SELECT * FROM settings_versions_pre_reseal_<stamp>;
INSERT INTO settings_secrets SELECT * FROM settings_secrets_pre_reseal_<stamp>;
COMMIT;
```

A re-seal by an earlier version copied only the tables that version knew: leave out both statements of a table that has no copy.
Every restored table then holds what the backup holds, the provider set included, and the backup holds no `credential_envelope` row.

#### An interrupted re-seal

The re-seal is one transaction: an error, a lost connection or a killed process before the commit leaves the store as it was and version 1 accepted.
A connection lost during the commit can lose only the answer, so the banner does not claim the store is unchanged.
Start again with `STORAGE_ENCRYPTION_RESEAL` still set: that run reports whether the store is retired already or re-sealed now.
Where the store is a file, a run that stopped after its backup leaves that backup; delete it or keep it.
On PostgreSQL the re-seal blocks writes, not reads; for a very large store, run the re-sealing start with one replica or a longer start probe, so the probe does not kill it.

### What this does not protect

- **The browser copy is not encrypted.**
  `localStorage` holds the same credentials in the clear, which is why cross-site scripting is treated as a top-severity issue here.
- **Anyone who can read the server's environment can read the credentials.**
  The key lives there; this protects a stolen database file or dump, and is not a vault.
- **A backup of a store file without `STORAGE_ENCRYPTION_KEY` is not protected.**
  The fallback key derives from `JWT_SECRET` in `auth-bootstrap.json`, in the same directory as the store file unless `STORAGE_LIBREDB_PATH` names another one, and on the one volume the Helm chart mounts, so a snapshot carries the ciphertext and its key together.
  Supply `STORAGE_ENCRYPTION_KEY` from outside that volume, such as a Kubernetes Secret.
- **`GET /api/storage` returns credentials in plaintext to their signed-in owner**, so the connection dialog can show a saved password for editing.
- **Readable fields are not authenticated.**
  A change to an identity field outside Studio makes the sealed values unreadable instead of sending them elsewhere, but `host`, `name` and the other readable fields are not tamper-proof.
- **An older version of the stored settings is genuine too.**
  Whoever can write to the store can delete the newest versions, or all of them.
  A running Studio notices and keeps its values; one that starts afterwards, or that had nothing in force when they were deleted, cannot tell, and uses the older version or none.
  An older version put back together with its sealed key brings that key back after a restart, and so does its sealed key alone once somebody goes back to that version on a Studio that started on a record that is not in force, so revoke a key that must not be used again at its provider.
- **A record that another Studio with the same key signed counts as genuine.**
  Give each installation a `STORAGE_ENCRYPTION_KEY` of its own; a test installation with a copied `.env` shares the key.
- **A record signed while a server's clock was far ahead stays later than all others.**
  A copy of it can come back into force after every version was deleted.
  A new key ends that, and makes the stored credentials unreadable ([Rotating a key](#rotating-a-key-invalidates-stored-credentials)).
- **Whoever can write to the store can make the stored settings unusable**, but cannot store a value of their own that Studio uses.
  `LIBREDB_STORED_SETTINGS=false` starts Studio without them.

## Troubleshooting

### Changes do not reach the server

Check that `curl http://localhost:3000/api/storage/config` answers `"serverMode": true`, then look for `StorageSync` warnings in the browser console and for errors in the server log.
A row above the editor that names a connection means that only that one was not stored.

### 503 `ACCOUNT_STORE_UNAVAILABLE`

The account store is unreachable, for example PostgreSQL is down or the store file is locked.
`GET /api/auth/me`, every route behind the session guard and `/api/mcp` answer 503 and keep the session cookie, so the browser does not go back to the sign-in page; requests work again as soon as the store does.
Routes that check the session themselves, such as `GET /api/connections/managed`, answer 401 instead.

### SQLite: `SQLITE_CANTOPEN`

The directory of `STORAGE_SQLITE_PATH` is missing a volume or is not writable by the Studio process.

### LibreDB: the store is open in another process

The server log says `The LibreDB store is open in another process`, with the store file as `path`, and every request that needs the store fails until that process has stopped.
Look for a second Studio on the same file, such as an old container that still stops.
When there is none, the lock file is what a killed Studio left, and the next one could not tell that it is gone.
Delete it, and the next request opens the store: `docker compose exec app rm /app/data/libredb-storage.libredb.lock`.
With `STORAGE_ENCRYPTION_REQUIRE_V2` or `STORAGE_ENCRYPTION_RESEAL` set the server does not start on a store it cannot open, so there delete it from a container of its own: `docker compose run --rm --entrypoint rm app /app/data/libredb-storage.libredb.lock`.
Never delete it while the other Studio may still run: two of them on one file lose each other's saves.

### Admin, Settings says that the stored settings are not in force

The record was changed or deleted outside Studio, a newer Studio wrote it, or the encryption key changed ([The settings tables](#the-settings-tables)).
The page shows what the store holds and, on a Studio that was running at the time, what that Studio still holds.
**Keep the values in force** saves the second as a new version, **Put the values in the store in force** saves the first, and **Discard them** removes every saved value and the saved key.
A Studio that was started since offers **Go back to version N** in place of the first: the newest version that is as Studio saved it, unless none of the newest 20 is.
The **History** card at the end of the page goes back to any other version it lists, if that one is as Studio saved it.
Going back shows first what it changes.
With every way but **Discard them**, a saved API key stays only where this Studio held it before and it was typed for the provider and the address that are put in force; otherwise type it again afterwards.
On a Studio that was started since, going back to a version can keep it too, where it is the key that version was saved with.
Each way needs a sign-in from the last 10 minutes; **Sign in again** on the page leads to one.

When the page itself cannot help, start Studio with `LIBREDB_STORED_SETTINGS=false`: it then uses the environment and the defaults alone.

### PostgreSQL: `schema studio does not exist`

`STORAGE_POSTGRES_SCHEMA` names a schema the database does not have: run the `CREATE SCHEMA` statement the message prints, as a role allowed to create schemas.

### PostgreSQL: connection refused, or `server does not support SSL connections`

Check the host in `STORAGE_POSTGRES_URL`; in compose, it is the database service's name, not `localhost`.
For a server without TLS, add `?sslmode=disable`.

### PostgreSQL: `self-signed certificate` or `unable to verify the first certificate`

The URL's `sslmode` checks the database's certificate, and the runtime does not trust the CA that signed it.
Name the CA file with `sslrootcert` or `NODE_EXTRA_CA_CERTS`, or connect without the check ([PostgreSQL](#postgresql)).

### Connection passwords are blank after a restart

The server log names each value it left out, with a reason:

```
Stored connection secrets could not be decrypted: 3 field(s) were omitted: c1 password (unopenable), c1 sshTunnel.password (unopenable), c2 password (unopenable). ...
```

- `unopenable`: the key changed ([Rotating a key invalidates stored credentials](#rotating-a-key-invalidates-stored-credentials)), or the value is not where it was sealed ([Where a sealed value opens](#where-a-sealed-value-opens)).
- `retired`: see the next entry.
- `mixed`, `not-text`, `unbindable`: the record was changed outside Studio; re-enter the credential, or for `unbindable` delete the connection and create it again.
- `engine-unserved`: the connection's provider package is not served; the value comes back when it is.

### Values refused as retired after the re-seal

A value logged as `retired`, or a second factor that stops working with `(retired)` in the log, is a version 1 or unsealed value the store refuses since the re-seal, or because `STORAGE_ENCRYPTION_REQUIRE_V2` is set.
It is one of these:

- A value a `leave-unopened` re-seal left because the key then in use did not open it.
- A value an older server wrote after a downgrade that kept the `credential_envelope` row.
- A value an older server wrote during a mixed rollout, or an edit outside Studio wrote.

For the first two, the value still opens under the key that sealed it: stop every server, put that key in use, delete the `credential_envelope` row, start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then set `STORAGE_ENCRYPTION_REQUIRE_V2` again.
Restoring a `user_storage` dump taken before the re-seal, without that step, meets the same refusal.
For the third, stop every older server and re-enter the credentials; an admin clears an affected second factor.
