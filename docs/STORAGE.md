# Storage

LibreDB Studio uses a **pluggable storage abstraction layer** that lets it operate in two modes:

- **Local mode** (default): Zero-config, all data lives in the browser's `localStorage`. Ideal for single-user / open-source usage.
- **Server mode**: Data is persisted to a server-side database (SQLite or PostgreSQL) with per-user scoping. Ideal for teams and enterprise deployments.

Switching between modes requires **only one environment variable**: no code changes, no rebuild.

This document is split into two parts. Most readers want **[Part 1: Setup & Configuration](#part-1-setup--configuration)**. For internals, see **[Part 2: Architecture & Internals](#part-2-architecture--internals)**.

---

## Table of Contents

**[Part 1: Setup & Configuration](#part-1-setup--configuration)**
- [Which Mode Should I Use?](#which-mode-should-i-use)
- [1. Local Mode (Default)](#1-local-mode-default)
- [2. SQLite Mode](#2-sqlite-mode)
- [3. PostgreSQL Mode](#3-postgresql-mode)
- [Migration: Local to Server](#migration-local-to-server)
- [Connections whose type this Studio has no provider for](#connections-whose-type-this-studio-has-no-provider-for)
- [Saved queries whose type this Studio has no provider for](#saved-queries-whose-type-this-studio-has-no-provider-for)
- [Credential Encryption at Rest](#credential-encryption-at-rest)
- [Environment Variables Reference](#environment-variables-reference)
- [Health Check](#health-check)
- [Troubleshooting](#troubleshooting)
- [Database Schema Reference](#database-schema-reference)

**[Part 2: Architecture & Internals](#part-2-architecture--internals)**
- [1. Design Goals](#1-design-goals)
- [2. Architecture Overview](#2-architecture-overview)
- [3. Data Model](#3-data-model)
- [4. Module Structure](#4-module-structure)
- [5. Local Storage Layer](#5-local-storage-layer)
- [6. Storage Facade](#6-storage-facade)
- [7. Server Storage Providers](#7-server-storage-providers)
- [8. API Routes](#8-api-routes)
- [9. Write-Through Cache & Sync Hook](#9-write-through-cache--sync-hook)
- [10. Migration Flow](#10-migration-flow)
- [11. Configuration](#11-configuration)
- [12. User Scoping & Security](#12-user-scoping--security)
- [13. Docker Deployment](#13-docker-deployment)
- [14. Adding a New Provider](#14-adding-a-new-provider)

---

# Part 1: Setup & Configuration

LibreDB Studio supports three storage modes. Pick the one that fits your use case and follow the steps below.

## Which Mode Should I Use?

| Mode | Best For | Persistence | Multi-User | Setup |
|------|----------|-------------|------------|-------|
| **Local** (default) | Solo dev, quick start | Browser only | No | Zero config |
| **SQLite** | Small teams, single server | Server file | Yes | 1 env var |
| **PostgreSQL** | Enterprise, multi-node | External DB | Yes | 2 env vars |

Server storage (`sqlite` or `postgres`) gives each person their own private workspace by partitioning connections, saved queries, and settings by the login username.
For a team of three or more, pair server storage with Single Sign-On via [OIDC](OIDC.md) to provide individual logins, personal workspaces, and an audit trail that attributes actions to each user.
In server storage the browser copy belongs to the signed-in account: signing out clears this browser's copy, open editor tabs included, and signing in as a different account starts from that account's server data.
The default `local` mode stores data in the browser and does not isolate workspaces between people using the same browser profile.
In `local` mode the next account to sign in on that browser profile sees, and can open, the connections saved there before it.

---

## 1. Local Mode (Default)

No configuration needed. All data stays in the browser's `localStorage`.

```bash
# Just start the app; that's it
bun dev
```

**What you get:**
- Instant start, no database required
- Data persists across page reloads
- Data is lost if browser storage is cleared or you switch browsers/devices

**When to move on:** When you need data to survive across devices, browsers, or team members.

---

## 2. SQLite Mode

A single file on the server. Great for self-hosted single-node deployments.

### Minimal Setup (Just One Env Var)

```bash
# .env.local
STORAGE_PROVIDER=sqlite
```

```bash
bun dev
```

That's it. When `STORAGE_SQLITE_PATH` is not provided, the default path is `./data/libredb-storage.db`.

### What Happens Automatically

On the first API request, the SQLite provider:

1. **Creates the directory**: `./data/` (or whatever parent directory the path points to) is created recursively if it doesn't exist
2. **Creates the database file**: `libredb-storage.db` is created by `better-sqlite3`
3. **Enables WAL mode**: Write-Ahead Logging for better concurrent read performance
4. **Turns foreign keys on**: `PRAGMA foreign_keys = ON`, read back, so passkeys follow their account; the start fails if the engine does not enable it
5. **Creates the tables**: `storage_meta`, `user_storage`, `accounts`, the three passkey tables, the three provider set tables and `storage_owner_claims`, with the schema below

No manual setup, no migrations, no SQL scripts needed.

### Custom Path

If you want the database file in a different location:

```bash
# .env.local
STORAGE_PROVIDER=sqlite
STORAGE_SQLITE_PATH=/var/lib/libredb/storage.db
```

The directory must be writable by the app process. The directory and file are created automatically.

### Docker

```yaml
# docker-compose.yml
services:
  app:
    image: ghcr.io/libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    environment:
      - STORAGE_PROVIDER=sqlite
      - STORAGE_SQLITE_PATH=/app/data/libredb-storage.db
    volumes:
      - storage-data:/app/data

volumes:
  storage-data:
```

```bash
docker-compose up -d
```

> **Volume is essential.** Without it, data is lost when the container restarts.

### Verify

```bash
curl http://localhost:3000/api/storage/config
# → {"provider":"sqlite","serverMode":true}
```

### Manual Table Creation (Optional)

The table is auto-created, but if you prefer to create it yourself (e.g., for auditing or version control):

```sql
-- Facts about the store itself, such as its credential envelope state.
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

-- Recommended: enable WAL mode for concurrent read performance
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

-- Passkeys (#785). Every connection that deletes accounts must enforce foreign keys:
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

-- The provider set (#3539): see "The provider set tables" below.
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

-- Owner claims: see "The owner claims table" below.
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
```

---

## 3. PostgreSQL Mode

Recommended for production, teams, and high-availability deployments.

> **Important:** Unlike SQLite, `STORAGE_POSTGRES_URL` is **required**. There is no default value. If you set `STORAGE_PROVIDER=postgres` without providing a connection string, the app will throw an error on the first storage request:
> ```
> Error: STORAGE_POSTGRES_URL is required when STORAGE_PROVIDER=postgres
> ```

### Local Development

```bash
# Start a PostgreSQL instance (if you don't have one)
docker run --name libredb-pg \
  -e POSTGRES_DB=libredb \
  -e POSTGRES_USER=libredb \
  -e POSTGRES_PASSWORD=secret \
  -p 5432:5432 \
  postgres:16-alpine
```

```bash
# .env.local
STORAGE_PROVIDER=postgres
STORAGE_POSTGRES_URL=postgresql://libredb:secret@localhost:5432/libredb?sslmode=disable
```

```bash
bun dev
```

### What Happens Automatically

On the first API request, the PostgreSQL provider:

1. **Creates a connection pool**: max 5 connections, 30s idle timeout
2. **Handles idle-client failures**: the pool gets an `error` listener immediately (see below)
3. **Creates the tables**: `storage_meta`, `user_storage`, `accounts`, the three passkey tables, the three provider set tables and `storage_owner_claims`, with the schema below, via `CREATE TABLE IF NOT EXISTS` on every start

The database itself must already exist. The **tables** are auto-created, but the **database** is not.

This pool is long-lived: once created it serves every storage request for the life of the process. A
pooled client that fails while **idle** (the server dropped it, the network went away, the DBA
restarted the database) has no query to reject, so `pg` destroys it and emits `error` on the pool.
Node treats an `error` event with no listener as an uncaught exception, so the provider attaches one
that logs through the storage logger (`provider=postgres`) and lets the pool open a fresh client on
the next request. A dropped idle connection therefore costs one log line, never the server process.

### Required Privileges

The PostgreSQL user specified in `STORAGE_POSTGRES_URL` needs:

| Privilege | Why |
|-----------|-----|
| `CREATE` on the schema | Every start runs `CREATE TABLE IF NOT EXISTS`, and PostgreSQL checks this privilege even when the table already exists |
| `REFERENCES` on `accounts` | The passkey tables' foreign keys, only while the app creates those tables itself |
| `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Read and write the ten tables; deleting an account or a passkey, deleting the rows of an earlier owner key, purging spent passkey challenges, applying or purging a provider set plan and pruning a replica row delete rows. Applying a plan takes `LOCK TABLE provider_set_versions IN EXCLUSIVE MODE`, which `UPDATE` covers, and every write of an owner claim takes the same lock on `storage_owner_claims`. The credential re-seal also takes `LOCK TABLE ... IN EXCLUSIVE MODE` on `storage_meta`, `accounts` and `user_storage`, which `UPDATE` covers, and creates its backup tables with the `CREATE` above ([Re-sealing the store](#re-sealing-the-store)) |

The app user owns the tables it creates, which covers the data privileges on them.
A default PostgreSQL 17 `public` schema grants other roles no `CREATE`, so grant it explicitly (`GRANT CREATE ON SCHEMA public TO libredb_app;`) when the app user does not own the schema.
A missing privilege stops the start with an error that names the passkey tables and `storage_owner_claims`, the privileges and the manual DDL below.
Measured on PostgreSQL 17.11; which earlier versions check `CREATE` the same way was not measured.

### A Named Schema (`STORAGE_POSTGRES_SCHEMA`)

By default the statements name the tables without a schema, so they land wherever the connection's `search_path` puts them, usually `public`.
Set `STORAGE_POSTGRES_SCHEMA` to keep them in one schema instead:

```bash
STORAGE_POSTGRES_SCHEMA=studio
```

With it set, every table, foreign key, index and existence check is written as `"studio".<name>`, so the tables never follow a `search_path` into another schema, and a role with no `CREATE` on `public` works.
Unset or empty, every statement is exactly what it was before the variable existed.

Studio never creates the schema.
Create it first, owned by the role in `STORAGE_POSTGRES_URL`, and that role then needs no other privilege on the database:

```sql
CREATE SCHEMA studio AUTHORIZATION libredb_studio;
```

When the schema is missing, the first storage request fails with `schema studio does not exist: create it with CREATE SCHEMA studio AUTHORIZATION <role>`, naming the role the connection runs as.
The value must be a lowercase identifier of up to 63 characters (`^[a-z_][a-z0-9_]{0,62}$`); with `STORAGE_PROVIDER=postgres`, any other value stops the boot with a banner that names the variable.
The [Manual Table Creation](#manual-table-creation-optional-1) DDL below applies once every table name in it, including those after `REFERENCES` and `ON`, carries the schema, as in `CREATE TABLE IF NOT EXISTS studio.user_storage (...)`.
`tests/live/storage-schema-postgres.ts` proves this on a real server, for a role that owns only schema `studio` and has no `CREATE` on `public`.

### Docker Compose (App + PostgreSQL)

```yaml
# docker-compose.yml
services:
  app:
    image: ghcr.io/libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    environment:
      - STORAGE_PROVIDER=postgres
      - STORAGE_POSTGRES_URL=postgresql://libredb:secret@db:5432/libredb?sslmode=disable
    depends_on:
      db:
        condition: service_healthy

  db:
    image: postgres:18
    environment:
      - POSTGRES_DB=libredb
      - POSTGRES_USER=libredb
      - POSTGRES_PASSWORD=secret
    volumes:
      # PostgreSQL 18+ images expect the mount at /var/lib/postgresql, not /var/lib/postgresql/data.
      # A pgdata volume from the old layout has to be removed once: run docker compose down, then
      # docker volume rm on the volume whose name ends in _pgdata (find it with docker volume ls).
      - pgdata:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U libredb"]
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  pgdata:
```

```bash
docker-compose up -d
```

### Using an Existing PostgreSQL

Just set the connection string; the table is auto-created:

```bash
STORAGE_PROVIDER=postgres
STORAGE_POSTGRES_URL=postgresql://user:pass@your-pg-host:5432/your_db
```

Use `sslmode=disable` for local/non-SSL PostgreSQL and `sslmode=require` for managed cloud PostgreSQL:

```bash
# Local PostgreSQL
STORAGE_POSTGRES_URL=postgresql://user:pass@localhost:5432/your_db?sslmode=disable

# Cloud PostgreSQL
STORAGE_POSTGRES_URL=postgresql://user:pass@your-pg-host:5432/your_db?sslmode=require

# Cloud PostgreSQL, with the server certificate actually verified
STORAGE_POSTGRES_URL=postgresql://user:pass@your-pg-host:5432/your_db?sslmode=verify-system
```

> **`sslmode=require` here encrypts but does not verify** (`rejectUnauthorized: false`): this pool
> has no channel for a CA certificate, so a verifying default would break every deployment whose
> storage database presents a self-signed certificate. `sslmode=verify-system` is the connection
> form's own mode name (`SSLMode` in [`src/lib/types.ts`](../src/lib/types.ts)), not a libpq one, and
> it is the one value this reader treats as "verify the chain against the runtime's trust store",
> which is what a managed provider's publicly-signed certificate needs. Before D26 it fell through
> every branch and landed on the non-local default, `rejectUnauthorized: false`: the opposite of what
> it says.

### Verify

```bash
curl http://localhost:3000/api/storage/config
# → {"provider":"postgres","serverMode":true}
```

### Manual Table Creation (Optional)

The table is auto-created on first request. However, if you prefer to create it yourself, for example, in environments where the app user doesn't have `CREATE TABLE` privileges, or you want to track schema changes in version control:

```sql
-- PostgreSQL
-- Facts about the store itself, such as its credential envelope state.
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

-- Optional: index for faster lookups by user
CREATE INDEX IF NOT EXISTS idx_user_storage_user_id ON user_storage (user_id);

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

-- Passkeys (#785). Create these before an image with passkey sign-in starts.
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

-- The provider set (#3539): see "The provider set tables" below.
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

-- Owner claims: see "The owner claims table" below.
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
```

#### Minimal Privileges (When Table Already Exists)

If a DBA creates all ten tables, the app user needs no `REFERENCES`, but it still needs `CREATE` on the schema, because every start runs `CREATE TABLE IF NOT EXISTS` and PostgreSQL checks that privilege even for a table that exists:

```sql
GRANT CREATE ON SCHEMA public TO libredb_app;
-- DELETE: removing an account removes its user_storage rows in the same transaction,
-- and passkey removals and the purge of spent challenges delete rows too.
GRANT SELECT, INSERT, UPDATE, DELETE ON storage_meta TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_storage TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON accounts TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON passkey_users TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON passkey_credentials TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON passkey_spent_challenges TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provider_set_versions TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provider_set_plans TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON provider_replicas TO libredb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage_owner_claims TO libredb_app;
```

The earlier claim that data grants alone suffice does not hold where the schema gives the app user no `CREATE`, as on a default PostgreSQL 17.
The app user need not own the tables: Studio creates an index only when it is missing, because PostgreSQL checks ownership before it honours `IF NOT EXISTS` on `CREATE INDEX`, so the DBA creates the two passkey indexes and the two owner claim indexes with the tables.
A start that needs no `CREATE` at all is backlog PK9.

---

## Migration: Local to Server

When you switch from local mode to SQLite or PostgreSQL, **existing browser data is automatically migrated** on first login:

1. User opens the app in server mode
2. The sync hook detects it's the first time (no `libredb_server_migrated` flag)
3. All existing localStorage data is sent to the server via `POST /api/storage/migrate` (a fresh browser with no `libredb_*` data simply sets the flag and skips the upload)
4. Server upserts each collection as a whole JSON blob: one row per user per collection, replacing any existing row
5. A flag is set in localStorage to prevent re-migration
6. From this point on, the server is the source of truth

**No manual steps required.** Just change the env var and restart.

> If multiple users were sharing a browser in local mode, only the data from the user who migrates first will be sent. Each user's server storage is isolated by their login email.
> From then on the browser copy belongs to that account (`libredb_workspace_owner`), and a different account signing in on the same browser starts from its own server data.

For the full migration lifecycle and the underlying merge semantics, see [Migration Flow](#10-migration-flow) in Part 2.

---

## Connections whose type this Studio has no provider for

A stored connection can carry a `type` that names no provider this Studio has, no `type` at all, or a type that is not text.
It happens when a newer Studio that shares the same server storage saved a connection of an engine this one does not ship, or when a record was written by hand or by another tool.

Studio keeps such a record in the browser copy and in server storage alike, and never rewrites its `type` or any other field it was saved with.
The one exception is `createdAt`: like every stored connection's, it is normalised to an ISO date, or to `null` when it does not parse as a date, the next time the list is saved.
Whether a connection is available is decided each time it is listed, from its `type`, and never written into the record, so a later save of another connection cannot change it.

The sidebar, the mobile connections list, the mobile header menu and the command palette show it with an **Unavailable** marker whose tooltip gives the reason, such as `No provider for the connection type "acmefoo" is installed in this LibreDB Studio.`
The admin overview's fleet card draws it with the unavailable icon and the same marker, and shows the server's refusal as the item's error.
The monitoring dashboard, the admin Operations tab and the schema diff's list of connections to fetch from show it with the same marker.
It cannot be opened: a pick of it from any list that marks it is refused by name, and nothing is sent to the server.
The editor's four lists, the monitoring dashboard and the Operations tab raise a **Connection unavailable** notice that names the connection and the reason; the schema diff says on its own line that nothing was fetched from it, and why.
A `?connection=` link that names it, or the connection the browser had open last time naming it, is refused with the same **Connection unavailable** notice, and the active connection stays as it was or falls to the first available one, if there is one.
Studio never makes it the active connection by itself, at sign-in, on a reload or when another connection is deleted.
The monitoring dashboard and the Operations tab never open on it by themselves either: they open on the connection the editor had open last while a provider can open it, otherwise on the first one a provider can open, or on none.
When the connection the editor had open last is listed with such a type, they say so with the same **Connection unavailable** notice as they open.
The connection either page shows, whether the reader chose it or the page opened on it, stays shown when a later refresh lists it with such a type: the selector draws it with the marker, and the page draws the reason in place of its sections, so nothing read from it before is shown as current.
A connection that leaves the list is replaced on the Operations tab, by the one it would open on.
On the monitoring dashboard, a connection the reader chose that leaves the list leaves the page with no connection selected, and one it opened on is replaced by the one it would open on.
It cannot be edited or duplicated, because the connection dialog has no form for an engine this Studio does not have; it can be deleted, favourited, grouped and reordered like any other.
A Studio that has the provider lists and opens the same record as usual.

The API answers a request that sends such a connection with `400 PROVIDER_UNKNOWN` and the same sentence, before any provider is built or any SSH tunnel opened.

An operator's seed entry whose type names no provider is listed and shown the same way, with the lock a managed connection gets and no Delete, as [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#a-connection-whose-type-this-studio-has-no-provider-for) describes.

In the npm package, the embedded `StudioWorkspace` lists a host connection whose `type` names no provider in that version of the package, has none, or is not text, with the same **Unavailable** marker, and never opens it by itself: it opens on the first connection a provider can open, or on none.
A pick of it is refused with the same **Connection unavailable** notice, drawn on a line at the top of the workspace, since the embedded shell shows no toasts, and the workspace keeps its connection.
The line about a pick is withdrawn when the host lists that connection under a type a provider can open, or drops it.
When the host's list gives the open connection such a type, the workspace closes it, opens no other connection in its place, and says why on the same line, in place of a line about an earlier pick; it opens the same connection again, and withdraws the line, when the host gives the type back.
Otherwise, when no connection is open and the host's list holds one of these connections, the line names the first of them, so the reason is drawn below the mobile breakpoint too, where the workspace draws no sidebar and no marker.
Below the mobile breakpoint the workspace draws no connection picker, so after a retype of the open connection the reader cannot open another listed connection there: a host that wants the workspace to move on drops the retyped connection from its list, and the workspace then opens the first connection a provider can open.
While no connection is open, RUN is disabled and Save is not offered.
A statement confirmed in the safety dialog runs only on the connection it was confirmed for: when the host's list has closed or replaced that connection by the time Proceed is pressed, nothing is run and the tab says why.
A Save Query dialog saves the text it was opened on, under the type of the connection it was opened for.
An import run while no connection is open imports nothing, and the import dialog stays open and says why.
A statement the Test Data dialog sends while no connection is open is not run, and the tab says why.
A statement an Import or Test Data dialog sends runs only while the connection the dialog was opened on is the open one: otherwise nothing is run, the tab says why, and both dialogs stay open and say why too.
An Import the host fails keeps its dialog open with the host's words, so the file and its mapping are kept.
A Test Data run waits for the host's answer: a run the host refuses with a sentence or fails keeps the dialog open with the message, the statement and the row count, and a host that reports no outcome closes it as before.
The published `ConnectionModal`, handed such a connection to edit, shows the same notice in place of its form when it opens and offers only Close, so nothing is tested or saved under another type.
Handed such a connection while closed, it draws nothing and does not fail.
The published `QuerySafetyDialog` and `TestDataGenerator` take the connection's type as a plain `databaseType` string.
Handed one that names no provider in that version of the package, an empty string, `null`, or a value that is not text, they draw the same **Connection unavailable** notice in place of the safety analysis or the generated statement: the safety dialog sends nothing to be analysed and keeps Execute disabled, and the test data dialog offers neither Copy nor Execute.
Without a `databaseType` the safety dialog reads the statement as it does with no connection open, and so does the test data dialog when it is handed no `capabilities` either.
The published `QueryEditor` takes `databaseType` as text, and handed a value the library's engine catalog does not serve it throws an error named `UnknownProviderError`, with the same sentence, or `ProviderUnavailableError` for an engine only refused packages name, while it renders, before it reads anything with it, so the host's error boundary receives it.
An SQL engine's identifier quoting and the forms the test data dialog and editor completion write follow the connection's type, never the port its declaration names, so a declaration alone cannot say how to write for its engine.
So `TestDataGenerator` and `QueryEditor` handed a connection's `capabilities` without its `databaseType` refuse it the same way, the dialog with the notice and the editor with `UnknownProviderError`, with a sentence that says the call needs the connection's type.
With neither, the editor reads as it does with no connection open.

## Saved queries whose type this Studio has no provider for

A saved query keeps the type of the connection it was saved from, in its `connectionType`.
One saved by a newer Studio that shares the same server storage can name a type this Studio has no provider for, and a record written by hand or by another tool can name none, or one that is not text.

Studio keeps such a query as saved, in the browser copy and in server storage alike, and **Export all** writes it like any other.
The Saved tab lists the queries of the active connection's type, so it lists such a query only while no connection is active, which Studio reaches only when no listed connection can be opened.
The command palette lists the first ten saved queries, so it lists such a query only when it is among them.
Both show it with an **Unavailable** marker whose tooltip gives the reason.

It is never loaded into the editor.
The Saved tab offers no way to open or edit it, and where it lists it, it can be deleted like any other query.
A pick of it in the command palette is refused with a **Saved query unavailable** notice that names it and gives the reason.

**Import JSON** checks every entry of a backup before it saves anything.
An entry whose `connectionType` names no provider this Studio has, or is missing, empty or not text, is not imported, so a file **Export all** wrote from a store that holds such a query imports the rest.
The Saved tab then shows a line under its buttons that names each such entry with the reason, in the standalone app and in the embedded `StudioWorkspace` alike, until it is dismissed, the next import starts or the Saved tab is left, and the backup's other entries are imported as usual.
An entry with any other field that is not valid refuses the whole backup.
Release 1.3.0 refused the whole backup for such an entry.

---

## Credential Encryption at Rest

In `sqlite` and `postgres` modes, credentials are encrypted before they are written. There is
nothing to switch on and nothing to configure.

### What is encrypted

Nine fields on a saved connection, and an account's two second-factor fields (`src/lib/storage/secret-fields.ts` is the authority for the connection fields):

| Field | What it is |
|-------|------------|
| `password` | The database password, or the token an engine takes in its place |
| `connectionString` | A URL that can embed `user:password@` |
| `agentPassword` | The optional least-privilege agent-profile password (#328) |
| `privateKey` | A key-pair private key, as pasted |
| `privateKeyPassphrase` | The passphrase that unlocks the key above |
| `ssl.clientKey` | The TLS client private key |
| `sshTunnel.password` | The SSH password |
| `sshTunnel.privateKey` | The SSH private key |
| `sshTunnel.passphrase` | The passphrase that unlocks the key above |
| `accounts.totp_secret`, `accounts.totp_pending` | An account's confirmed TOTP secret, and an enrolment not yet confirmed |

A connection may also hold a field its engine declares for itself, in its declaration or its provider package's manifest (`connection.declaredFields`).
Such a field is sealed unless Studio's grant of the engine lists it as readable (`public` or `identity`), and any other field of a stored connection that holds text and that neither core nor the engine names is sealed too.
The classes are read from the server's record of the connection's engine (`src/lib/db/stored-field-classes.ts`); a stored connection whose engine the server does not serve, holding any field core does not name (an editable seed copy's `roles` aside), whatever its value's type, is kept exactly as stored and named `engine-unserved` in the server log until its engine is served again.

Everything else stays readable, deliberately: `host`, `port`, `user`, `agentUser`, `database`,
`name` and the TLS certificates (`ssl.caCert`, `ssl.clientCert`, certificates are public by
construction). An
operator holding a dump has to be able to answer "which of my databases is in here"; that is
incident response, not a leak. No other collection is touched: `history` and `saved_queries` hold
SQL text, which is the product's data rather than its secrets.

Each value is stored as `v2:<iv>:<ciphertext>` using AES-256-GCM with a fresh random IV, so two
identical passwords do not look identical in the store, and a tampered value is detected rather
than silently decrypting to something else.
The previous release wrote `v1:<iv>:<ciphertext>`; this one reads that form until the store is re-sealed ([Re-sealing the store](#re-sealing-the-store)) and never writes it.

### Where a sealed value opens

Each sealed value opens only in the place it was sealed for: the row owner, the connection (or the account), the field, and the connection's identity fields.
Anywhere else it is omitted and named in the server log, exactly as a value the key cannot open is, and it is never returned raw, except in a connection whose engine the server does not serve, which a read returns exactly as stored (the fifth rule below).

Five more rules hold for every connection, on read, on write and in the re-seal, and a sixth on write (`src/lib/storage/connection-secrets.ts`):

- A list element that is not an object is not a connection, and is left exactly as it is.
- A secret field holding a value that is neither text nor null, such as a number, a list or an object, is omitted on read as `not-text`, refused on write with a `400` that names the list index and the field, and left and named by the re-seal.
- This version seals every secret of a connection on every write, so a version 1 or unsealed value beside a `v2` value of the same connection was put there outside Studio.
  It is omitted as `mixed`, whatever the store's envelope state, and the re-seal leaves and names it.
- A connection whose `id` or identity fields nest deeper than 32 levels has no binding, since no connection does: its secrets are omitted as `unbindable`, a write of it is refused with a `400` that names the list index, and the re-seal leaves and names it.
- A connection whose engine the server does not serve, and that holds a field only its engine can classify, is bound to identity fields only that engine names: it is read back exactly as stored with each such field named `engine-unserved`, and the re-seal leaves and names it, and refuses to retire version 1 while it holds a version 1 value or unsealed text, in one of core's secret fields or in a field only its engine classifies ([Re-sealing the store](#re-sealing-the-store)).
  A write of it is kept exactly as given when each of core's secret fields is empty, a `v2` value, or the value the store already holds in that field of the connection with the same `id`, and each of those other fields holding text holds an empty value, a `v2` value, or the value the store already holds in that field of the connection with the same `id`; otherwise it is refused with a `400` that names the list index.
  The server cannot tell which of those fields are secret while the engine is away, so no new plaintext value is stored in any of them: the connection is written back as it was read, and a change to such a field waits until its engine is served again.
  The stored list is read in the same transaction as the write, holding the store's write lock on the user's connections row, so no other write to that row lands between the check and the write; a user with no stored row yet is checked against no list, the strictest reading.
- A well-formed version 1 or `v2` value that a write holds in a secret field, and that does not open for the connection as written, is a sealed value a client hands back: a browser holds one after a read returned a connection of an unserved engine as stored.
  It is kept only when the store already holds exactly that value in that field of the connection with the same `id`: then the credential it seals is opened as a read of that stored connection opens it, in the store's envelope state, and sealed for the connection as written, or the value is kept exactly as stored when that read does not open it.
  Any other such value refuses the whole write with a `400` that names the list index and the field, and nothing is written, so a value sealed for another place, another connection or an older copy of the list is never stored as its own ciphertext.

The place is the value's AES-256-GCM additional authenticated data: the UTF-8 of the RFC 8785 canonical JSON of `{d, f, o, r, s, t}` (`src/lib/storage/envelope-binding.ts`):

| Member | Value |
|--------|-------|
| `s` | `"v2"`, the envelope format |
| `t` | `"connections"` or `"accounts"`, where the value is stored |
| `o` | The owner: the `user_id` of the `user_storage` row for a connection, the account's email for a factor |
| `r` | The record: the connection's `id` as the store holds it (`null` when absent), the account's email for a factor |
| `f` | The field path: `password`, `connectionString`, `privateKey`, `privateKeyPassphrase`, `agentPassword`, `ssl.clientKey`, `sshTunnel.password`, `sshTunnel.privateKey`, `sshTunnel.passphrase`, the name of another sealed field of the connection, `totpSecret` or `totpPending` |
| `d` | The unpadded base64url SHA-256 of the UTF-8 canonical JSON of the connection's identity fields as the store holds them; for an account, of `{}` |

The identity fields are the readable fields `src/lib/storage/secret-fields.ts` classifies `identity`: the ones that decide where a connection's credentials are sent, as whom they authenticate, and how safely they travel.
Core names seventeen, and a field an engine declares for itself is one more where Studio's grant of the engine lists it as `identity`:

| Where | Identity fields |
|-------|-----------------|
| The connection | `type`, `host`, `port`, `user`, `database`, `allowInsecureAuth`, `apiPath`, `agentUser` |
| `ssl` | `mode`, `rejectUnauthorized`, `caCert`, `clientCert` |
| `sshTunnel` | `enabled`, `host`, `port`, `username`, `hostKeyFingerprint` |

A change to an identity field made in Studio seals the connection's credentials again, because the browser sends them with the edit (see [Paths that change an identity field](#paths-that-change-an-identity-field)).
A change made outside Studio leaves the sealed values bound to the old fields, so they read as omitted until the user enters them again.

The identity set is part of the `v2` format.
A field added later as identity changes nothing stored, because records written before it do not carry it.
Such an addition is safe for upgrades only: an older version leaves the field out of the digest, so it opens no sealed value of a record that carries it, which makes the addition a downgrade boundary, as a new envelope version is.
Moving an existing field into or out of the set would change the digest of every record that carries it, so it is a new envelope version with its own re-seal, never an edit.

### The key

| `STORAGE_ENCRYPTION_KEY` | Key used |
|--------------------------|----------|
| unset (default) | Derived from `JWT_SECRET` via HKDF-SHA256 |
| set (min 32 characters) | Derived from that value via HKDF-SHA256 |

Deriving from `JWT_SECRET` is what keeps the zero-config promise: no new required variable, and if
you never set `JWT_SECRET` either, the first-run bootstrap generates and persists one
(`<data dir>/auth-bootstrap.json`), so the key is stable across restarts.

Set a dedicated `STORAGE_ENCRYPTION_KEY` where key separation matters, most usefully so that
rotating your session-signing secret does not also invalidate every saved connection password.

### Rotating a key invalidates stored credentials

**This is the trade-off, stated plainly: rotating whichever key is in use makes every stored
credential unreadable.** That applies to rotating `JWT_SECRET` when `STORAGE_ENCRYPTION_KEY` is
unset, and to rotating `STORAGE_ENCRYPTION_KEY` when it is set. It also applies if you lose the
bootstrap file, a container without a persistent volume for its data directory regenerates
`JWT_SECRET` on every start.

What happens is bounded and recoverable:

- The **connection survives**. Its name, host, port, user and database are still there.
- The unreadable field is **omitted**, not replaced with garbage. The password box is empty.
- A warning is written to the server log once per read, naming each omitted value by its connection id, its field and the reason, followed by what to do: `Stored connection secrets could not be decrypted: N field(s) were omitted: <id> <field> (unopenable), ...`.
- Nothing is deleted from the database by the read itself.

To recover, restore the previous key and restart, **before** using the app. Reads happen on page
load; the first time the app writes that collection back, the omitted values are gone for good,
because the browser copy is the source the server is updated from. If you cannot restore the key,
re-enter the affected passwords once and they are re-encrypted under the current key.

A re-seal refuses to run over a version 1 value the key in use does not open; after a re-seal run with `STORAGE_ENCRYPTION_RESEAL=leave-unopened`, restoring the key does not bring such a value back: see [Re-sealing the store](#re-sealing-the-store).

### Existing deployments migrate themselves

Until the store is re-sealed, reads accept version 1 envelopes and values stored before encryption existed, and every write produces a `v2` envelope for the record as written, except for a sealed value the write hands back that the store holds and cannot open, which is kept as stored ([Where a sealed value opens](#where-a-sealed-value-opens)).
An existing store therefore moves to `v2` as it is used, with no downtime.
A value that is never written again keeps its old form until the operator re-seal converts it.
While the store still accepts version 1, each server logs one warning at its first use of the store that names the state and the steps below.

A store this version creates from nothing, because none of its tables exists yet, holds no version 1 value, so its first start records `credential_envelope = v2` in `storage_meta` in the same step and refuses version 1 from then on.
On PostgreSQL that decision is taken under the lock that serializes the creation of the tables and their indexes, so replicas starting together on an empty schema agree on it.
A store that existed before keeps accepting version 1 until the re-seal.
Older servers must not share a store this version created: stop them before new ones start, as [Upgrading to envelope v2](#upgrading-to-envelope-v2) says.

### Re-sealing the store

Set `STORAGE_ENCRYPTION_RESEAL=true` (also `1` or `on`, in any letter case) on every server once every server runs this version, without `STORAGE_ENCRYPTION_REQUIRE_V2`, and restart them.
While `STORAGE_ENCRYPTION_REQUIRE_V2` is set, the re-seal runs only on a store that records it ([Requiring version 2](#requiring-version-2-storage_encryption_require_v2)), so the re-sealing start is made without it.
The re-seal binds each version 1 value to the record and field that hold it when it runs, so run it soon after every server runs this version.
At its start, before it serves, the first server:

1. Takes the store's write lock for one transaction.
2. Writes a complete backup of the store as it is.
3. Seals every version 1 envelope and every unsealed value as `v2` for the place it is stored in, keeps every `v2` value that already opens there, and leaves a malformed value, or a `v2` value that opens nowhere, exactly as it is, naming it in the log.
   A version 1 envelope that does not open under the key in use stops the run here, as described below, and so does a connection of an engine the server does not serve that holds a value only its engine can seal.
4. Records in `storage_meta` (`credential_envelope = v2`) that version 1 is retired, and commits.

From then on a version 1 or unsealed value is refused by name, as `retired`, and omitted like any value that does not open.

Every other server that starts while the first holds the lock waits for it, finds the store retired, and logs that no stored credential was read or re-sealed and nothing was backed up.
Then remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2=true`, and start again ([Requiring version 2](#requiring-version-2-storage_encryption_require_v2)).
A store that is already retired is never re-sealed or backed up again, but while the variable is set without `STORAGE_ENCRYPTION_REQUIRE_V2`, every start that finds no `credential_envelope` row re-seals the store as it is then.

The re-seal opens each value with the key the server runs with.
It derives that key before it reads anything, so a server with no usable key material refuses the start by name, reads and writes no stored credential, and backs nothing up.

A well-formed version 1 envelope, a connection value or an account's second factor, that does not open under the key in use was most likely sealed under another key, and once version 1 is retired that key could not open it again.
So the re-seal refuses: it rolls back, the store is as it was, and the start stops with a banner that names each such value, as `<owner> <connection id> <field>` or `<email> <field>`, and says that the key in use is likely not the one that sealed them.
Start again with the key that sealed them, `STORAGE_ENCRYPTION_KEY`, or `JWT_SECRET` when it is unset.

To retire version 1 anyway, start with `STORAGE_ENCRYPTION_RESEAL=leave-unopened` (any letter case).
The re-seal then leaves those values exactly as they are, names them on a line of their own, and retires version 1.
They stay unreadable: a version 1 value among them is refused as `retired` from then on, even once the key that sealed it is back, and a second re-seal finds nothing to do, because the store is already retired.
Such a value comes back only in one of two ways:

- Stop every server, restore the key that sealed it, delete the `credential_envelope` row of `storage_meta` (schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set), and start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set.
  The re-seal then opens it and loses nothing, except values the servers sealed under the other key in between.
  Then remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2` again, and start again.
  Deleting the row accepts every version 1 value in the store again on a server without `STORAGE_ENCRYPTION_REQUIRE_V2`, so make the re-sealing start the next one; a server with it refuses to start until the store records the re-seal again.
- Or restore the re-seal's backup ([Downgrading](#downgrading) gives the steps), start once with that key, `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then set `STORAGE_ENCRYPTION_REQUIRE_V2` again; every change made since the backup is lost.

A connection whose engine the server does not serve, because its provider package is missing or refused, is left as it is, since only its engine says which of its fields are credentials and what its sealed values are bound to.
When it holds a version 1 value or unsealed text, in one of core's secret fields or in a field only its engine classifies, the re-seal refuses as well: once version 1 is retired, that value would be refused as `retired` even after its engine is served again, and the next save of that connection list would drop it.
The banner names each such connection by its owner, id and stored type, and each such value by its field and shape, never the value.
Start again with `STORAGE_ENCRYPTION_RESEAL` still set once every engine named is served, or once those connections are deleted; `leave-unopened` does not lift this refusal.
To start without re-sealing, remove `STORAGE_ENCRYPTION_RESEAL`: version 1 stays accepted and nothing is lost.

A malformed value and a `v2` value that opens nowhere are not changed by retirement, so they never stop the run: they are always left as they are and named.

The backup:

| Provider | Backup | Where |
|----------|--------|-------|
| `sqlite` | `VACUUM INTO` a standalone database file, taken on a second connection under the re-seal's write lock, and created first with the store file's own permission bits, so it is no more readable than the store | `<STORAGE_SQLITE_PATH>.pre-reseal-<UTC yyyymmddThhmmssZ>`, beside the store file |
| `postgres` | `CREATE TABLE <table>_pre_reseal_<stamp> AS TABLE <table>` for all nine store tables, inside the re-seal transaction | In the store's own schema (`STORAGE_POSTGRES_SCHEMA` when set), for example `user_storage_pre_reseal_20261122t053000z` |

The start refuses, with a banner and exit status 1, when:

- the value is anything other than `true`, `1`, `on`, `leave-unopened`, `false`, `0`, `off` or empty, because a requested re-seal that cannot be read must not be skipped;
- `STORAGE_PROVIDER` is `local`, which has no server store;
- `STORAGE_ENCRYPTION_REQUIRE_V2` is set and the store holds no `credential_envelope` row: the re-seal does not run, no stored credential is read or written, and nothing is backed up ([Requiring version 2](#requiring-version-2-storage_encryption_require_v2));
- the store cannot be opened, or its `credential_envelope` row holds a value this version does not know;
- the server has no usable key material;
- the backup cannot be written (a target that already exists, a directory the process cannot write, or an in-memory SQLite store);
- a version 1 value does not open under the key in use, unless the value is `leave-unopened`;
- a connection of an engine the server does not serve holds a version 1 value or unsealed text, in one of core's secret fields or in a field only its engine classifies, whatever the value is;
- an element of a `connections` row cannot be re-sealed, or a row the re-seal must write back cannot be serialized, for example because an element nests deeper than the serializer goes: the banner names the owner and the element, so remove or repair that element and start again;
- anything else fails during the re-seal.

A refusal before the re-seal's transaction reads and writes no stored credential and backs nothing up, and a failure inside it rolls every change back.
Opening the store, as every start does first, creates the tables this version adds when they are missing, so a refused start can leave them, empty, in a store an earlier version wrote.
A database connection lost during the commit can lose only the answer to a commit that happened, so the banner does not claim that the store is unchanged.
Start again with the variable still set: that run reports the store's state, retired already or re-sealed now.

The log lines, at warning level:

```
STORAGE_ENCRYPTION_RESEAL: backed up the store to <backup>, re-sealed N value(s) and kept M already sealed for their place; version 1 is retired.
STORAGE_ENCRYPTION_RESEAL: left N value(s) as they were, because they open nowhere here: <entry>, ... They are malformed, or sealed as v2 for another place or under another key, which retiring version 1 does not change.
STORAGE_ENCRYPTION_RESEAL: left N version 1 value(s) as they were, because they do not open under the key in use and STORAGE_ENCRYPTION_RESEAL is leave-unopened: <entry>, ... <what to do>
STORAGE_ENCRYPTION_RESEAL: left N value(s) as they were, because they are not text, sit beside a value sealed as v2, or belong to a connection whose engine this server does not serve: <entry> (<reason>), ...
STORAGE_ENCRYPTION_RESEAL: left N row(s) or element(s) unread, because they are not connections or nest too deep to bind: <entry>, ...
STORAGE_ENCRYPTION_RESEAL: remove it now, and start with STORAGE_ENCRYPTION_REQUIRE_V2=true from now on; while STORAGE_ENCRYPTION_RESEAL is set without STORAGE_ENCRYPTION_REQUIRE_V2, every start that finds no credential_envelope row re-seals the store as it is then.
```

The second to fifth lines appear only when they have something to name, and the third only with `leave-unopened`.
On a store that records the re-seal already, `STORAGE_ENCRYPTION_RESEAL: this store retired version 1 already, so no stored credential was read or re-sealed and nothing was backed up.` takes the place of the first five, and the last line follows it.
On the second and third lines an entry is `<owner> <connection id> <field>` for a connection value, or `<email> <field>` for an account's second factor (`totpSecret` or `totpPending`).
On the fourth an entry is always a connection value, `<owner> <connection id> <field>`, and its reason is `not-text`, `mixed` or `engine-unserved`.
On the fifth an entry is `<owner> connections` for a row whose data is not a JSON list, or `<owner> connections[<index>]` for one element of the list.

How to set it:

| Channel | Where |
|---------|-------|
| Docker, Docker Compose | `-e STORAGE_ENCRYPTION_RESEAL=true`, or the service's `environment` |
| `npx @libredb/studio`, packages | The environment of the process |
| Helm chart | An `extraEnv` entry added after the ones you already have; no chart change is needed |

On the Helm chart, add the entry to the `extraEnv` list in your values file, beside the entries already there:

```yaml
extraEnv:
  # ...the entries you already have, such as STORAGE_ENCRYPTION_KEY...
  - name: STORAGE_ENCRYPTION_RESEAL
    value: "true"
```

A release installed with `--set`, as the chart README installs `STORAGE_ENCRYPTION_KEY` at `--set 'extraEnv[0]...'`, keeps its values in the release and has no values file.
Write them to one with `helm get values <release> -o yaml > values.yaml`, add the entry to its `extraEnv` list, and upgrade with `-f values.yaml`.
Do not set it with `--set 'extraEnv[0]...'`: an index overwrites the entry at that index, which is where the chart README's install puts `STORAGE_ENCRYPTION_KEY`.
With `--reuse-values`, any `--set` of an `extraEnv` index replaces the whole stored list, because Helm replaces a list whole when it merges values, so every earlier entry is dropped.
Either way the re-sealing start can run without `STORAGE_ENCRYPTION_KEY`, under a key derived from `JWT_SECRET`, which opens none of the stored values.
Before that start, check that the Deployment the upgrade renders still carries every entry you set: run the same `helm upgrade` with `--dry-run`, or `helm template` with the same values, and read the container's `env`.
`helm get manifest` shows only what is already deployed, so it cannot check a start before it begins.

### Requiring version 2 (`STORAGE_ENCRYPTION_REQUIRE_V2`)

With `STORAGE_ENCRYPTION_REQUIRE_V2=true` (also `1` or `on`, in any letter case), a server reads no version 1 or unsealed value, whatever the store's `storage_meta` holds.
Such a value is refused as `retired` and omitted, as after the re-seal.
The re-seal is the one step that converts such values: it seals each one as `v2` for the record and field that hold it when it runs.

At its start, before it serves and before any re-seal step, a server with the setting opens the store and refuses the start by name unless the store holds the `credential_envelope = v2` row.
While the setting is set, the re-seal runs only on a store that records it, where it has nothing to do.
So with `STORAGE_ENCRYPTION_RESEAL` set too, a store with the row starts and logs that no stored credential was read or re-sealed and nothing was backed up, and a store without it is refused before any stored credential is read or written and before any backup.
A store this version created or re-sealed holds that row.
It is missing from a store that was never re-sealed, from one restored from a copy taken before its re-seal, and from one whose row was deleted, as the recovery steps in [Re-sealing the store](#re-sealing-the-store) and [Downgrading](#downgrading) do.
If the store was re-sealed before, restore it from a backup taken after that re-seal.
To re-seal a store whose contents you know, such as one you restored on purpose, start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2` again, and start again.
`STORAGE_ENCRYPTION_RESEAL` must not stay set: while it is set without `STORAGE_ENCRYPTION_REQUIRE_V2`, every start that finds no row re-seals the store as it is then.
A process that opens the store without that start step refuses a store with no row by name as well, whatever `STORAGE_ENCRYPTION_RESEAL` says.

Unset, empty, `false`, `0` and `off` leave it unset, and then the store's row decides, as before.
A server that finds the row but not the setting logs one warning at its first use of the store: the retirement is recorded only in that row, so set `STORAGE_ENCRYPTION_REQUIRE_V2=true` and start again.
Any other value refuses the start by name, and so does setting it with `STORAGE_PROVIDER=local`, which has no server store.
It is set on each channel the way `STORAGE_ENCRYPTION_RESEAL` is, above.

### Upgrading to envelope v2

In this order:

1. Back up the store as usual.
   This version writes `v2` from its first save, which an older version cannot read, so this backup is the only one an older version reads in full.
   For SQLite, stop the server and copy the store file together with its `-wal` file, or take a consistent copy while it runs with `sqlite3 <store file> ".backup <copy>"`: the `-wal` file holds committed changes that are not yet in the store file.
2. Upgrade every server, stopping the old servers before new ones start (see below).
3. Once no older server runs, start every server with `STORAGE_ENCRYPTION_RESEAL=true`, without `STORAGE_ENCRYPTION_REQUIRE_V2`.
   The first start backs up, re-seals and retires version 1; the others wait on the lock and find nothing to do.
   Start it with every provider package the stored connections need served: a connection of an engine the server does not serve that holds a version 1 or unsealed value refuses the re-seal ([Re-sealing the store](#re-sealing-the-store)).
4. Remove `STORAGE_ENCRYPTION_RESEAL`, set `STORAGE_ENCRYPTION_REQUIRE_V2=true`, and start every server again.
   Every start then checks that the store records version 1 as retired, and refuses the start if it does not.
   `STORAGE_ENCRYPTION_RESEAL` must not stay set: while it is set without `STORAGE_ENCRYPTION_REQUIRE_V2`, every start that finds no `credential_envelope` row re-seals the store as it is then.
5. Keep the re-seal's backup until a downgrade is out of the question, and as protected as the store until then: it holds every credential of the store, version 1 values among them.
   Once a downgrade is ruled out, drop the PostgreSQL backup tables (`DROP TABLE` each `*_pre_reseal_*` table), or move the SQLite backup file off the server's volume.

The chart's SQLite deployment runs one replica and stops the old pod before the new one starts, so the two versions never serve one store together.
With `config.storageProvider=postgres` and no volume claim, the chart uses the default rolling update, which starts the new pod before it stops the old one, with one replica too.
Several replicas roll one by one.
So for a while both versions serve the same store:

- A new server reads version 1 and unsealed values, and writes `v2`.
- An old server omits a `v2` value as undecryptable, with its key-rotation warning.
  A browser that loaded its connections from an old server and then saves a connection drops that value for good.
- An account that a new server wrote cannot finish a TOTP sign-in on an old server, and an account change an old server makes in that window writes an unusable factor back, which an admin clears.

So stop the old servers before new ones start, for example `kubectl scale deployment <name> --replicas=0`, upgrade, then scale back.
`helm rollback` to a chart of an older version after the first save has the same effect, so roll back only as [Downgrading](#downgrading) says.

A process reads the store's envelope state once, at its first use of the store.
A server that started before another one re-sealed keeps accepting version 1 until it restarts, which is why steps 3 and 4 restart every server.

#### Downgrading

Every value this version wrote, through any save, any account change or the re-seal, is unreadable to an older version: the field is omitted and the next save drops it, and an account with a second factor is locked until an admin clears it (the environment admin through `ADMIN_PASSWORD_RESET`).
Only the backup taken in step 1, before the upgrade, is fully readable by an older version.
An older version does not read `STORAGE_ENCRYPTION_REQUIRE_V2`.
The re-seal's backup is not: a save seals every secret of the connections it writes and an account change seals both factors, so the re-seal's backup already holds `v2` for every connection saved and every account changed between the upgrade and the re-seal.

To downgrade, stop every server, then choose:

- Restore the step 1 backup: every change made since the upgrade is lost, and the older version reads everything the backup holds.
  On PostgreSQL, unless the database is recreated, delete the `credential_envelope` row before the older version serves, with the command under "Restore nothing": a dump taken before the upgrade has no `storage_meta`, and restoring it into the existing database keeps the row, `pg_restore --clean` included, which drops only the objects the dump holds.
  The restored store holds no row, so under `STORAGE_ENCRYPTION_REQUIRE_V2` a later start of this version is refused until the store is re-sealed again: one start with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then `STORAGE_ENCRYPTION_REQUIRE_V2` again.
- Restore the re-seal's backup: every change made since the re-seal is lost, and the older version omits what this version wrote as `v2` before the re-seal.
  The backup holds no `credential_envelope` row, so under `STORAGE_ENCRYPTION_REQUIRE_V2` a later start of this version is refused until the store is re-sealed again: one start with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then `STORAGE_ENCRYPTION_REQUIRE_V2` again.
- Restore nothing: the older version omits every `v2` value.
  The store's `storage_meta` still records that version 1 is retired, and the older version does not read that table, so delete the row before it serves: `DELETE FROM storage_meta WHERE key = 'credential_envelope'`, schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set, or `sqlite3 <store file> "DELETE FROM storage_meta WHERE key = 'credential_envelope'"`.
  Left in place, it makes the next upgrade refuse as `retired` every version 1 value the older version writes, and that upgrade's re-seal finds nothing to do.
  Deleted, under `STORAGE_ENCRYPTION_REQUIRE_V2` the next start of this version is refused until the store is re-sealed again: one start with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then `STORAGE_ENCRYPTION_REQUIRE_V2` again.

Then start the older version.

For SQLite, the store runs in WAL mode and Studio does not close it at shutdown, so a stopped server leaves `<store file>-wal` and `<store file>-shm` beside the store file, and the `-wal` file holds committed changes.
They belong to the store being replaced: delete both before you put a backup in place of the store file, or SQLite replays them onto the restored file.
A step 1 copy taken together with its `-wal` file is restored with that file too, as `<store file>-wal`, after the live `-wal` and `-shm` are deleted: without it the restored store lacks the committed changes the file holds, possibly its tables, and Studio starts on empty tables.
Pointing `STORAGE_SQLITE_PATH` at a backup instead needs no deletion: the re-seal's `VACUUM INTO` copy and a `sqlite3 .backup` copy are single files, and a copy taken with its `-wal` file needs that file beside it, as `<backup>-wal`.

For PostgreSQL, restore every store table from the re-seal's backup in one transaction, as the role that owns the tables: children are emptied before their parents, and parents filled before their children.
With `<stamp>` the backup's suffix and every name schema-qualified when `STORAGE_POSTGRES_SCHEMA` is set:

```sql
BEGIN;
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
COMMIT;
```

Every table then holds exactly what the backup holds: an account deleted since the re-seal comes back with its rows, and one created since is gone with its passkeys.
The desired provider set goes back to the version the backup holds too, so a set applied since the re-seal is applied again from the admin screen.
The backup's `storage_meta` has no `credential_envelope` row, so version 1 is accepted again; under `STORAGE_ENCRYPTION_REQUIRE_V2` a start of this version is refused until the store is re-sealed again: one start with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then `STORAGE_ENCRYPTION_REQUIRE_V2` again.

Restoring a full snapshot taken before the re-seal also restores "version 1 accepted", so run the re-seal again after upgrading.

#### An interrupted re-seal

The re-seal is one transaction.
An error, a lost database connection or a killed process before the commit leaves every row as it was and version 1 accepted, and the start stops with the reason.
A connection lost during the commit itself can lose only the answer to a commit that happened, so the banner says that the run did not complete, not that the store is unchanged.
A SQLite run that stopped after its backup was written leaves that file, a copy of the store as it was; delete it or keep it.
A run the re-seal itself refuses, over a version 1 value the key in use does not open or a row it cannot handle, leaves no backup on either provider, so a start refused again and again adds none.
Fix the cause and start again with `STORAGE_ENCRYPTION_RESEAL` still set: that run reports the store's state, retired already or re-sealed now.
On PostgreSQL the re-seal blocks writes, not reads, for its duration; a start probe that kills a very slow re-seal makes it roll back and run again at the next start, so for a very large store run the first re-sealing start with one replica or a longer start probe.

### Paths that change an identity field

| Path | Seals again | Why |
|------|-------------|-----|
| `PUT /api/storage/connections`: the connection dialog's save and edit, duplicate, import, client-side migrations, editable seed copies | Yes | The browser holds the plaintext `GET /api/storage` returned and sends whole records; each value is sealed for the record as written. A connection whose engine was not served when it was read reached the browser as stored, and its sealed values come back sealed: the server opens each one it holds at that place and seals it for the record as written ([Where a sealed value opens](#where-a-sealed-value-opens)) |
| `POST /api/storage/migrate` | Yes | The same, for a whole localStorage dump |
| The re-seal | Yes | Each value is sealed for the record as stored |
| Account insert and update | Yes | Each factor is sealed for the account's email; an account's email never changes |
| Server code that edits stored connections | None exists | Such code must seal again from the plaintext it opened (`src/lib/storage/secret-fields.ts` says so) |
| Edits outside Studio: SQL, a file edit, a partial restore | No, by design | The value is omitted and named until the user enters it again |
| Turning governance or OpenShift sign-in on or off, an OIDC email change without governance | Not applicable | Rows are not moved between owners; the user starts over under the new owner key, and the old rows stay bound to the old one ([Governance Mode](#governance-mode)) |
| A browser holding a record without its secret, because it was omitted on read, saves an edit | Nothing to seal | The omitted value is lost on that write, as an undecryptable one is |
| A server of an older version during a mixed rollout | No, it writes version 1 | Accepted until the re-seal retires version 1; the upgrade order above prevents it |

### What this does not protect

- **Browser `localStorage` is not encrypted.** It is the rendering source and it holds the same
  credentials in the clear. That is a deliberate product decision (it is what lets Studio work
  without a master password), and it is why cross-site scripting is treated as a top-severity
  issue in this project rather than a session-theft issue. It applies to every field above alike:
  a key-pair private key and its passphrase sit in the same connection object, so for anyone who
  can read this browser's storage an encrypted key is no better protected than an unencrypted one,
  exactly as an SSH key and its passphrase are. The connection dialog does not draw a saved key
  again (it shows that one is entered, with Show key and Replace key), which keeps it off a screen
  share; it does not change what the browser stores.
- **A read returns the credentials to their owner in plaintext.** `GET /api/storage` hands the signed-in owner each sealed value that opens, because the connection dialog redisplays a saved password for editing and reuse.
- **Anyone who can read the server's environment can read the credentials.** The key lives there.
  This protects a stolen database file or dump on its own; it is not a vault.
- **For `STORAGE_PROVIDER=sqlite` with no `STORAGE_ENCRYPTION_KEY` set, a backup or volume snapshot
  is NOT protected.** The fallback key derives from `JWT_SECRET`, persisted in
  `<data dir>/auth-bootstrap.json`, the same directory `STORAGE_SQLITE_PATH` puts the database
  file in, and the one directory the Helm chart mounts as a single `/app/data` volume. A snapshot
  of that volume carries the ciphertext and the key that opens it side by side. Set
  `STORAGE_ENCRYPTION_KEY` from outside that volume (a Kubernetes Secret, an environment variable
  your orchestrator supplies) to close this: once the key is not itself part of the backup, a
  snapshot is genuinely useless without it. `STORAGE_PROVIDER=postgres` does not share this
  exposure by default, because the key material lives in the app's own filesystem, a volume
  separate from the database that gets backed up.
- **`GET /api/storage` returns credentials in plaintext to their authenticated owner.** It has to:
  the app must be able to redisplay a saved password for editing.
- **Readable fields are neither sealed nor authenticated.**
  The binding protects the sealed values: a change to an identity field outside Studio makes that connection's sealed values unreadable rather than sending them on, but it does not make `host`, `name` or any other readable field tamper-proof.

---

## Environment Variables Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `STORAGE_PROVIDER` | No | `local` | `local`, `sqlite`, or `postgres` |
| `STORAGE_SQLITE_PATH` | No | `./data/libredb-storage.db` | Path to SQLite file. Directory and file are auto-created. |
| `STORAGE_POSTGRES_URL` | **Yes** (postgres mode) | none | PostgreSQL connection string. **No default: the app will error without it.** |
| `STORAGE_POSTGRES_SCHEMA` | No | unset | Schema that holds the storage tables, such as `studio`. The schema must exist. Unset keeps the tables unqualified. See [A Named Schema](#a-named-schema-storage_postgres_schema). |
| `STORAGE_ENCRYPTION_RESEAL` | No | unset | `true`, `1` or `on` re-seals every stored credential at start, after a complete backup, and retires version 1 envelopes, refusing over a version 1 value the key in use does not open and over a version 1 or unsealed value of a connection whose engine the server does not serve; `leave-unopened` retires version 1 over the first kind only. Set it for one start without `STORAGE_ENCRYPTION_REQUIRE_V2`, then remove it. See [Re-sealing the store](#re-sealing-the-store). |
| `STORAGE_LEGACY_OWNER_PROOF` | No | unset | With OIDC sign-in, which email claim of an ID token proves that rows an earlier release filed under that address are the user's: `verified-email`, or `email` for one with no `email_verified` too. Unset, an administrator confirms each one. See [Rows filed under an earlier key](#rows-filed-under-an-earlier-key). |
| `STORAGE_ENCRYPTION_REQUIRE_V2` | No | unset | `true`, `1` or `on` reads no version 1 or unsealed value whatever the store records, and refuses the start unless the store records version 1 as retired, checked before any re-seal step, so the re-seal runs only on a store that records it; the re-seal stays the one step that converts such values. Set it for every start after the re-sealing one. See [Requiring version 2](#requiring-version-2-storage_encryption_require_v2). |

> These are **server-side only** variables (no `NEXT_PUBLIC_` prefix). The client discovers the mode at runtime via `GET /api/storage/config`. This means one Docker image works for all modes. See [Why Not `NEXT_PUBLIC_*`?](#why-not-next_public_) for the rationale.

### Default Behavior Summary

| Mode | Config needed | What's auto-created |
|------|--------------|---------------------|
| `local` | Nothing | N/A (browser localStorage) |
| `sqlite` | Just `STORAGE_PROVIDER=sqlite` | Directory + DB file + WAL mode + table |
| `postgres` | `STORAGE_PROVIDER=postgres` + `STORAGE_POSTGRES_URL` | Table only (database must exist) |

---

## Health Check

Check if the storage backend is reachable:

```bash
# Storage mode info (always works, no auth needed)
curl http://localhost:3000/api/storage/config

# Full data fetch (requires auth cookie)
curl -b cookies.txt http://localhost:3000/api/storage
```

---

## Troubleshooting

### "Data not syncing to server"

1. Check storage mode: `curl http://localhost:3000/api/storage/config`
2. Make sure the response shows `"serverMode": true`
3. Check the browser console for sync warnings (their messages start with `StorageSync`)

### Store Outage: 503 "ACCOUNT_STORE_UNAVAILABLE"

When `STORAGE_PROVIDER=sqlite` or `postgres`, each authenticated request checks that the session's account remains active and permitted in the account store. If the store suffers an outage (e.g. PostgreSQL is unreachable or SQLite is locked):

- **Three surfaces answer 503**: they call `readSession()` and return `{ "error": "Account store unavailable", "code": "ACCOUNT_STORE_UNAVAILABLE" }` with no permission-denial audit and without touching the cookie:
  1. `guardRoute` (`src/lib/api/require-session.ts`): protects all database, query, admin, and AI routes.
  2. `GET /api/auth/me` (`src/app/api/auth/me/route.ts`): the browser polls this to establish session state.
  3. `/api/mcp` (`src/app/api/mcp/route.ts` via `mcpTokenOwnerAllowed`): the MCP bearer-token route.

- **Other routes that call `getSession()` directly** still receive `null` under its non-throwing contract and answer `401`. These are routes that bypass `guardRoute` and check the session themselves (e.g. `GET /api/connections/managed`, which the editor calls on load).

- The browser's session cookie is **preserved** throughout. Verified with a valid cookie against a mocked storage outage: the browser did not loop to `/login` because `/api/auth/me` answered 503, not 401, so the client-side `AUTH_REQUIRED` redirect guard did not fire (#1942).

- Once the store recovers, client requests resume immediately without requiring the user to sign in again.

### SQLite: "SQLITE_CANTOPEN"

- The directory in `STORAGE_SQLITE_PATH` must be writable by the app process
- In Docker, make sure the volume is mounted correctly

### PostgreSQL: "STORAGE_POSTGRES_URL is required"

- You set `STORAGE_PROVIDER=postgres` but didn't provide `STORAGE_POSTGRES_URL`
- Unlike SQLite, PostgreSQL has **no default**: a connection string is always required
- Fix: add `STORAGE_POSTGRES_URL=postgresql://user:pass@host:5432/dbname` to your env

### PostgreSQL: "schema studio does not exist"

- `STORAGE_POSTGRES_SCHEMA` names a schema the database does not have, and Studio never creates one
- Fix: run the `CREATE SCHEMA ... AUTHORIZATION ...` statement the message prints, as a role allowed to create schemas

### PostgreSQL: "Connection refused"

- Verify `STORAGE_POSTGRES_URL` is correct and the database is reachable
- In Docker Compose, use the service name (`db`) as the host, not `localhost`
- Check that the PostgreSQL container is healthy: `docker-compose ps`

### PostgreSQL: "server does not support SSL connections"

- Your PostgreSQL server does not accept SSL, but SSL is enabled in the connection URL
- Fix local setups by adding `?sslmode=disable` to `STORAGE_POSTGRES_URL`
- For managed cloud PostgreSQL, use `?sslmode=require`

### "Data disappeared after switching modes"

- Switching from server mode **back** to local mode doesn't pull data from the server
- Local mode only reads from localStorage
- To recover: switch back to server mode, the data is still in the database

### "My connection passwords are blank after a restart"

Look for this line in the server log:

```
Stored connection secrets could not be decrypted: 3 field(s) were omitted: c1 password (unopenable), c1 sshTunnel.password (unopenable), c2 password (unopenable). ...
```

The line names each omitted value by its connection id, its field and the reason.
For `unopenable`, the encryption key changed, or the value is not stored in the place it was sealed for (see [Where a sealed value opens](#where-a-sealed-value-opens)).
For `retired`, see the next entry.
For `mixed`, `not-text` and `unbindable`, the record was changed outside Studio (see the rules in [Where a sealed value opens](#where-a-sealed-value-opens)): re-enter the credential, or for `unbindable` delete the connection and create it again.

The encryption key changes when `JWT_SECRET` is rotated (and `STORAGE_ENCRYPTION_KEY` is not set), when `STORAGE_ENCRYPTION_KEY` itself changes, or when the data directory holding `auth-bootstrap.json` was not persisted so a fresh `JWT_SECRET` was generated on start.

Restore the previous key and restart **before** using the app: see [Rotating a key invalidates stored credentials](#rotating-a-key-invalidates-stored-credentials).
If the key is gone, re-enter the affected passwords; everything else about the connection is intact.
Until then Agent, Plan and MCP refuse such a connection, naming the field to enter again.

### "Values refused as retired after the re-seal"

The warning line names a value with the reason `retired`, or an account's second factor stops working with `(retired)` in the log.
The value is a version 1 envelope or an unsealed value, which the store refuses since `STORAGE_ENCRYPTION_RESEAL` retired version 1, or because `STORAGE_ENCRYPTION_REQUIRE_V2` is set.
It is one of these:

- A value a re-seal run with `leave-unopened` left because the key then in use did not open it: its `leave-unopened` line named it.
- A value an older server wrote after a downgrade that kept the store's `credential_envelope` row ([Downgrading](#downgrading)).
- A value written after the re-seal by a server of an older version during a mixed rollout, or by an edit outside Studio.

For the first two, the value still opens under the key that sealed it: stop every server, make sure that key is in use, delete the `credential_envelope` row of `storage_meta`, start once with `STORAGE_ENCRYPTION_RESEAL` set and `STORAGE_ENCRYPTION_REQUIRE_V2` not set, then set `STORAGE_ENCRYPTION_REQUIRE_V2` again, as [Re-sealing the store](#re-sealing-the-store) describes; under `STORAGE_ENCRYPTION_REQUIRE_V2` every start is refused until that re-seal runs.
Restoring a dump of `user_storage` taken before the re-seal, without that step, meets the same refusal.
For the third, stop every older server, then re-enter the affected credentials; an admin clears an affected second factor.

### "Duplicate data after migration"

- Migration runs once per browser (guarded by the `libredb_server_migrated` flag) and replaces each collection wholesale, so duplicates shouldn't occur
- If you do see them, check whether the same user pushed data from multiple browsers before the first migration completed

---

## Database Schema Reference

Both SQLite and PostgreSQL use the same ten tables. They are auto-created on first request, but the full DDL is provided here for reference. `storage_meta` holds facts about the store itself. `user_storage` holds each person's product data. `accounts` holds local email/password identities when the server store is on. `passkey_users`, `passkey_credentials` and `passkey_spent_challenges` hold passkeys ([PASSKEYS.md](./PASSKEYS.md)). `provider_set_versions`, `provider_set_plans` and `provider_replicas` hold the deployment's provider set ([The provider set tables](#the-provider-set-tables)). `storage_owner_claims` records which provider subject the rows filed under an earlier owner key belong to ([The owner claims table](#the-owner-claims-table)).

### SQLite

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

-- The provider set (#3539): see "The provider set tables" below.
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

-- Owner claims: see "The owner claims table" below.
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
```

### PostgreSQL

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

-- Optional: index for faster lookups by user
CREATE INDEX IF NOT EXISTS idx_user_storage_user_id ON user_storage (user_id);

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

-- The provider set (#3539): see "The provider set tables" below.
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

-- Owner claims: see "The owner claims table" below.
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
```

### Schema Explanation

| Column | Type | Description |
|--------|------|-------------|
| `user_id` | TEXT | User's email from JWT token (e.g., `admin@libredb.org`), or under governance `sub:` followed by the identity provider's subject ([Governance Mode](#governance-mode)) |
| `collection` | TEXT | Data category: `connections`, `history`, `saved_queries`, `schema_snapshots`, `saved_charts`, `active_connection_id`, `audit_log`, `masking_config`, `threshold_config`, `dismissed_seeds`, `favorite_connections`, `connection_order`, `connection_groups` |
| `data` | TEXT | JSON-serialized collection data |
| `updated_at` | TEXT / TIMESTAMPTZ | Last modification timestamp |

Each row stores **one user's one collection** as a JSON blob. Adding a new collection type requires no schema changes: just a new row.

`storage_meta` holds one row per fact about the store itself:

| `key` | `value` | Meaning |
|-------|---------|---------|
| `credential_envelope` | `v2` | The credential re-seal retired version 1 envelopes ([Re-sealing the store](#re-sealing-the-store)), or initialize created the store from nothing; no row means version 1 is still accepted, unless `STORAGE_ENCRYPTION_REQUIRE_V2` is set, which refuses version 1 whatever this row holds and refuses the start without it. Any other value was written by a newer version: this version refuses to open the store, so every request that needs it fails naming the row, while the process keeps serving and its health and readiness routes stay green, because they do not open the store. With `STORAGE_ENCRYPTION_RESEAL` set, the start itself stops on it |

The passkey tables:

| Column | Meaning |
|--------|---------|
| `passkey_users.user_handle` | The account's WebAuthn user handle: 64 random bytes, base64url, never derived from the email |
| `passkey_credentials.id` | Internal UUID; the only passkey identifier the UI, the API and the audit log carry |
| `passkey_credentials.credential_id` | The WebAuthn credential ID, unique across all accounts; never in a passkey list, a URL or the audit log |
| `passkey_credentials.public_key` | The base64url COSE public key |
| `passkey_credentials.sign_count` | The last signature counter; `BIGINT` on PostgreSQL because WebAuthn counters are unsigned 32-bit |
| `passkey_credentials.transports` | JSON array of transport hints (`ble`, `cable`, `hybrid`, `internal`, `nfc`, `smart-card`, `usb`) |
| `passkey_credentials.backup_eligible`, `backup_state` | 0 or 1: whether the passkey can sync, and whether it has |
| `passkey_credentials.rp_id` | The host name the passkey was registered under |
| `passkey_spent_challenges.challenge_hash`, `expires_at` | Lowercase hex SHA-256 of a challenge that completed a ceremony, and its token's expiry |

Timestamps are ISO-8601 `TEXT` on both engines, as on `accounts`, so rows copy between engines unchanged.
None of these columns is secret, so they are not sealed with the storage encryption key.

### The provider set tables

The provider set is the list of provider packages the whole deployment installs from the npm registry, chosen from the admin screen (#3539).
It is the deployment's, not a user's, so it has tables of its own rather than a `user_storage` collection.
Every server store creates them, whether or not the admin screen may install; local mode has no server store, so it cannot hold a set, and Studio refuses to install from the screen there.

| Column | Meaning |
|--------|---------|
| `provider_set_versions.version` | 1 for the first set; each apply writes the version above the highest, and no row is ever changed or deleted. The highest version is the desired set; no row means no set |
| `provider_set_versions.document` | The `libredb.provider-set/1` document, kept as written |
| `provider_set_versions.digest` | Lowercase hex SHA-256 of the document with its keys sorted at every level and no whitespace, the digest the installer prints |
| `provider_set_versions.author`, `created_at` | The admin who applied it, and when; the history the audit log, a ring of 1000 events per process, cannot keep |
| `provider_set_versions.action`, `subject` | `install`, `upgrade`, `remove` or `revert`, and the package name and version it was about |
| `provider_set_plans.*` | A candidate set the admin has not applied yet: its base version (0 for no set), document, digest, action, subject, the trial's report as JSON, the admin who made it, and its creation and expiry times |
| `provider_replicas.*` | One row per server process, by host name: the version and digest it runs (both empty while it runs no installed set), `serving`, `install-failed` or `stopped` (written by a graceful shutdown), a failed install as JSON (the digest that failed, each rule and sentence, and `serving: "bundled"`, since a failed install serves the bundled packages alone, [PROVIDER_HOST.md](./PROVIDER_HOST.md#installing-from-the-admin-screen)), and when it booted and last reported |

Applying a plan is one transaction: it holds the plan row, then the versions table, refuses a plan that is gone or has expired, and refuses one whose base version is no longer the highest, then writes the next version and deletes the plan.
So two admins applying at once cannot both win: the second waits, finds the version the first wrote, and plans again.
On PostgreSQL the versions table is held with `LOCK TABLE ... IN EXCLUSIVE MODE`, so reads go on during an apply; on SQLite the write lock of an immediate transaction does the same.
Writing a plan deletes the plans that expired more than the caller's cutoff ago in the same transaction, and a process deletes replica rows not seen for a day, so neither table grows.
A row holding an action, a state or a version this Studio does not know is refused by name when read, never guessed.

What the boot trusts from these tables: nothing beyond which packages.
Anyone who can write the store database can write a row, as they can already write `accounts`, so the boot reads the document again with the set reader and recomputes its digest, and refuses a row whose digest is not its document's.
Every package of the set is then verified exactly as a set from Helm values is: its integrity, its registry signature, its provenance and its catalog row, and it runs only in the installer's child admission.
The installer also reads the newest catalog and applies its withdrawals as well as those of the pinned one, so a set that pins an older catalog cannot install a withdrawn version.
Claim grants are never stored here: the grants file stays the operator's.

The removal warning reads the owner, id, name and type of every stored connection straight from the `connections` rows, without opening any sealed value, and names a row it cannot read rather than skipping it.

An older Studio never names these tables: it creates none, reads none, installs no stored set, and its re-seal backs up only the six tables it knows.
Downgrading therefore leaves the rows in place, and the replicas of the older version stop reporting, so the rollout view shows their rows as not seen since.
Upgrading again finds the rows and installs the desired set at the next start.

### The owner claims table

`storage_owner_claims` records which provider subject the `user_storage` rows filed under an earlier owner key (an email, a username or a bare subject) belong to, so they can be filed under that subject's key, `sub:` followed by the subject.
Every server store creates the table, and it is written only with OIDC sign-in and no governance: [Rows filed under an earlier key](#rows-filed-under-an-earlier-key) says by whom and when.

| Column | Meaning |
|--------|---------|
| `legacy_key` | The earlier key, the `user_id` the rows are filed under. A key that starts with `sub:` is never one |
| `issuer`, `subject` | The identity provider and its subject for the user who offered, without the `sub:` prefix |
| `display_name` | The user's display name when they offered |
| `evidence` | What in the token names the key: `subject`, `verified-email`, `email` (no marker), `unverified-email` or `username` |
| `state` | `pending`, `blocked`, `moved` or `refused` |
| `blocked_reason` | Why the last move moved nothing, naming connection ids and field paths and never a value; empty unless `blocked` |
| `offered_at`, `decided_at`, `decided_by` | When the user last offered, and when and by which administrator the claim was decided; `decided_by` stays empty for a decision no administrator made |

A claim is recorded only for a key that has rows, and only for a subject that has none under its own key, since a move into rows that exist is refused.
A later offer by the same subject refreshes the claim while it is `pending` or `blocked`, and changes nothing once it is decided.

A move is one transaction.
It files every row of the key under the subject, seals each credential again for the new key ([Where a sealed value opens](#where-a-sealed-value-opens)), marks the claim `moved`, and marks every undecided claim of another subject on that key `refused`.
A plain `UPDATE user_storage SET user_id = ...` is no substitute: a sealed credential does not open under another owner.
When a credential does not open, or a connection cannot be bound, no row moves and the claim reads `blocked` with the reason.
That covers a value the store refuses as `retired`, and a connection whose engine this server does not serve.
A blocked claim can be moved again once the cause is gone.
An administrator can also move it without the credentials that do not open: each of those is left out of its connection, which keeps every other field, and is named in the answer and the audit trail.
A connection that cannot be bound, or whose engine this server does not serve, still blocks that move.

One key moves to at most one subject, and one subject receives at most one key; the two partial unique indexes hold this for any writer.
A move is refused when the subject has rows of its own, since the two would have to be merged.
Two servers that decide the same key at once cannot both win: the second waits and reads the claim the first one settled.
On PostgreSQL every claim write holds the table with `LOCK TABLE ... IN EXCLUSIVE MODE`, so reads go on; on SQLite the write lock of an immediate transaction does the same.

A Studio of version 2.3.0 or earlier does not read this table, nor a row filed under `sub:` unless governance or OpenShift sign-in is on, so a user whose rows moved finds an empty workspace there.
If it writes rows under a moved key again, they stay there: a new offer for the key by another subject is recorded as `refused`, and the rows can only be deleted.

---

# Part 2: Architecture & Internals

This part describes the internals of the storage abstraction layer: design goals, module structure, the storage facade API, provider interface, the write-through cache, the `useStorageSync` hook lifecycle, migration flows, and the security model.

## 1. Design Goals

| Goal | Approach |
|------|----------|
| **Zero breaking changes** | All 16+ consumer components keep the same synchronous `storage.*` API |
| **Zero-config default** | `localStorage` works out of the box, no database, no env vars needed |
| **Single image, all modes** | Runtime config via env var, not build-time `NEXT_PUBLIC_*` |
| **Per-user isolation** | Server storage scoped by the session: its account in local mode, its provider subject in every other |
| **Graceful degradation** | If server is unreachable, `localStorage` continues to work |
| **Extensible** | Adding a new backend (e.g., MySQL, DynamoDB) requires one provider file and its registration in `provider-type.ts` and `factory.ts` |

---

## 2. Architecture Overview

```
┌──────────────────────────────┐
│   16+ Consumer Components    │  ← Unchanged, same sync API
│   storage.getConnections()   │
│   storage.saveConnection()   │
└──────────────┬───────────────┘
               │ sync read/write
┌──────────────▼───────────────┐
│   Storage Facade             │  ← localStorage read/write + CustomEvent dispatch
│   src/lib/storage/           │
│   storage-facade.ts          │
└──────────────┬───────────────┘
               │ CustomEvent: 'libredb-storage-change'
┌──────────────▼───────────────┐
│   useStorageSync Hook        │  ← Mounted in Studio.tsx (server mode only)
│   src/hooks/                 │
│   use-storage-sync.ts        │
└──────────────┬───────────────┘
               │ fetch (debounced 500ms)
┌──────────────▼───────────────┐
│   API Routes                 │  ← JWT auth + user scoping
│   /api/storage/*             │
└──────────────┬───────────────┘
               │
┌──────────────▼───────────────┐
│   ServerStorageProvider       │  ← Strategy Pattern
│   ┌─────────┐ ┌────────────┐ │
│   │ SQLite  │ │ PostgreSQL │ │
│   └─────────┘ └────────────┘ │
└──────────────────────────────┘
```

**Key insight:** `localStorage` is always the **rendering source** (L1 cache). The server database is the **persistent source of truth** (L2). The sync hook keeps them in sync via a write-through cache pattern.

---

## 3. Data Model

### 3.1 Collections

All application state is organized into **13 collections**, each stored as a JSON blob:

| Collection | Type | Description | Max Items |
|-----------|------|-------------|-----------|
| `connections` | `DatabaseConnection[]` | Saved database connections | none |
| `history` | `QueryHistoryItem[]` | Query execution history | 500 |
| `saved_queries` | `SavedQuery[]` | User-saved SQL/JSON queries | none |
| `schema_snapshots` | `SchemaSnapshot[]` | Schema diff snapshots | 50 |
| `saved_charts` | `SavedChartConfig[]` | Saved chart configurations | none |
| `active_connection_id` | `string \| null` | Currently active connection | none |
| `audit_log` | `AuditEvent[]` | Audit trail events | 1000 |
| `masking_config` | `MaskingConfig` | Data masking rules and RBAC | none |
| `threshold_config` | `ThresholdConfig[]` | Monitoring alert thresholds | none |
| `dismissed_seeds` | `string[]` | Seed IDs the user dismissed (deleted a `managed: false` seed copy) so it is not re-added | none |
| `favorite_connections` | `string[]` | Connection ids the user has starred | none |
| `connection_order` | `string[]` | Connection ids in the user's custom drag order | none |
| `connection_groups` | `ConnectionGroup[]` | The user's own sections in the Connections panel, in display order: `{ id, name, collapsed, connectionIds }` | none |

**A snapshot taken before the object model has no kind and no path.** `schema_snapshots` holds what
the schema list held when the snapshot was taken, and a live reading now always carries an object's
kind and its full address; a record written by an older version carries the name and the columns
only. Those records are kept and stay comparable rather than being migrated or discarded, so the
diff matches an old snapshot to a new reading BY NAME, and a diff against one cannot tell a view
from a table or two same-named objects in different schemas apart. Take a fresh snapshot to get a
baseline that carries both. Nothing is lost either way: a stored snapshot is the user's own data and
this product does not rewrite it in place.

### 3.2 Server Database Schema

Both SQLite and PostgreSQL use the same logical schema: `user_storage` holds collection-based JSON blobs, `accounts` holds the local identity registry, the provider set tables hold the deployment's provider set, and `storage_owner_claims` holds which subject an earlier owner key belongs to:

```sql
CREATE TABLE IF NOT EXISTS storage_meta (
  key        TEXT PRIMARY KEY,              -- 'credential_envelope'
  value      TEXT NOT NULL,                 -- 'v2' once the re-seal retired version 1
  updated_at TEXT/TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS user_storage (
  user_id    TEXT        NOT NULL,          -- JWT username (email)
  collection TEXT        NOT NULL,          -- 'connections', 'history', etc.
  data       TEXT        NOT NULL,          -- JSON serialized
  updated_at TEXT/TIMESTAMPTZ NOT NULL,     -- Last modification time
  PRIMARY KEY (user_id, collection)
);

CREATE TABLE IF NOT EXISTS accounts (
  email         TEXT PRIMARY KEY,  -- local login email; also the user_storage user_id
  password_hash TEXT NOT NULL,     -- scrypt encoding, never the password; for an account a launch created,
                                   --   launch-identity$<iss>$<sub> (base64url), which no password matches (LAUNCH.md)
  role          TEXT NOT NULL,     -- 'admin' or 'user'
  totp_secret   TEXT,              -- confirmed TOTP secret, sealed for this account like a connection password, or NULL
  totp_pending  TEXT,              -- enrolment not yet confirmed, sealed; login ignores it
  disabled      INTEGER NOT NULL,  -- 1 rejects login and keeps this user's rows
  session_version INTEGER NOT NULL, -- signed into each session; a change ends older sessions
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passkey_users (        -- one row per account with a passkey
  account_email TEXT PRIMARY KEY,                 -- REFERENCES accounts ON DELETE CASCADE
  user_handle   TEXT NOT NULL UNIQUE,             -- random WebAuthn user handle
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passkey_credentials (  -- one row per passkey
  id            TEXT PRIMARY KEY,                 -- internal id, the only one clients see
  credential_id TEXT NOT NULL UNIQUE,             -- WebAuthn credential ID
  account_email TEXT NOT NULL,                    -- REFERENCES passkey_users ON DELETE CASCADE
  ...                                             -- public key, counter, flags, rp_id, name, dates
);

CREATE TABLE IF NOT EXISTS passkey_spent_challenges ( -- challenges of successful ceremonies
  challenge_hash TEXT PRIMARY KEY,
  expires_at     TEXT NOT NULL                    -- purged 600 seconds after this
);

CREATE TABLE IF NOT EXISTS provider_set_versions ( -- the deployment's provider set, append only
  version  INTEGER PRIMARY KEY,                   -- the highest is the desired set
  document TEXT NOT NULL,                         -- libredb.provider-set/1, as written
  ...                                             -- digest, author, action, subject, created_at
);

CREATE TABLE IF NOT EXISTS provider_set_plans (   -- candidate sets not yet applied
  id           TEXT PRIMARY KEY,
  base_version INTEGER NOT NULL,                  -- the apply refuses once the highest version moved
  ...                                             -- document, digest, action, subject, report, author, times
);

CREATE TABLE IF NOT EXISTS provider_replicas (    -- what each server process runs
  replica TEXT PRIMARY KEY,                       -- host name
  ...                                             -- running version and digest, state, detail, booted_at, seen_at
);

CREATE TABLE IF NOT EXISTS storage_owner_claims ( -- which subject an earlier owner key's rows belong to
  legacy_key TEXT NOT NULL,                       -- the user_id the rows are filed under
  subject    TEXT NOT NULL,                       -- they move to the key sub:<subject>
  state      TEXT NOT NULL,                       -- pending, blocked, moved or refused
  ...                                             -- issuer, display name, evidence, blocked reason, times, decider
  PRIMARY KEY (legacy_key, subject)
);
```

`user_storage` is intentionally simple:
- **No schema migrations** needed when adding new collections
- **One row per user per collection**: efficient upsert
- **JSON blobs** keep the server storage schema-agnostic

> The full per-dialect DDL (with defaults and the recommended index) is in [Database Schema Reference](#database-schema-reference) in Part 1.

### 3.3 localStorage Keys

Each collection maps to a `libredb_`-prefixed localStorage key:

```
connections       → libredb_connections
history           → libredb_history
saved_queries     → libredb_saved_queries
schema_snapshots  → libredb_schema_snapshots
saved_charts      → libredb_saved_charts
active_connection_id → libredb_active_connection_id
audit_log         → libredb_audit_log
masking_config    → libredb_masking_config
threshold_config  → libredb_threshold_config
dismissed_seeds   → libredb_dismissed_seeds
favorite_connections → libredb_favorite_connections
connection_order  → libredb_connection_order
connection_groups → libredb_connection_groups
```

---

## 4. Module Structure

```
src/lib/storage/
├── index.ts              # Barrel export, preserves @/lib/storage import path
├── types.ts              # StorageData, StorageCollection, ServerStorageProvider, PasskeyStore, ProviderSetStore, OwnerClaimStore
├── local-storage.ts      # Pure localStorage CRUD (SSR-safe)
├── storage-facade.ts     # Public storage object with domain methods
├── provider-type.ts      # getStorageProviderType(), import-free so the proxy can read it
├── factory.ts            # Env-based provider instantiation (singleton)
├── owner-key.ts          # storageOwnerKey(): the user_id a session's rows are filed under
├── session-owner.ts      # That key for a storage route, or why the caller gets no server storage yet
├── owner-refusal.ts      # The two refusals, STORAGE_OWNER_PENDING and STORAGE_OWNER_ISSUER
├── legacy-owner.ts       # The earlier keys an ID token names, and what a sign-in offers and moves
├── legacy-owner-preflight.ts # STORAGE_LEGACY_OWNER_PROOF at start
├── owner-decisions.ts    # What an administrator lists and decides of earlier keys
├── owner-sentences.ts    # Why the store refused a decision, for the route and the tab
├── owner-audit.ts        # The storage_owner_claim audit events
├── owner-claim-row.ts    # storage_owner_claims rows, and the rules both providers decide a claim by
├── passkey-row.ts        # passkey_credentials row to StoredPasskey, refusing a malformed row
├── provider-set-row.ts   # provider set rows, refusing an unknown value, and the connection engine listing
├── secret-fields.ts      # Which connection fields are secret or identity, and the one walk over them
├── encryption.ts         # The key, and sealSecret / openSecret / readStoredSecret under a binding
├── envelope-binding.ts   # Where a v2 envelope opens: owner, record, field and identity digest
├── envelope-claim.ts     # isEnvelopeClaim(): the version-tag shape rule, import-free
├── connection-secrets.ts # Seals, opens and re-seals a connection list for its owner, or for a new one
├── encrypting-provider.ts # withCredentialEncryption(): the decorator the factory installs
├── envelope-settings.ts  # STORAGE_ENCRYPTION_RESEAL and STORAGE_ENCRYPTION_REQUIRE_V2, parsed
├── reseal.ts             # resealStore(): the operator re-seal's rule for each stored value
├── reseal-at-boot.ts     # STORAGE_ENCRYPTION_RESEAL and STORAGE_ENCRYPTION_REQUIRE_V2 at start
└── providers/
    ├── sqlite.ts         # better-sqlite3 implementation
    └── postgres.ts       # pg (Pool) implementation

src/hooks/
└── use-storage-sync.ts   # Write-through cache hook

src/app/api/storage/
├── config/route.ts       # GET: storage mode discovery (public)
├── route.ts              # GET: fetch all user data (auth required)
├── [collection]/route.ts # PUT: update single collection (auth required)
├── owner/route.ts        # GET: the caller's own earlier keys (auth required)
└── migrate/route.ts      # POST: localStorage → server migration (auth required)
```

---

## 5. Local Storage Layer

**File:** `src/lib/storage/local-storage.ts`

Pure, side-effect-free localStorage CRUD with SSR safety:

```typescript
// All operations check isClient() before accessing localStorage
export function readJSON<T>(collection: string): T | null;
export function writeJSON(collection: string, data: unknown): boolean;  // false on failure (e.g. QuotaExceededError)
export function readString(collection: string): string | null;
export function writeString(collection: string, value: string): boolean; // false on failure
export function remove(collection: string): void;
export function getKey(collection: string): string;  // → 'libredb_' + collection
```

- Every function is guarded by `isClient()`, safe to call during SSR (returns `null` / no-op)
- JSON parse failures return `null` instead of throwing

---

## 6. Storage Facade

**File:** `src/lib/storage/storage-facade.ts`

The public `storage` object provides the same **synchronous API** that all 16+ consumer components use. Every mutation method:

1. Writes to `localStorage` (immediate)
2. Dispatches a `CustomEvent('libredb-storage-change')` with the collection name and data

```typescript
// Example: saving a connection
storage.saveConnection(conn);
// 1. Reads existing connections from localStorage
// 2. Upserts by ID
// 3. Writes back to localStorage
// 4. Dispatches CustomEvent({ collection: 'connections', data: updatedList })
```

### Public API

| Category | Methods |
|----------|---------|
| **Connections** | `getConnections()`, `saveConnection(conn)`, `deleteConnection(id)`, `getDismissedSeeds()`, `getFavoriteConnectionIds()`, `toggleFavoriteConnection(id)`, `getConnectionOrder()`, `setConnectionOrder(order)` |
| **History** | `getHistory()`, `addToHistory(item)`, `clearHistory()` |
| **Saved Queries** | `getSavedQueries()`, `saveQuery(query)`, `deleteSavedQuery(id)`, `importSavedQueries(queries)` |
| **Schema Snapshots** | `getSchemaSnapshots(connId?)`, `saveSchemaSnapshot(snap)`, `deleteSchemaSnapshot(id)` |
| **Charts** | `getSavedCharts()`, `saveChart(chart)`, `deleteChart(id)` |
| **Active Connection** | `getActiveConnectionId()`, `setActiveConnectionId(id)` |
| **Audit Log** | `getAuditLog()`, `saveAuditLog(events)` |
| **Masking Config** | `getMaskingConfig()`, `saveMaskingConfig(config)` |
| **Threshold Config** | `getThresholdConfig()`, `saveThresholdConfig(thresholds)` |

All read methods are **synchronous**: they read from `localStorage` only. No network calls.

---

## 7. Server Storage Providers

### 7.1 Provider Interface

**File:** `src/lib/storage/types.ts`

```typescript
interface ServerStorageProvider extends PasskeyStore, ProviderSetStore, OwnerClaimStore {
  initialize(): Promise<void>;
  getAllData(userId: string): Promise<Partial<StorageData>>;
  getCollection<K extends StorageCollection>(
    userId: string, collection: K
  ): Promise<StorageData[K] | null>;
  setCollection<K extends StorageCollection>(
    userId: string, collection: K, data: StorageData[K]
  ): Promise<void>;
  mergeData(userId: string, data: Partial<StorageData>): Promise<void>;
  isHealthy(): Promise<boolean>;
  close(): Promise<void>;
  listAccounts(): Promise<StoredAccount[]>;
  getAccount(email: string): Promise<StoredAccount | null>;
  insertAccount(account: StoredAccount): Promise<void>; // first removes passkey rows left under that email
  // Writes only while the row still has options.expected (the version the caller read), else
  // AccountWriteConflict; resolves to the number of passkeys removed (clearPasskeys).
  updateAccount(account: StoredAccount, options: AccountUpdateOptions): Promise<number>;
  deleteAccount(email: string, options?: AccountWriteOptions): Promise<void>; // also user_storage rows; passkeys cascade
  // storage_meta's credential_envelope: no row is "v1-accepted", "v2" is "v1-retired", any other value throws.
  readEnvelopeState(): Promise<CredentialEnvelopeState>;
  // The operator re-seal in one transaction under the write lock: a complete backup named with backupLabel, then
  // each connections row and each account's factors through rewrite, then the marker; "already-retired" reads nothing.
  rewriteStoredCredentials(
    rewrite: StoredCredentialRewrite, backupLabel: string
  ): Promise<StoredCredentialRewriteResult>;
}

// What the credential decorator wraps; both shipped providers are one. Every connection list is written through it.
interface SealableStorageProvider extends ServerStorageProvider {
  // mergeData in one transaction holding the write lock on the user's connections row: `connections` is called
  // inside it, before anything is written, with that row's text as stored (null when there is none); a throw from it
  // writes nothing and is rethrown.
  mergeOverStoredConnections(
    userId: string,
    data: Omit<Partial<StorageData>, "connections">,
    connections: (stored: string | null) => DatabaseConnection[]
  ): Promise<void>;
  // moveOwnerRows below, with the connections row sealed again by `reseal` inside the transaction, or blocked by it.
  moveResealedOwnerRows(move: OwnerRowsMove, reseal: OwnerConnectionsReseal): Promise<StoredOwnerClaim>;
}

// What getStorageProvider() returns: the store behind the credential decorator, which alone can move sealed rows.
interface SealedStorageProvider extends ServerStorageProvider {
  // Resolves to the claim, "moved" or "blocked"; any other obstacle is an OwnerClaimConflict and writes nothing.
  moveOwnerRows(move: OwnerRowsMove): Promise<StoredOwnerClaim>;
}

interface AccountUpdateOptions {
  expected: { sessionVersion: number; updatedAt: string };
  keepEnabledAdmin?: boolean; // refuse a write that would leave no enabled admin
  clearPasskeys?: boolean;    // delete the account's passkeys in the same transaction
}

interface PasskeyStore {
  listPasskeys(email: string): Promise<StoredPasskey[]>;
  countPasskeys(): Promise<Map<string, number>>;
  getPasskeyUserHandle(email: string): Promise<string | null>;
  findPasskey(credentialId: string): Promise<PasskeyMatch | null>;
  insertPasskey(write: PasskeyRegistrationWrite): Promise<void>;     // PasskeyRegistrationConflict
  recordPasskeySignIn(write: PasskeySignInWrite): Promise<void>;     // PasskeySignInConflict
  renamePasskey(email: string, id: string, name: string): Promise<boolean>;
  deletePasskey(write: PasskeyRemovalWrite): Promise<void>;          // PasskeyRemovalConflict
}

// The provider set tables; the credential decorator forwards every method unchanged.
interface ProviderSetStore {
  readDesiredProviderSet(): Promise<ProviderSetVersion | null>;      // the highest version
  listProviderSetVersions(): Promise<ProviderSetVersionSummary[]>;  // newest first, without documents
  readProviderSetVersion(version: number): Promise<ProviderSetVersion | null>;
  // Deletes plans expired before the cutoff, then inserts, in one transaction; a known id fails and writes nothing.
  writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string): Promise<void>;
  readProviderPlan(id: string): Promise<StoredProviderPlan | null>;
  // The compare and set: ProviderSetConflict "plan-missing", "plan-expired" or "base-moved", else the next version.
  applyProviderPlan(apply: { id: string; author: string; now: string }): Promise<ProviderSetVersion>;
  reportReplica(row: StoredReplica): Promise<void>;                  // insert, or replace every column
  listReplicas(): Promise<StoredReplica[]>;
  pruneReplicas(seenBefore: string): Promise<number>;
  // Owner, id, name and type of every stored connection, read without opening anything; unreadable rows named.
  listConnectionEngines(): Promise<StoredConnectionEngines>;
}

// The owner claims table; the credential decorator forwards every method unchanged.
interface OwnerClaimStore {
  listOwnerKeys(): Promise<StoredOwnerKey[]>;                        // every user_id with rows, subjects' keys included
  recordOwnerClaims(offers: readonly OwnerClaimOffer[]): Promise<void>; // only for keys that have rows
  listOwnerClaims(): Promise<StoredOwnerClaim[]>;
  readOwnerClaims(subject: string): Promise<StoredOwnerClaim[]>;
  refuseOwnerClaim(refusal: OwnerClaimRefusal): Promise<StoredOwnerClaim>; // "claim-missing" or "claim-settled"
  deleteOwnerRows(legacyKey: string): Promise<number>;               // "claim-open" while a claim on it is undecided
}
```

Each passkey write is one transaction that changes or locks the account row first, and refuses with a typed conflict carrying a closed reason instead of writing part of its change.
A registration applies only while the account's session version equals the one its ceremony was confirmed under, and a removal only while it equals the caller's; the removal moves the account to the next version in the same transaction, which ends the account's other sessions.

### 7.2 SQLite Provider

**File:** `src/lib/storage/providers/sqlite.ts`
**Package:** `better-sqlite3` (Node.js compatible, not `bun:sqlite`)

| Feature | Detail |
|---------|--------|
| **WAL mode** | Enabled for concurrent read performance |
| **Auto-create** | Directory and database file created on `initialize()` |
| **Upsert** | `INSERT ... ON CONFLICT (user_id, collection) DO UPDATE` |
| **Transactions** | `mergeData()` wraps all inserts in a single transaction; `mergeOverStoredConnections()` reads the stored connection list and writes in one `IMMEDIATE` transaction |
| **Health check** | `SELECT 1 AS ok` |

```env
STORAGE_PROVIDER=sqlite
STORAGE_SQLITE_PATH=./data/libredb-storage.db   # default
```

### 7.3 PostgreSQL Provider

**File:** `src/lib/storage/providers/postgres.ts`
**Package:** `pg` (connection pool)

| Feature | Detail |
|---------|--------|
| **Pool config** | max: 5, idleTimeoutMillis: 30000 |
| **SSL behavior** | `sslmode=disable` for local/non-SSL servers, `sslmode=require` for cloud servers |
| **Upsert** | `INSERT ... ON CONFLICT (user_id, collection) DO UPDATE` |
| **Transactions** | `mergeData()` uses `BEGIN`/`COMMIT`/`ROLLBACK` with client checkout; `mergeOverStoredConnections()` reads the stored connection list `FOR UPDATE` in the transaction it writes in |
| **Health check** | `SELECT 1 AS ok` |

```env
STORAGE_PROVIDER=postgres
STORAGE_POSTGRES_URL=postgresql://user:pass@localhost:5432/libredb?sslmode=disable
```

### 7.4 Factory

**File:** `src/lib/storage/factory.ts`

The factory uses the **Singleton pattern**: one provider instance per process, lazy-initialized on first access:

```typescript
isServerStorageEnabled()     // → true if not 'local'
getStorageConfig()           // → { provider, serverMode }
getStorageProvider()         // → ServerStorageProvider | null (singleton)
closeStorageProvider()       // → cleanup for testing
```

Provider classes are **dynamically imported**: SQLite and PostgreSQL dependencies are only loaded when their provider is selected.

`getStorageProviderType()` (→ `'local' | 'sqlite' | 'postgres'`) lives in `src/lib/storage/provider-type.ts`, which imports nothing, so `src/proxy.ts` can read the storage type for its `Permissions-Policy` without loading storage.

---

## 8. API Routes

All routes (except `/config`) require JWT authentication.
The `user_id` for storage scoping comes from the session: the account's email in local mode, and `sub:` followed by the identity provider's subject in every other ([Per-User Isolation](#per-user-isolation)).

| Endpoint | Method | Auth | Purpose |
|----------|--------|------|---------|
| `/api/storage/config` | GET | Public | Runtime storage mode discovery |
| `/api/storage` | GET | JWT | Fetch all collections for the authenticated user |
| `/api/storage/[collection]` | PUT | JWT | Update a single collection |
| `/api/storage/migrate` | POST | JWT | Merge localStorage dump into server storage |
| `/api/storage/owner` | GET | JWT | Whether the caller's earlier rows wait for a decision |
| `/api/admin/storage-owners` | GET, POST | JWT, admin | List and decide whose the rows under earlier keys are |

### Response Examples

**GET /api/storage/config**
```json
{ "provider": "sqlite", "serverMode": true }
```

**GET /api/storage**
```json
{
  "connections": [{ "id": "c1", "name": "Prod DB", ... }],
  "history": [{ "id": "h1", "query": "SELECT ...", ... }],
  ...
}
```

**PUT /api/storage/connections**
```json
// Request: { "data": [{ "id": "c1", "name": "Prod DB", ... }] }
// Response: { "ok": true }
```

**POST /api/storage/migrate**
```json
// Request: { "connections": [...], "history": [...], ... }
// Response: { "ok": true, "migrated": ["connections", "history"] }
```

**GET /api/storage/owner**
```json
{
  "state": "pending",
  "claims": [{ "legacyKey": "ada@example.com", "state": "pending", "offeredAt": "2026-12-16T09:00:00.000Z", "decidedAt": null }]
}
```

`state` is `ready`, `pending` (the storage routes answer 409 `STORAGE_OWNER_PENDING`) or `issuer` (409 `STORAGE_OWNER_ISSUER`).
A claim's `state` is `pending`, `moved` or `refused`; a blocked one reads as `pending`.

**GET /api/admin/storage-owners**
```json
{
  "keys": [{
    "legacyKey": "ada@example.com",
    "state": "pending",
    "collections": ["connections", "history"],
    "updatedAt": "2026-12-01T10:00:00.000Z",
    "claimants": [{
      "subject": "6f1c2b7e", "issuer": "https://idp.example.com/realms/team", "displayName": "ada@example.com",
      "evidence": "verified-email", "state": "pending", "blockedReason": null,
      "offeredAt": "2026-12-16T09:00:00.000Z", "decidedAt": null, "decidedBy": null
    }]
  }],
  "waiting": 1
}
```
Where no earlier key is decided (without OIDC sign-in, without a server store, or under governance) it answers `{ "keys": null }`.

**POST /api/admin/storage-owners**
```json
// { "action": "approve", "legacyKey": "...", "subject": "..." }                    -> { "claim": {...}, "omitted": [] }
// { "action": "approve-without-unreadable", "legacyKey": "...", "subject": "..." } -> { "claim": {...}, "omitted": ["c2 password (unopenable)"] }
// { "action": "reject", "legacyKey": "...", "subject": "..." }                     -> { "claim": {...} }
// { "action": "delete", "legacyKey": "..." }                                       -> { "deleted": 2 }
// { "action": "approve-uncontested" } -> { "results": [{ "legacyKey": "...", "subject": "...", "outcome": "moved" }] }
```

A decision the store refuses answers 409 with `error` and `reason`: `claim-missing`, `claim-settled`, `claim-open`, `subject-bound`, `contested`, `key-empty`, `subject-has-rows`, or `blocked` with the `claim` whose `blockedReason` names the values.
`approve-uncontested` answers 200 and gives each key's `outcome`: `moved`, `blocked`, or `conflict` with its `reason`.
Where no earlier key is decided it answers 404.

When `STORAGE_PROVIDER=local`, all data routes return `404 Not Found` (config route always works).

---

## 9. Write-Through Cache & Sync Hook

**File:** `src/hooks/use-storage-sync.ts`

The hook is mounted in `Studio.tsx` after `useAuth()` and orchestrates all client-server synchronization.

### Sync States

```typescript
interface StorageSyncState {
  isServerMode: boolean;     // Server storage active?
  isSyncing: boolean;        // Currently transferring data?
  isReady: boolean;          // Init complete (config fetched + initial pull done)?
  lastSyncedAt: Date | null; // Last successful sync timestamp
  syncError: string | null;  // Last error message (null = healthy)
  hold: StorageHold | null;  // Why nothing is sent or read: "pending", "issuer", "moved" or "unread", with the earlier keys
  refusedKeys: string[];     // Earlier keys that went to another account, on the one load that says so
  checkHold(): Promise<void>; // Asks again, and reloads the page when only a load can end the hold
}
```

### Lifecycle

```
App Mount
  │
  ├─ GET /api/storage/config
  │   ├─ serverMode: false → done (localStorage only)
  │   └─ serverMode: true ──┐
  │                          │
  │   ┌──────────────────────▼──────────────────────┐
  │   │ Owner: GET /api/auth/me → account           │
  │   │  ├─ Unreadable → syncError, isReady stays   │
  │   │  │   false, nothing is pulled or pushed     │
  │   │  ├─ libredb_workspace_owner = account       │
  │   │  │   → keep the browser copy                │
  │   │  ├─ No owner, never migrated → keep it,     │
  │   │  │   owner = account (local-mode data,      │
  │   │  │   migrated below into this account only) │
  │   │  └─ Otherwise → clear the browser copy,     │
  │   │      mark it migrated, owner = account      │
  │   └──────────────────────┬──────────────────────┘
  │                          │
  │   ┌──────────────────────▼──────────────────────┐
  │   │ Hold: GET /api/storage/owner                │
  │   │  ├─ ready, the user's rows moved and the    │
  │   │  │   copy does not name that move → pull    │
  │   │  │   only: the answer replaces the copy,    │
  │   │  │   which then names the move              │
  │   │  ├─ ready otherwise → go on                 │
  │   │  └─ pending, issuer or no answer → hold:    │
  │   │      nothing is migrated, pushed or pulled; │
  │   │      no answer is asked for again           │
  │   └──────────────────────┬──────────────────────┘
  │                          │
  │   ┌──────────────────────▼──────────────────────┐
  │   │ Check libredb_server_migrated flag          │
  │   │  ├─ Not migrated → POST /api/storage/migrate│
  │   │  │   (send all localStorage → server merge) │
  │   │  │   Set flag in localStorage               │
  │   │  └─ Already migrated → skip                 │
  │   └──────────────────────┬──────────────────────┘
  │                          │
  │   ┌──────────────────────▼──────────────────────┐
  │   │ Pull: GET /api/storage                      │
  │   │  → Write server data into localStorage,     │
  │   │    only while the owner is still account    │
  │   │  → Components re-render from localStorage   │
  │   └──────────────────────┬──────────────────────┘
  │                          │
  │   ┌──────────────────────▼──────────────────────┐
  │   │ Listen: 'libredb-storage-change' events     │
  │   │  → Collect pending collections              │
  │   │  → Debounce 500ms                           │
  │   │  → PUT /api/storage/[collection] for each   │
  │   └─────────────────────────────────────────────┘
  │
  ▼ (ongoing)
```

### Push Behavior (Debounced)

When any `storage.*` mutation fires:

1. Facade writes to `localStorage` (immediate, synchronous)
2. Facade dispatches `CustomEvent('libredb-storage-change', { collection, data })`
3. Hook captures event, adds collection to pending set
4. After 500ms of no new mutations, hook flushes:
   - Reads each pending collection from `localStorage`
   - Sends `PUT /api/storage/[collection]` for each

### While saved work waits for a decision

With OIDC sign-in a user's earlier rows can wait for an administrator ([Rows filed under an earlier key](#rows-filed-under-an-earlier-key)).
The browser copy must not replace them when they come back, so the hook asks `GET /api/storage/owner` before it sends or reads anything, and holds the copy on any answer but `ready`.
In every other sign-in mode the answer is always `ready`, and the order is the usual one after this one read.

| Answer | What the editor does | What the notice says |
|---|---|---|
| `pending` | Works on the browser copy alone | Which earlier key the saved work is filed under, and that an administrator has to confirm it |
| `issuer` | Works on the browser copy alone | That the account comes from another issuer than `OIDC_ISSUER` |
| An error, no answer, or a state this version does not know (`unread`) | Works on the browser copy alone, and asks again by itself | That the server did not say where the saved work is |

The notice also says what happens to the changes made meanwhile, which stay in this browser only.

**Which side wins.** `libredb_pulled_move` names the move the copy was pulled after: the earlier key and the time of the decision.
It is written only once every row of a pull that followed the move is in the copy.

- **The user's rows moved and the copy does not name that move:** the load only pulls, and what it pulls replaces every collection of the copy, changes not yet pushed included.
  This covers a copy that was held, a browser the user has not used before, and a tab that was open over the move.
  Until that pull succeeds nothing is sent.
  Open editor tabs and object-source drafts stay, since no row replaces them.
- **No rows moved, or the copy names the move:** the load migrates, pushes and pulls as usual, so changes made while the server did not answer are saved.

**How a hold ends.**

- **`unread`** is temporary: the owner is asked for again after 1 second, then with twice the delay each time up to 30 seconds, as a failed push is, and **Check again** asks at once.
  Once the answer is `ready`, the hold ends without a reload and the changes are pushed.
  When the rows that moved have to replace the copy, nothing is written under the open page: the copy stays held (`moved`), and the notice asks for the reload.
  When the answer is `pending` or `issuer`, that hold takes over.
- **`pending` and `issuer`** have no timer: the copy stays held until the page is loaded again, and **Check again** asks the server and reloads the page once the answer is `ready`.
- A push answered 409 `STORAGE_OWNER_PENDING` or `STORAGE_OWNER_ISSUER` holds the copy of an open page the same way and is not retried.
- **Every offer was refused:** nothing comes back, so what was made meanwhile is saved at the next load.
  One line, shown once in a browser, says which key belongs to another account.
- **Sign-out:** with `pending`, `issuer` or `moved` nothing is pushed and the copy is cleared, the changes made meanwhile with it.
  `libredb_owner_hold` records these three in the copy, for a sign-out on an admin page, which has no sync to ask.
  With no answer from the server the changes are kept for this account, as after a push that did not land.
- **A different account** clears the copy and both records.

### The Browser Copy Belongs to the Signed-In Account

In server mode the browser copy is bound to the account that signed in: `libredb_workspace_owner` names it, and it is compared with `GET /api/auth/me` before any page reads the copy.
The name is the username in local mode, and the identity provider's subject with its issuer wherever the session carries one (OIDC and OpenShift sign-in, and governance), because two people can share a username there.
A copy an earlier release kept under an OIDC user's username is cleared at the first sign-in after the upgrade, open editor tabs and unsaved drafts included, and the user's rows are pulled from the server again.
Every page that reads it (the editor, the admin dashboard and the monitoring page) renders inside `WorkspaceOwnerGate`, which runs that check first; the lifecycle above runs it again when it starts, before anything is migrated or pulled, and from then on every request names the owner (see below).
The settings pages (`/settings/mcp`, `/settings/authenticator`) do not read the copy but render inside the gate too, because a sign-in can land on them, and the gate records the owner there.
While the check runs, those pages show a loading indicator; when the signed-in account cannot be read, they show a message instead of the copy.
They show it too when `GET /api/storage/config` cannot be read and the copy carries an owner or the migration flag, both written only in server mode; a copy with neither renders as it is, so local mode does not change.
The copy is every synced collection, the editor tabs (never stored on the server), the object-source drafts, the agent thread hint, the names of the collections a sign-out could not push, the record that the copy is held, the name of the move it was pulled after, the migration flag and the owner key itself; per-browser preferences such as the theme and line numbers are not part of it.
`clearAccountWorkspace()` in `src/lib/storage/local-storage.ts` holds that list.

- **Same account:** the copy is kept, the collections a sign-out could not push are pushed, and the pull overwrites each collection the server holds, except one still waiting to be pushed; a collection the server does not hold yet stays local.
- **A different account, or a copy with no owner that was already migrated:** the copy is cleared first and recorded as this account's, so the account starts from its own server data.
- **A copy with no owner that was never migrated:** local-mode data, recorded as the signed-in account's and migrated into that account as described in [Migration Flow](#10-migration-flow).
  A different account that signs in before the migration ran finds it owned by the first account, so the copy is cleared for it.
- **Sign-out** (the editor, the admin dashboard and the launch page): the signing-out tab's pending collections are pushed while the session is still valid, then `POST /api/auth/logout` ends the session, and only then is the copy cleared.
  Only the signing-out tab's pending collections are pushed first: a change waiting in another open tab reaches the server only if that tab pushes it before the session ends, and is refused after.
  The cleared copy keeps the migration flag and no owner, so whatever is written to it afterwards is cleared at the next sign-in rather than migrated.
  A pending push that does not land does not stop the sign-out: when it failed because the session had already ended, the copy is cleared and the tab goes to sign in; otherwise (server storage unreachable) the session still ends, the copy stays for this account with the names of the collections that were not pushed, and the sign-out says so.
  The next sign-in of the same account on this browser pushes those collections before it pulls, and a pull does not replace a collection still waiting to be pushed; the next sign-in of a different account clears the copy, those changes with it.
  A change made in the signing-out tab while the sign-out request is out is not pushed; it goes with the cleared copy.
  When the server refuses the sign-out, or its answer is lost, the tab asks `GET /api/auth/me`: with no session left the sign-out counts as done and the copy is cleared, and while the session goes on the copy stays, the sync goes on, and the sign-out says it did not complete.
  When the storage mode cannot be read, a copy that carries the owner key or the migration flag fails the sign-out and stays; a copy with neither is local-mode data, and the session just ends.
  A sign-out from a tab whose session another tab has meanwhile replaced with a different account's gets `409 WORKSPACE_OWNER_MISMATCH` on its push and reloads; a logout request it sends before the reload lands ends the session the browser holds, which is that other account's.
- **Other open tabs:** every tab of the browser profile shares the copy, so when another tab records a different owner or clears the copy (a sign-out, or a different account signing in and landing on the editor, an admin page, the monitoring page or a settings page), each page inside `WorkspaceOwnerGate` stops rendering and reloads, and the owner check runs again for the account signed in now.
  A sign-in can also land where no owner is recorded (an unknown address), so a page inside `WorkspaceOwnerGate` also asks which account is signed in whenever its tab is shown again, and reloads the same way when that is no longer the account it rendered for.
  The editor's sync asks which account is signed in once more when it starts, and reloads the same way when that is no longer the account the page matched the copy for.
- **Every request names the account:** once a page has matched the copy, every request it sends names that account in the `X-LibreDB-Workspace-Owner` header, and the server refuses one that names an account other than the signed-in one with `409 WORKSPACE_OWNER_MISMATCH` before the route runs, on every route that needs a session; the public routes (`src/proxy.ts`) are not checked.
- **The embedded workspace:** none of this applies to `StudioWorkspace` from the npm package, which mounts no sync, gate or owner check: its host supplies the connections, and the editor tabs it keeps in the host page's storage are the host's to scope to its own accounts.
  The page then reloads, and the owner check runs again for the account signed in now, so a push, a pull or a migration a page sends after another tab signed in as a different account never reaches that account's server data, also in a tab that stays visible.
  In the browser the same rule holds: a page writes the copy (the storage facade, its editor tabs, its object-source drafts, and each collection of a pull) only while the owner key still names the account it claimed, so a page that has not reloaded yet writes nothing into the copy another tab claimed.
- **A session that ended on its own** (expiry, a disabled account) clears nothing: the copy stays until the next sign-in's owner check, which covers a different account on the first of these pages it opens.
  A page inside `WorkspaceOwnerGate` that finds no session when it opens, or when its tab is shown again, shows neither the copy nor a message and goes to sign in.
  It does not cover a copy written while `GET /api/storage/config` could not be read on a browser profile that had no owner and no migration flag yet: such a copy is treated as local-mode data, so the next account to sign in records it as its own and migrates it.
- **The first sign-in after upgrading to a release that records the owner:** a browser that was already migrated has no owner yet, so its copy is cleared once, for the same account too, and that sign-in starts from the account's server data.
  Open editor tabs from before the upgrade are not kept, since they are never stored on the server, and neither are object-source drafts or any change that had not reached the server.

In local mode none of this runs: the browser copy is the only copy, it stays on sign-out, and no owner is recorded.

### Graceful Degradation

- If `/api/storage/config` fails → stays in localStorage-only mode, unless the browser copy carries `libredb_workspace_owner` or `libredb_server_migrated`: then the pages that read the copy show a message instead of it, because the copy may belong to a different account
- If push fails → logs a warning in the browser console, sets `syncError`, does **not** block the UI.
  The editor shows it above its main area as "Changes could not be saved.", and the change stays in this browser's `localStorage`.
  A 5xx, 401, 408 or 429 is pushed again after 1 second, doubling up to 30 seconds, while the page is open; any other refusal, a `400` included, is not sent again until that collection changes.
  The operator reads the server log: a refused connections write logs `Connection write refused` with the list index and the field, and any other failure logs as its error does.
- Components always read from `localStorage`, no loading states for storage

---

## 10. Migration Flow

When a user first enables server mode (or a new user logs in for the first time):

```
1. Hook detects serverMode = true
2. Reads the signed-in account (GET /api/auth/me), clears a browser copy that belongs to another account, and sets 'libredb_workspace_owner' to the signed-in one
3. Checks localStorage('libredb_server_migrated') flag
4. If not migrated:
   a. Reads whichever of the 13 collections exist in localStorage (a fresh browser with none simply sets the flag and skips)
   b. POST /api/storage/migrate with the collected payload
   c. Server calls provider.mergeData(): upserts each collection as a whole blob in one transaction
   d. Sets 'libredb_server_migrated' flag in localStorage
   Steps 3 and 4 wait until GET /api/storage/owner answers that no saved work of the user waits for a decision,
   and do not run when saved work that came back replaces the copy
5. Pull: GET /api/storage → overwrite localStorage with server data, unless a sign-out cleared the copy while the pull was out
6. Subsequent mutations sync normally via push
```

Step 2 is described in [The Browser Copy Belongs to the Signed-In Account](#the-browser-copy-belongs-to-the-signed-in-account).

This ensures existing localStorage data is preserved when transitioning to server mode.

> For the operator-facing summary of this behavior, see [Migration: Local to Server](#migration-local-to-server) in Part 1.

---

## 11. Configuration

### Environment Variables

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `STORAGE_PROVIDER` | `local` | No | Storage backend: `local`, `sqlite`, or `postgres` |
| `STORAGE_SQLITE_PATH` | `./data/libredb-storage.db` | No | Path to SQLite database file |
| `STORAGE_POSTGRES_URL` | none | If `postgres` | PostgreSQL connection string (`sslmode=disable` local, `sslmode=require` cloud) |
| `STORAGE_LEGACY_OWNER_PROOF` | unset | No | With OIDC sign-in, which email claim moves the rows of an earlier release at sign-in: `verified-email` or `email` ([Rows filed under an earlier key](#rows-filed-under-an-earlier-key)) |

### Why Not `NEXT_PUBLIC_*`?

Next.js `NEXT_PUBLIC_*` variables are **inlined at build time** as static strings. This means:
- Every storage mode would require a separate Docker build
- Cannot change storage mode without rebuilding

Instead, the client discovers the storage mode at **runtime** via `GET /api/storage/config`. One Docker image supports all modes.

---

## 12. User Scoping & Security

### Per-User Isolation

Every row in `user_storage` is scoped by `user_id`:

```
(admin@libredb.org, connections) → [{"id":"c1", "name":"Prod DB"...}]
(admin@libredb.org, history)     → [{"id":"h1", "query":"SELECT..."...}]
(user@libredb.org,  connections) → [{"id":"c2", "name":"Dev DB"...}]
```

- In local mode `user_id` is the JWT session's `username`, the account's email address.
- In every other mode it is `sub:` followed by the identity provider's subject: [OIDC Users](#oidc-users), [Governance Mode](#governance-mode) and [OPENSHIFT.md](./OPENSHIFT.md).
- **Client never sends `user_id`**: server always extracts from JWT cookie
- Every query includes `WHERE user_id = ...` with that key

### Authentication

- `/api/storage/config` is **public**: returns only `{ provider, serverMode }`, no sensitive data
- All other `/api/storage/*` routes require a valid JWT session through `guardRoute()`
- Unauthorized requests receive `401 Unauthorized`

### Connections the server opens for their owner

While `LIBREDB_AI_ON_USER_CONNECTIONS` is on, the server opens a user's stored connection on that user's behalf on any route that names it by its id `own:<id>` ([AGENT.md](./AGENT.md), [MCP.md](./MCP.md#a-users-own-connections)).
Agent, Plan and MCP name it that way; the editor does not, and keeps sending the connection record from the browser.
The server reads the row of the owner key derived from the verified session, MCP token or run, never from the request, so no one, an admin included, opens another user's connection.
The record is checked as a connection a request supplies is, and opened without the members only the operator's seed file grants.
A secret the read left out (see [Where a sealed value opens](#where-a-sealed-value-opens)) refuses the connection with a sentence naming the field, so it is never opened with a field missing: the owner enters that field again in the connection dialog and saves.

### OIDC Users

With `NEXT_PUBLIC_AUTH_PROVIDER=oidc` every row is filed under `sub:` followed by the session's `idpSubject`, the provider's subject for the user ([OIDC.md](./OIDC.md#session-identity)).
The email and `preferred_username` name the user on screen and in the audit trail, and never their rows, so a changed email keeps the same rows and an email given to someone else opens none.

A subject is unique only within its issuer.
A session whose `idpIssuer` is not `OIDC_ISSUER`, as a multi-tenant provider endpoint allows, signs in but gets no server storage: the storage routes answer 409 `STORAGE_OWNER_ISSUER`.
Set `OIDC_ISSUER` to the issuer the users' tokens carry.

The subject must stay the same for a user.
Before you recreate the provider's client or change how it builds subjects, note that a new subject is a new user here and starts with nothing.

### Rows filed under an earlier key

Studio 2.3.0 and earlier filed an OIDC user's rows under the email, the `preferred_username` or the bare subject, and a deployment that moved from local accounts has rows under their emails.
Nothing in the store says which subject wrote them, so Studio serves such a row to nobody until it is confirmed whose it is.

At each sign-in Studio looks at the keys the ID token names, and offers for each that has rows, unless the user already has rows of their own:

| The key is the token's | Evidence | Moves at sign-in |
|---|---|---|
| `sub` | `subject` | Yes |
| `email`, marked verified | `verified-email` | With `STORAGE_LEGACY_OWNER_PROOF=verified-email` or `email` |
| `email`, with no `email_verified` | `email` | With `STORAGE_LEGACY_OWNER_PROOF=email` |
| `email`, marked unverified | `unverified-email` | No |
| `preferred_username` | `username` | No |

- A key two claims name is offered once, on the stronger evidence, the first in the table.
- Nothing moves at sign-in when another user offered for the same key too, or when the user has more than one open offer: an administrator decides those.
- Set `STORAGE_LEGACY_OWNER_PROOF` only when the provider never gives an address to another person, and use `email` only when every address it sends is one it controls.
  Any other value stops the start, and so does the variable where no sign-in reads it: without OIDC sign-in, without a server store, or under governance.

While an offer is open and none of the user's has moved, the storage routes answer that user 409 `STORAGE_OWNER_PENDING`, reading and writing nothing, because a move never merges rows.
`GET /api/storage/owner` tells them which keys they wait for, and the editor shows it and works on the browser copy alone ([While saved work waits for a decision](#while-saved-work-waits-for-a-decision)).

An administrator decides under **Admin, Storage owners**, or with `/api/admin/storage-owners` ([API Routes](#8-api-routes)).
The tab is shown only where earlier keys are decided, and the Overview shows how many keys wait.
It lists each key with what is saved under it, who signed in with it and what that proves:

| Evidence | Shown as | Why |
|---|---|---|
| `subject` | Strong evidence | The key is the user's own id at the provider |
| `verified-email` | Some evidence | The provider does not say who had the address before |
| `email` | Weak evidence | The provider does not say whether the address is verified |
| `unverified-email` | Proves nothing | Anyone may have entered the address |
| `username` | Proves nothing | Users can often choose it |

Each decision is confirmed first, since none can be undone:

- **Approve** files the key's rows under one user who offered, and refuses every other offer for it.
- **Approve all uncontested** does it for each key that one user alone ever offered for, when that user waits for no other key.
- **Approve without the unreadable values** is for a move that was blocked because a credential does not open, such as after a key change: restore the key and approve again, or approve this way and have the user enter those credentials again.
- **Reject** ends one user's offer; with no offer left open that user starts with nothing.
- **Delete** removes the rows of a key no open offer is on, after the key is typed.

Confirm with the person before you approve: the evidence says what the token claimed, not who wrote the rows.
Each decision, and each move at sign-in, is a `storage_owner_claim` event in the audit trail, with the earlier key, the subject's key and what was left out.

**Upgrading.**
Stop every server of the earlier release before this one starts, since it keeps writing under the earlier keys.
Every OIDC user is signed out once, because a session from before carries no sign of the offer (`ownerRule`), and signs in again.
A server that stops during a sign-in leaves at most an open offer and no session, and the next sign-in settles it.
Rows an earlier release writes under a key that already moved are offered to nobody; the list shows the key as `reappeared`, and they can only be deleted.
Going back to 2.3.0 or earlier, a user whose rows moved finds an empty workspace there ([The owner claims table](#the-owner-claims-table)), so take a backup first.

Native clients that sign in with an access token are filed under the same subject.
Such a request makes no offer, so let a user with earlier rows sign in on the web once before the client writes.

### Governance Mode

With `GOVERNANCE_SOURCE=postgres` ([GOVERNANCE.md](./GOVERNANCE.md#sign-in)) the key is not the username.
Studio files every row under `sub:` followed by the session's `idpSubject`, the identity provider's subject for the user ([OIDC.md](./OIDC.md#session-identity)), which for Keycloak is the user id:

```
(sub:6f1c2b7e-0d4a-4c51-9a1e-2f3b8c9d0e11, connections) → [...]
(sub:6f1c2b7e-0d4a-4c51-9a1e-2f3b8c9d0e11, history)     → [...]
```

- The subject is the key a control plane writes the user's grants under, and it stays when the email changes.
  So a later email change does not move a user's storage: the next sign-in reads and writes the same rows.
- The username is for display only.
  The owner of the browser copy and of everything else kept per user is the subject with its issuer ([The Browser Copy Belongs to the Signed-In Account](#the-browser-copy-belongs-to-the-signed-in-account)), so the copy stays after an email change too.
- The prefix keeps subjects apart from usernames.
  Rows a store filed under a username before governance was switched on stay under that username, and governance mode neither reads nor moves them.
- Under governance sign-in refuses a session without a subject, and a storage route that meets one answers 500 rather than file rows under the username.
- `src/lib/storage/owner-key.ts` builds the key, the same one OIDC sign-in uses without governance.

### Accounts

`STORAGE_PROVIDER=sqlite` or `postgres` keeps local email/password identities in an `accounts` table next to `user_storage`.
`STORAGE_PROVIDER=local` has no server database, so it keeps using `ADMIN_PASSWORD` and the optional `USER_PASSWORD` on every login.
`NEXT_PUBLIC_AUTH_PROVIDER=oidc` does not read or write `accounts`: the issuer is the only identity, and a stored role cannot deny or elevate someone the issuer already named.

On the first start with an empty table, `ADMIN_EMAIL` / `ADMIN_PASSWORD` (and `USER_EMAIL` / `USER_PASSWORD` when the password is set) are copied in and then left alone.
Passwords are stored as scrypt (RFC 7914) with N=16384, r=8, p=1, a 16-byte salt and a 32-byte key, encoded `scrypt$<N>$<r>$<p>$<salt>$<key>`.
A stored hash whose parameters differ is rewritten with the current parameters after a successful login.
A failed login does not write.

Further accounts are created under Admin → Accounts.
Disabling an account stops login and leaves its `user_storage` rows in place, so enabling it again restores that person's connections.
Deleting an account removes those rows in the same transaction, so creating the same email later does not inherit them.
Its passkeys and user handle go with it through the foreign keys of the passkey tables.
Studio's own SQLite connections enforce foreign keys; a delete made outside Studio, such as in the `sqlite3` shell, must run `PRAGMA foreign_keys = ON` first.
On PostgreSQL the foreign keys always hold, except for a delete made with `session_replication_role = replica`.
When a delete bypassed them on either engine, creating an account under the same email later removes the passkey rows left behind in the same transaction and logs a warning with their count, so the old passkeys never sign in to the new account.
A DBA-managed PostgreSQL schema must create the passkey tables before an image with passkey sign-in starts; see [PASSKEYS.md](./PASSKEYS.md#upgrading-a-dba-managed-schema).
The last enabled admin cannot be disabled, demoted, or deleted, and the store decides that inside the write's own transaction, so two concurrent requests cannot each remove one of the last two admins.

**Sessions follow the account.**
Each session token carries the account's `session_version`, and every request reads the row again: a session ends at its next request when its account is disabled, deleted, demoted or promoted, or has its password reset by an admin.
An admin who changes their own role or password keeps the session making the change, and their other sessions end.
An admin password set also removes the account's passkeys unless the admin keeps them, and removing a passkey ends the account's other sessions too; see [PASSKEYS.md](./PASSKEYS.md#admin-actions-and-recovery).
Every account write applies only while the row still has the session version and update time its writer read, so a change that lands first is never reverted by a request that read the row before it; the loser answers 409.
MCP tokens minted for a stored account carry the same version and stop working the same way.
A new row starts at a random version, so a session of a deleted account never matches a later account with the same email.
Upgrading an existing `sqlite` or `postgres` deployment to a release with the registry signs every local user out once: a session from before it carries no version.

**The environment after seeding.**
Once the table has rows, changing `ADMIN_PASSWORD` no longer changes the admin's password.
Each start compares the two once and logs a warning when `ADMIN_PASSWORD` does not match the stored admin, or when `ADMIN_EMAIL` has no row.
To apply the environment, for a rotated secret or an admin locked out of every account, set `ADMIN_PASSWORD_RESET=true` and restart: `ADMIN_EMAIL` becomes an enabled admin that signs in with `ADMIN_PASSWORD`, with `ADMIN_TOTP_SECRET` as its second factor or none, its older sessions end, and the audit log records the change with actor `environment`; it has no passkeys afterwards.
Remove the variable afterwards, because every start applies it again while it is set, and the log says so.

TOTP secrets that were set in the environment are copied onto the seeded rows.
After that, enrolment is per account, and the stored secrets are sealed with the same key as connection passwords.
See [MFA.md](./MFA.md#when-accounts-live-in-the-server-store).

---

## 13. Docker Deployment

### SQLite Mode

```yaml
# docker-compose.yml
services:
  libredb-studio:
    environment:
      STORAGE_PROVIDER: sqlite
      STORAGE_SQLITE_PATH: /app/data/libredb-storage.db
    volumes:
      - storage-data:/app/data

volumes:
  storage-data:
```

The Dockerfile includes `better-sqlite3` native bindings and creates the `/app/data` directory.

### PostgreSQL Mode

```yaml
services:
  libredb-studio:
    environment:
      STORAGE_PROVIDER: postgres
      STORAGE_POSTGRES_URL: postgresql://user:pass@db:5432/libredb
    depends_on:
      - db
  db:
    image: postgres:18
    environment:
      POSTGRES_DB: libredb
      POSTGRES_USER: user
      POSTGRES_PASSWORD: pass
```

No volume needed on the app container: data lives in PostgreSQL.

> For step-by-step operator instructions (including healthchecks and verification), see [Docker](#docker) under SQLite and [Docker Compose (App + PostgreSQL)](#docker-compose-app--postgresql) in Part 1.

---

## 14. Adding a New Provider

To add a new storage backend (e.g., MySQL, DynamoDB):

### Step 1: Implement the Interface

Create `src/lib/storage/providers/your-provider.ts` with a class that implements every method of `SealableStorageProvider` listed in [Provider Interface](#71-provider-interface), the account, passkey and re-seal methods included.
`src/lib/storage/providers/sqlite.ts` is the model.

### Step 2: Register in Factory

Add the type to `StorageProviderType` and to `getStorageProviderType()` in `src/lib/storage/provider-type.ts`, then add its `case` to `getStorageProvider()` in `src/lib/storage/factory.ts`:

```typescript
case "your-provider": {
  const { YourStorageProvider } = await import("./providers/your-provider");
  _provider = withCredentialEncryption(new YourStorageProvider());
  break;
}
```

The provider reads its own environment variable, and `withCredentialEncryption` is where stored credentials are sealed, so every registration goes through it.

### Step 3: Add Tests

Create `tests/unit/lib/storage/providers/your-provider.test.ts` with mocked driver.

That's it: no changes needed to the facade, API routes, sync hook, or any consumer components.

---

## Related Documentation

- [OIDC.md](./OIDC.md): SSO configuration (pairs well with server storage for team deployments)
