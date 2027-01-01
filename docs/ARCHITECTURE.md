# Architecture

A map of the code for a contributor: what runs where, and which directory owns which part.
Each directory's own docblocks hold the detail; this page names where to start reading.

## Three shapes of one codebase

Studio runs in three shapes, and each draws its own chrome around the same editor, so a change verified in one is not verified in the others.

- **The standalone server.** A Next.js app ([`src/app/`](../src/app/)), built with `DOCKER_BUILD=true`, which turns on Next.js's standalone output, into a payload of `server.js`, its traced `node_modules`, the sample assets and the bundled providers directory.
  Every server channel runs that payload: the Docker images, the Helm chart, the OpenShift operator, the npx launcher, the desktop app and the system packages ([DISTRIBUTION.md](DISTRIBUTION.md)).
  The page is [`src/components/Studio.tsx`](../src/components/Studio.tsx).
- **The npm package `@libredb/studio`.** Its launcher, [`bin/studio.js`](../bin/studio.js), downloads and verifies the standalone payload of its version and starts it, and serves `providers lock`.
  Its library, built by `bun run build:lib` from [`src/exports/`](../src/exports/), lets another app embed the workspace: `@libredb/studio/workspace` exports `StudioWorkspace` ([`src/workspace/`](../src/workspace/)), which reaches the host app's server through callbacks the host passes, and `@libredb/studio/providers` gives that server the provider factory over the provider packages the library's build carries ([EMBEDDING.md](EMBEDDING.md)).
- **The VS Code extension** ([`vscode-extension/`](../vscode-extension/), [vscode-extension/ARCHITECTURE.md](../vscode-extension/ARCHITECTURE.md)).
  Its host ([`vscode-extension/src/host/`](../vscode-extension/src/host/)) forks a backend child ([`vscode-extension/src/backend/`](../vscode-extension/src/backend/)) that runs Studio's database layer and provider host under Node.js, and draws results in a webview ([`vscode-extension/src/webview/`](../vscode-extension/src/webview/)).

## Boot

On the standalone server, `register()` in [`src/instrumentation.ts`](../src/instrumentation.ts) runs once per process before any request is served, in this order: the uncaught-exception exit and the shutdown handler, Studio's storage location and providers directories, the auth bootstrap and the boot preflights, the provider host core, the admission of the provider packages and the install of the engine catalog, the governance check against the admitted packages, the credential re-seal when asked, the first read of the stored settings, which boot never waits for, the governance snapshot when governance is on, the startup banner, the agent resume sweep, and the copy of the built-in samples, which boot never waits for.
A preflight that refuses the configuration stops the boot with exit 1 and a banner that names the setting.
The VS Code backend's entry, [`vscode-extension/src/backend/main.ts`](../vscode-extension/src/backend/main.ts), installs the same host core and admits the extension's bundled packages before it answers a request.

## A request, end to end

1. The browser calls a route under `/api/` ([API_DOCS.md](API_DOCS.md)).
2. [`src/proxy.ts`](../src/proxy.ts) runs first: the origin check, the public paths, the session cookie or a bearer token, and the `admin` role for `/admin`.
3. The route handler in [`src/app/api/`](../src/app/api/) verifies the session again and applies the rate limit ([`src/lib/api/require-session.ts`](../src/lib/api/require-session.ts)), since the proxy is not the authorization boundary.
4. It resolves the connection: a connection the browser sent, or an operator's seeded one by its `seed:` id ([`src/lib/seed/resolve-connection.ts`](../src/lib/seed/resolve-connection.ts)).
5. A caller facade under [`src/lib/api/`](../src/lib/api/) takes a session from the provider factory ([`src/lib/db/factory.ts`](../src/lib/db/factory.ts)), which caches one session per connection, owner and purpose and closes idle ones.
6. The call goes through the process's one host core to the provider package's session ([`src/lib/provider-host/core/`](../src/lib/provider-host/core/)), under a deadline and the request's signal.
7. The answer, or an error with its record, goes back as JSON ([`src/lib/api/error-body.ts`](../src/lib/api/error-body.ts)).

## Engines: the provider packages

