<p align="center">
  <img src="https://raw.githubusercontent.com/libredb/libredb-studio/main/deploy/caprover/libredb-studio.png" width="160" alt="LibreDB Studio" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  <strong>The modern, AI-powered, open-source web-based SQL IDE for cloud-native teams.</strong>
</p>

<p align="center">
  <a href="https://github.com/libredb/libredb-studio"><img src="https://img.shields.io/badge/GitHub-libredb%2Flibredb--studio-181717?logo=github" alt="GitHub"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/multi--arch-amd64%20%7C%20arm64-2496ED?logo=docker" alt="multi-arch">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/libredb/libredb-studio/main/public/screenshots/hero-editor.png" alt="LibreDB Studio - Professional SQL IDE" width="100%" />
</p>

> 📖 **Full documentation, source, and issues:** <https://github.com/libredb/libredb-studio>

Query PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse, Elasticsearch and many more engines from your browser, with AI query assistance, RBAC and OIDC SSO.
The full list is generated from the provider packages: [Database providers](https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md).

---

## Quick start

```bash
docker run \
  --name libredb-studio \
  -p 3000:3000 \
  --memory 1g \
  --restart unless-stopped \
  -v libredb-data:/app/data \
  -e STORAGE_PROVIDER=sqlite \
  -e ADMIN_EMAIL=admin@libredb.org \
  libredb/libredb-studio:latest
```

Open <http://localhost:3000>. No password is set above, so the first start generates one and prints it with `docker logs libredb-studio`. To choose your own instead, add `-e ADMIN_PASSWORD=...` and `-e JWT_SECRET=...` - the secret has to be at least 32 characters.

> **None of these auth variables are mandatory.** With the local provider, `ADMIN_PASSWORD` and `JWT_SECRET` are required only when you opt into strict mode (`AUTH_BOOTSTRAP=off`); otherwise both are generated on first start. `USER_EMAIL` / `USER_PASSWORD` are always optional - omit them to run admin-only, since no default user password is ever assumed. None of them are used when `NEXT_PUBLIC_AUTH_PROVIDER=oidc`.

> **Enable AI:** start Studio as above, sign in as the administrator and set the model on **Admin, Settings**. The page tests the model, and nothing restarts. The volume keeps the model with its key, the accounts and the agent's run history when the container is recreated. Or set the model in the environment, which wins over the page: `-e LLM_PROVIDER=gemini -e LLM_API_KEY=your_key -e LLM_MODEL=gemini-2.5-flash`. Either brings the read-only agent, whose availability is derived from having a model configured; `-e LIBREDB_AGENT_ENABLED=false` keeps the AI features and declines the agent.

### Docker Compose

```yaml
services:
  libredb-studio:
    image: libredb/libredb-studio:latest
    ports:
      - "3000:3000"
    mem_limit: 1g
    environment:
      ADMIN_EMAIL: admin@libredb.org
      STORAGE_PROVIDER: sqlite                 # persist on the volume below
      STORAGE_SQLITE_PATH: /app/data/libredb-storage.db
    volumes:
      - libredb-data:/app/data
    restart: unless-stopped
volumes:
  libredb-data:
```