Studio holds no engine's code and branches on no engine id.
Every engine is served by a provider package published from [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), written against `@libredb/provider-sdk` ([its source](https://github.com/libredb/libredb-studio-plugins/tree/main/sdk)).
A package's manifest, `libredb-provider.json`, states the engine as data: its connection form, its query language, its editor language, its object model, its SQL grammar and its claims.
Studio's side, from the providers directories through the lock and admission to the session a call runs on, is [PROVIDER_HOST.md](PROVIDER_HOST.md).

The engine-neutral database layer is [`src/lib/db/`](../src/lib/db/).
Its one answer to which engine a connection's `type` names is the server's engine catalog ([`server-catalog.ts`](../src/lib/db/server-catalog.ts)), composed at boot from the admitted manifests.
Every per-engine fact outside the provider layer is a row of a contract registry read from that record: the connection form and connection string, the execution UI, the query dialects, the editor languages, the SQL grammar ([`sql-grammar/`](../src/lib/db/sql-grammar/)), the SQL Studio writes ([`sql-writing/`](../src/lib/db/sql-writing/)), the migration DDL ([`migration-ddl/`](../src/lib/db/migration-ddl/)) and the request a tree click writes ([`query-generators/`](../src/lib/db/query-generators/)).
A claim a manifest makes is granted as the more restrictive of the request and Studio's grant register ([`claim-grants.ts`](../src/lib/db/claim-grants.ts), [`grant-register/`](../src/lib/grant-register/)).
[`tests/unit/lib/no-engine-branches.test.ts`](../tests/unit/lib/no-engine-branches.test.ts) fails on a branch on an engine id anywhere else.

The browser reads the same catalog as data from `GET /api/engines` ([`src/lib/catalog/`](../src/lib/catalog/)), and never runs a package's code: SQL that a package's own function writes is asked of the server.

## Studio and the plugins repository

A change to the SDK or to a provider package is made, tested and released in [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), which publishes the new version to npm.
Studio never edits that code: it takes a release by bumping an exact pin, the SDK's in the root `package.json` or a provider's in the bundled set, [`distribution/bundled/package.json`](../distribution/bundled/package.json).
The same change rewrites the lockfile of what moved and regenerates the bundled review, `distribution/bundled-review.json`, and the provider list, [DATABASE_PROVIDERS.md](DATABASE_PROVIDERS.md), so a changed grant or engine shows as a diff ([TOOLCHAIN.md](TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).
Links from Studio into the plugins repository name its `main` branch and no version, so a bump changes no comment and no page that says the same as before; [`tests/unit/plugins-repository-links.test.ts`](../tests/unit/plugins-repository-links.test.ts) refuses a written release tag.
Every distribution ships the bundled set, installed afresh from that lockfile ([DISTRIBUTION.md](DISTRIBUTION.md#bundled-providers-directory)).
An operator adds further packages without rebuilding Studio: a providers directory of their own, locked by the lock command, that the server admits at boot ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-a-package)).

## The browser application

[`src/components/`](../src/components/) holds the UI, [`src/hooks/`](../src/hooks/) its state and calls, and [`src/components/ui/`](../src/components/ui/) the shared primitives.
The editor is Monaco, loaded from a copy the build stages under `public/monaco/` ([`src/lib/editor/`](../src/lib/editor/)).
Results, charts, the schema diagram, the schema diff and the object tree each have their own directory under `src/components/` and `src/lib/`.

## Storage

What a user keeps (connections, saved queries, history, settings) is a write-through cache: `localStorage` serves every read, and [`src/hooks/use-storage-sync.ts`](../src/hooks/use-storage-sync.ts) pushes each change to the server, debounced.
`STORAGE_PROVIDER` chooses the server side: `local` keeps nothing on the server, `sqlite`, `libredb` and `postgres` keep each user's collections in Studio's own database ([`src/lib/storage/`](../src/lib/storage/)).
The setting is server-only, and the browser learns it from `GET /api/storage/config`.
Credentials stored on the server are always encrypted, with `STORAGE_ENCRYPTION_KEY` or, when it is unset, a key derived from `JWT_SECRET` ([STORAGE.md](STORAGE.md#credential-encryption-at-rest)).

## Sign-in and roles

`NEXT_PUBLIC_AUTH_PROVIDER` is `local` (email and password, with optional TOTP and passkeys), `oidc` (an identity provider, PKCE) or `openshift` (the cluster's OAuth server); it is read only through [`src/lib/config/auth-provider.ts`](../src/lib/config/auth-provider.ts), and any other value stops the boot.
Each mode ends in the same signed session cookie, carrying the user and a role, `admin` or `user`.
An administrator also reaches `/admin` and the routes that change the server ([`src/app/admin/`](../src/app/admin/)).
Admin, Settings shows every setting of the server from one list ([`src/lib/settings/`](../src/lib/settings/)), which decides for each whether its value may leave the server.
[`save.ts`](../src/lib/settings/save.ts) carries out a save, which has the setting's own reader check the new values before anything is written.
A reader asks [`values.ts`](../src/lib/settings/values.ts) for the environment first and then for what the server store holds.
[`stored.ts`](../src/lib/settings/stored.ts) is the one service that reads, checks and writes the store's record, installed by the boot; the npm package and the VS Code extension have none ([STORAGE.md](STORAGE.md#the-settings-tables)).
It answers through [`stored-source.ts`](../src/lib/settings/stored-source.ts), which checks each stored value, and [`model-key.ts`](../src/lib/settings/model-key.ts), which alone seals and opens the key of the AI model.
Under governance a control plane decides who may use which connection ([GOVERNANCE.md](GOVERNANCE.md), [`src/lib/governance/`](../src/lib/governance/)).

## Operator connections

An operator can seed connections from a file, a Kubernetes cluster or a platform's discovery, with secrets resolved on the server ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md), [`src/lib/seed/`](../src/lib/seed/)).
A seeded connection is addressed by its `seed:` id, so its credentials never reach the browser.

## AI, the agent and MCP

- **AI assistance** ([`src/lib/llm/`](../src/lib/llm/)): one model client chosen by `LLM_PROVIDER`, used by the `/api/ai/` routes to explain a plan, document a schema and judge a statement's risk.
- **The agent** ([`src/lib/agent/`](../src/lib/agent/)): a run that reads a database for an objective, under the engine's read-only boundary, recorded in a durable run ledger; [`runtime.ts`](../src/lib/agent/runtime.ts) is its composition root, and the routes under `/api/agent/` carry HTTP only.
- **MCP** ([`src/lib/mcp/`](../src/lib/mcp/)): `/api/mcp` serves the user's own MCP client with a scoped token, offering the operator's seeded connections the token reaches and, where the operator allows it, the user's own stored connections ticked for MCP ([MCP.md](MCP.md#a-users-own-connections)).

What leaves Studio for a model provider is described in [AGENT_DATA_FLOW.md](AGENT_DATA_FLOW.md).

## Security boundaries

[SECURITY_CONTROLS.md](SECURITY_CONTROLS.md) lists the controls; `bun run security:check --list` prints the tests that hold each one.
The boundaries the code keeps: the proxy and each route both check the session; a provider package is admitted only through its lock and admission, and its code runs only on the server; the browser never holds a seeded connection's secrets; and an exception nobody catches ends the process ([DISTRIBUTION.md](DISTRIBUTION.md#uncaught-errors-and-restarts)).

## The stack

The versions are those [`package.json`](../package.json) pins.

- Next.js with the App Router, React and TypeScript; Bun installs the dependencies, runs the dev server and runs the tests.
- Tailwind CSS with theme variables ([ui/theming.md](ui/theming.md)), and Radix UI primitives in the shadcn/ui layout ([`components.json`](../components.json)).
- The Monaco editor; TanStack Table and TanStack Virtual for the results grid; Recharts for charts; React Flow with an ELK layout for the schema diagram.
- `jose` signs and verifies the session, `openid-client` runs the OIDC and OpenShift sign-in, and `@simplewebauthn/server` checks passkeys.

## Where the rest lives

- [TOOLCHAIN.md](TOOLCHAIN.md): the formatter, the linters, the test runner, coverage, packaging and the extension's build.
- [`tests/`](../tests/): unit, API, integration, hook, component, security and evaluation tests.
- [`e2e/`](../e2e/): the Playwright tests.
- [`charts/libredb-studio/`](../charts/libredb-studio/), [`operator/`](../operator/), [`deploy/`](../deploy/), [`packaging/`](../packaging/) and [`desktop/`](../desktop/): the channels ([DISTRIBUTION.md](DISTRIBUTION.md)).