A ready-to-use, fully-commented compose file is in the repo: [`docker-compose.example.yml`](https://github.com/libredb/libredb-studio/blob/main/docker-compose.example.yml).

### Reaching your databases from inside the container

**`localhost` in the connection dialog means *this container*, not your machine.** A database on the host, or in another container, is not there, so a connection that works from a terminal fails here, and it fails as a timeout rather than as anything that mentions the host.

Pick whichever fits how the database runs:

| Where the database runs | What to put in **Host** | How to start Studio |
| :--- | :--- | :--- |
| Another container, same Docker network | the **service or container name** (`postgres`, `my-mysql`) with the port **inside** the container | `docker run -p 3000:3000 --network <that-network> …` |
| On the host, or a container publishing a host port | `host.docker.internal` | `docker run -p 3000:3000 --add-host=host.docker.internal:host-gateway …` |
| Anywhere the host can reach (Linux only) | `localhost` works as written | `docker run --network host …` (no `-p`; the app binds the host's port 3000) |
| A managed service (RDS, Atlas, Neon, …) | its real hostname | nothing special - it is reachable from anywhere |

Two things worth knowing before you pick:

- **The port inside a network is the engine's own, not the one you published.** A compose file that publishes `9201:9200` to dodge a collision on the host is still `9200` between containers, and a Postgres published on `5433` is still `5432` there.
- **`host.docker.internal` resolves by itself only on Docker Desktop.** On Linux the `--add-host=host.docker.internal:host-gateway` flag above is what creates it.

The network route is the one to prefer for a real deployment: put Studio and its databases on one network, address them by name, and nothing depends on a published port existing. [`docker-compose.yml`](https://github.com/libredb/libredb-studio/blob/main/docker-compose.yml) in the repository is that shape.

---

## Image tags

| Tag | Pushed from | Use |
|-----|-------------|-----|
| `latest` | a release | The newest release |
| `X.Y.Z` | a release | Pin an exact version, e.g. `docker pull libredb/libredb-studio:0.16.2` (recommended for production) |
| `main` | every push to `main` | Unreleased work on `main` |
| `sha-<commit>` | every build | Exact immutable commit |

Every one of those tags is published on three bases, and the suffix is appended to the tag it would otherwise be (`0.16.2`, `0.16.2-alpine`, `0.16.2-alpine-slim`; likewise `latest-alpine`, `main-alpine`):

| Suffix | Base | Use |
|-----|-------------|-----|
| none | Debian trixie-slim (glibc) | the default, and what every example here pulls |
| `-alpine` | Alpine 3.23 (musl) | far fewer OS findings: Trivy 0.73.0 on 2026-09-15 scored the Debian base 3 CRITICAL / 52 HIGH against 0 / 2 for `node:26-alpine` - the newest Debian tag scores the same as ours, so those belong to the distro, not to a stale pin |
| `-alpine-slim` | Alpine 3.23 with Alpine's own `nodejs` | smallest; also drops sharp and runs Alpine's packaged Node rather than the official image's unstripped binary |

`-alpine` is the same product as the default image.
`-alpine-slim` is the only variant that trades features for size, and [the image tag model](https://github.com/libredb/libredb-studio/blob/main/docs/DISTRIBUTION.md#image-tag-model) says what it leaves out.
None of the three carries the application source.

- **Architectures:** every tag is a multi-arch manifest of `linux/amd64` and `linux/arm64`. The `dev` tags are no longer published, and the last one no longer moves.
- **Primary registry:** `ghcr.io/libredb/libredb-studio`, where CI publishes with build provenance. This Docker Hub repository is a mirror of the identical multi-arch image; the `libredb` namespace is in the [Docker-Sponsored Open Source](https://www.docker.com/community/open-source/) programme, so `docker pull libredb/libredb-studio` is rate-limit-free and needs no account.

---

## Supported databases

A new server started as above begins with a few widely used engines: to use another one, add it under **Admin, Engines** and run `docker restart libredb-studio`.
Each engine is served by a provider package bundled into the image, and the embedded LibreDB store ships inside it, so a database with nothing to install is one connection away.
The list of engines, with each one's connection fields, TLS modes, SSH tunnel, write reach and tested versions, and the compatible products that connect through an engine's wire protocol, is generated from those packages: [Database providers](https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md).

---

## Key features

- **Professional SQL IDE** - Monaco editor (VS Code engine), schema-aware autocomplete, multi-tab workspace, Visual EXPLAIN.
- **Interactive ER diagrams** - real FK edges, cardinality, auto-layout (ELK.js), PNG/SVG export.
- **Schema diff & migration** - compare snapshots/connections and generate migration SQL.
- **Read-only DB agent** - ask in your own words; it answers with the rows it read below the text, and shows a query you can open in a new tab and run.
  Statement and time caps, no writes.
  It runs statements only on engines Studio grants agent execution, each under its provider package's read-only boundary; set to only suggest queries, it runs none of them and works on every engine.
  Standalone image only.
  [Guide](https://github.com/libredb/libredb-studio/blob/main/docs/AGENT_GUIDE.md) · [Data flow](https://github.com/libredb/libredb-studio/blob/main/docs/AGENT_DATA_FLOW.md).
- **Model-backed helpers** - query safety analysis, EXPLAIN-in-plain-English, AI-generated schema docs, data-profile summaries. Gemini / OpenAI / Ollama / custom; with no model set, no AI call is made. A key is required for Gemini and OpenAI only: Ollama and a custom endpoint count as configured without one.
- **Pro data grid** - millions of virtualized rows, inline editing, column filters, pivot table, CSV/JSON export.
- **Data visualization** - 8 chart types with aggregation and saved-chart dashboards.
- **Data privacy & masking** - automatic sensitive-column detection, RBAC-enforced masking, export protection.
- **Auth & SSO** - local email/password or OIDC (Auth0, Keycloak, Okta, Azure AD, Zitadel) with PKCE and role mapping.
- **Settings page (admin)** - every setting of the server, with where its value comes from. With `sqlite`, `libredb` or `postgres` storage, the AI model, the agent, MCP, the rate limits and the file limits are changed there without a restart; a value set in the environment wins.
- **DBA toolkit (admin)** - live monitoring dashboard, threshold alerts, full audit trail, and one-click maintenance in each engine's own terms, with nothing offered where an engine declares no maintenance statement.

<p align="center">
  <img src="https://raw.githubusercontent.com/libredb/libredb-studio/main/public/screenshots/erd-diagram.png" alt="Interactive ER Diagram" width="100%" />
  <br/><em>Interactive ER diagrams with real foreign-key edges and auto-layout.</em>
</p>

---

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `ADMIN_EMAIL` | ❌ | Admin email (default `admin@libredb.org`) |
| `ADMIN_PASSWORD` | ❌ | Admin password. Required only in strict mode (`AUTH_BOOTSTRAP=off`) with the local provider; otherwise generated on first start |
| `USER_EMAIL` | ❌ | Email of the optional non-admin account (default `user@libredb.org`; only read when `USER_PASSWORD` is set) |
| `USER_PASSWORD` | ❌ | Password of the optional non-admin account. Never generated - the account exists only when you set it |
| `JWT_SECRET` | ❌ | JWT signing secret (min 32 chars). Required only in strict mode; otherwise generated on first start |
| `AUTH_BOOTSTRAP` | ❌ | `on` (default) generates missing auth secrets on first start and prints the admin password once to the container log; `off` requires them explicitly |
| `AUTH_COOKIE_SECURE` | ❌ | `false` drops the `Secure` flag from auth cookies (browser reaches the app over plain HTTP, e.g. LAN/home server) |
| `NEXT_PUBLIC_AUTH_PROVIDER` | ❌ | `local` (default) or `oidc` |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | ❌ | OIDC SSO (required when `oidc`) |
| `OIDC_ROLE_CLAIM` / `OIDC_ADMIN_ROLES` / `OIDC_SCOPE` | ❌ | OIDC role mapping & scope |
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_API_URL` | ❌ | AI: `gemini`, `openai`, `ollama`, `custom`. With `sqlite`, `libredb` or `postgres` storage also on **Admin, Settings** |
| `LLM_MODEL_EFFORT` | No | Reasoning effort, `openai` only: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max` |
| `LLM_CONTEXT_WINDOW` | No | How many tokens the agent may count on, such as `32768`; unset uses what the model server states |
| `STORAGE_PROVIDER` | ❌ | `local` (default), `sqlite`, `libredb`, or `postgres` |
| `STORAGE_SQLITE_PATH` | ❌ | SQLite file path (e.g. `/app/data/libredb-storage.db`) |
| `STORAGE_LIBREDB_PATH` | No | LibreDB file path (when `STORAGE_PROVIDER=libredb`); default `/app/data/libredb-storage.libredb` |
| `STORAGE_POSTGRES_URL` | ❌ | PostgreSQL URL (when `STORAGE_PROVIDER=postgres`) |

Health check endpoint: `GET /api/db/health` · Container HTTP port: `3000`.

---

## Deploy

- **Kubernetes (Helm)** - `oci://ghcr.io/libredb/charts/libredb-studio` · [Artifact Hub](https://artifacthub.io/packages/search?repo=libredb-studio)
- **CapRover** - built into the official One-Click Apps catalog: **Apps → One-Click Apps/Databases** → search **LibreDB Studio**. No third-party repo to add.
- **PaaS** - one-click buttons for Koyeb & Render in the [GitHub README](https://github.com/libredb/libredb-studio#one-click-deploy).

---

## Links

- **Project website:** <https://libredb.org>
- **Source & docs:** <https://github.com/libredb/libredb-studio>
- **Contributing:** [CONTRIBUTING.md](https://github.com/libredb/libredb-studio/blob/main/CONTRIBUTING.md) - how to open an issue, run the test suite and send a pull request, alongside the [Code of Conduct](https://github.com/libredb/libredb-studio/blob/main/CODE_OF_CONDUCT.md)
- **Live demo:** <https://app.libredb.org>
- **DeepWiki docs:** <https://deepwiki.com/libredb/libredb-studio>
- **License:** MIT

---

## Star the project

LibreDB Studio is open source under the MIT license and free to use, with no paid tier gating any feature on this page. If it is useful to you, a star on GitHub is the clearest signal that the work is worth continuing.

<a href="https://github.com/libredb/libredb-studio"><img src="https://img.shields.io/github/stars/libredb/libredb-studio?style=social" alt="GitHub stars"></a>

<sub>This page mirrors <a href="https://github.com/libredb/libredb-studio/blob/main/DOCKERHUB.md">DOCKERHUB.md</a> in the GitHub repository.</sub>
