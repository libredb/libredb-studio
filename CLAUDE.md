# CLAUDE.md

Guidance for Claude Code in this repo — conventions, rules, and gotchas only. Read the code and `docs/` for anything derivable from them.

> **This repo is published as the npm package `@libredb/studio`** — a CLI (`npx @libredb/studio`) plus an embeddable library surface built by `build:lib`. It is **not** embedded in `libredb-platform`: separate products since 2026-08-14, so "platform consumes this" is never a reason to keep or avoid anything (`.claude/rules/platform-integration.md` was deleted with that decision).

## Project Overview

Web-based SQL IDE for cloud-native teams: the engines its bundled provider packages declare (the type-ids in `engines[].id` of `packages/provider-*/libredb-provider.json` are the engine list, listed by the generated `docs/DATABASE_PROVIDERS.md`, never a prose enumeration), plus AI query assistance.
It runs **two ways**, as a standalone Next.js app and as a published npm package, and the two render different chrome, so a UI change verified in one is not verified in the other.

## Branching & PRs

> **Trunk-based: feature branch → `main` → tag.** Open every PR with `gh pr create --base main`; there is no `dev` branch and no long-lived `release/*` branches. `main` is protected: PRs required, and `Lint, Typecheck and Build`, `Unit & Integration Tests`, `Secret Scan`, `Engine Smoke - Build Payload` and `Out-of-tree Provider Acceptance` must pass (SonarCloud is not required and runs on `main` only).
> On a pull request `ci.yml` runs only the jobs behind the required checks plus Helm Chart Lint; the cross-platform, VS Code extension, e2e, smoke, live and SonarCloud jobs run on push to `main`, or on a branch with `gh workflow run ci.yml --ref <branch>`.
>
> **Tag namespace.** Product releases are bare semver tags on `main` — **no `v` prefix**; the `v`-prefixed tags below 0.9.28 are frozen history, and chart releases use a separate `libredb-studio-<chart version>` namespace, and the VS Code extension `vscode-extension-<version>` ([`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md), "VS Code extension (Marketplace)"). So `git tag | tail` is not "the latest release". Cutting one is the user-invoked `/cut-release` skill ([`.claude/skills/cut-release/SKILL.md`](.claude/skills/cut-release/SKILL.md)) — ask for it, never improvise.
>
> **Two version gates, both enforced by the required check.** A PR bumping the `package.json` version must also run `bun run chart:bump` **and `make -C operator bundle`** and commit both (#138; the OLM CSV takes its version and controller image tag from `package.json`) — tag only once both are on `main`, since the tag ref is what the operator image and bundle build from. A PR changing any packaged file under `charts/libredb-studio/` must ALSO bump `Chart.yaml version` **by hand** when the current chart version is already released (#167) — `chart:bump` skips it while `appVersion` is in sync — plus the README `--version` examples.

## GitHub

* Repo: https://github.com/libredb/libredb-studio
* Image (canonical): `ghcr.io/libredb/libredb-studio:latest` — use GHCR in every copy-paste example (Docker Hub `libredb/libredb-studio` is a mirror only)
* Helm: repo `https://libredb.org/libredb-studio/` · OCI `oci://ghcr.io/libredb/charts/libredb-studio` · [ArtifactHub](https://artifacthub.io/packages/helm/libredb-studio/libredb-studio)

## Development Commands

```bash
bun install              # deps (Bun preferred)
bun dev                  # dev server (Turbopack)
bun run build            # production build
bun run format           # Biome formatter check (format:fix to write); CSS/JSON excluded
bun run lint             # oxlint (fast, syntactic) then ESLint 9
bun run lint:oxc         # oxlint only
bun run typecheck        # TypeScript strict
bun run test             # every test file under tests/ and packages/*/tests/ (except their live/), one bun process per file
bun run test:unit        # one layer; also test:api, test:integration, test:hooks, test:security, test:evals, test:components
bun run test:e2e         # Playwright (builds and starts its own servers; see playwright.config.ts)
bun run test:coverage    # coverage report (merged lcov)
bun run coverage:check   # enforce the line coverage floors on the merged lcov: 99% of the report, 90% of each package and of src/
bun run build:lib        # tsup → @libredb/studio package dist (see rule below)
bun run attw             # type-resolution check against the packed tarball (run build:lib first)
bun run shortcuts:sync   # rewrite the shortcut line of docs/FEATURES.md from the shortcut registry (a test holds it)
# drift guards, all five run inside the required "Lint, Typecheck and Build" check:
bun run chart:check              # chart version sync guard (#138; CI sets CHART_SYNC_STRICT=1 and fetches origin/main)
bun run channels:showcase:check  # login channel showcase drift guard (#425)
bun run readme:check             # localized README drift guard (#317)
bun run providers:docs:check     # generated provider list and README engine blocks (providers:docs writes them)
bun run security:check           # security posture drift guard
# VS Code extension (vscode-extension/, npm; after the root bun install; docs/TOOLCHAIN.md "VS Code extension")
(cd vscode-extension && npm ci --ignore-scripts && npm run build)   # host and child bundles, metafile checks, notices
(cd vscode-extension && npm run test:unit && npm run coverage:check) # its own coverage floor, unit leg only
(cd vscode-extension && LIBREDB_BACKEND_RUNTIME=node npm run test:integration)  # or =vscode (P5)
(cd vscode-extension && xvfb-run -a npm run test:e2e && npm run package)        # e2e needs a display on Linux
```

> **Toolchain rationale (Biome formatter-only, oxlint in front of ESLint, the narrow type-aware layer, attw) lives in `docs/TOOLCHAIN.md`.** Read it before changing any lint, format or packaging config.

> **Run `build:lib` after changing anything reachable from `src/exports/`** (workspace, providers, components, security, …) — `bun run build` (Next.js) does NOT update the package dist.

> **Tests, always `bun run test`, never bare `bun test` over a directory.** The runner ([`tests/run-tests.ts`](tests/run-tests.ts)) discovers every test file and runs each one in its own bun process, several at a time (`--jobs=N`, `--list`). `bun test tests/api` puts all of them in one process instead, where one file's `mock.module()` becomes every file's, because bun's module mocks are process-wide with no undo. To run one file, name it: `bun tests/run-tests.ts tests/unit/x.test.ts`.

> **Coverage:** `bun run test:coverage` is the same runner with `--coverage --merge-into=coverage/lcov.info`: one lcov per test file, merged by `scripts/merge-lcov.mjs`. Two files run without coverage on purpose; they are `COVERAGE_EXEMPT_FILES` in [`tests/runner/discover.ts`](tests/runner/discover.ts), with the reason in its docblock. Rationale: `docs/TOOLCHAIN.md`, "Coverage measurement".

## Pre-Commit Verification (MANDATORY)

Run the required-check gate set locally before claiming done. [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is the authority — this list mirrors it and can fall behind it:

```bash
(cd vscode-extension && npm ci --ignore-scripts) \
  && bun run format && bun run lint && bun run typecheck && bun run knip \
  && bun run chart:check && bun run channels:showcase:check \
  && bun run readme:check && bun run providers:docs:check && bun run security:check \
  && bun run test && bun run build
```

A clean local pass is still not a guarantee: the same job also runs `build:lib`, `attw`, `lib:closure`, `lib:load` and `gofmt`/`go vet`/`go test` over `packaging/windows/launcher`, and the coverage gate below lives in a separate required job.

> **Line coverage is a hard CI gate with two floors (owner, 2026-12-08, #3184): 99% of the lines of the merged report, and 90% of the lines of each workspace package and of `src/` as a whole; work TDD, always.** `scripts/check-coverage.mjs` fails the required `Unit & Integration Tests` job under either floor, and every behaviour change still lands with its tests **in the same PR**: write the failing test first, even unasked. No test is written only to cover a line no behaviour needs. Under a floor, `bun run test:coverage && bun run coverage:check` names what failed, the whole report or an area, and prints its uncovered file:line ranges. Once the provider packages have left the repository, Studio's source is checked at 100% line coverage (#3313). Measurement rationale: `docs/TOOLCHAIN.md`, "Coverage measurement".

## Architecture

- **DB drivers:** the two build configs do NOT externalize the same set, so read [`next.config.ts`](next.config.ts) and [`tsup.config.ts`](tsup.config.ts) rather than any prose list. A driver one build bundles is not always harmless: bundling rewrote a driver's `__dirname` to `/ROOT/...`, so its native addon could never load until #538 made that driver external. The storage layer's SQLite driver is `better-sqlite3`, Studio's own and no provider's.
- **Layout:** `docs/ARCHITECTURE.md` is the map, `docs/API_DOCS.md` the route reference and `docs/PROVIDER_HOST.md` Studio's side of a provider package. The provider contract and the provider author's guide are the SDK's (`packages/provider-sdk/CONTRACT.md`, `packages/provider-sdk/README.md`), carry no clause ids and move with the SDK; the old contract `docs/providers/CONTRACT.md` stays parked at `../parked-docs/`, and the clause ids `src/` and `tests/` still cite go in the citation sweep (#3321). The documents engine switches edited are parked there too until M18b writes the documentation end to end (owner, 2026-12-04): `docs/PROVIDER_IMPORTS.md` and `docs/providers/`, each at its repository path under `../parked-docs/` (`docs/PROVIDER_IMPORTS.md` is `../parked-docs/docs/PROVIDER_IMPORTS.md`), with the restore rule in `../parked-docs/README.md` and the tests parked with them in `../parked-docs/parked-tests-2026-12-04.md`. A citation of a parked document's repository path under `src/` or `tests/` names that copy and stays until that sweep reaches it, and anywhere else `tests/unit/no-missing-document-citations.test.ts` refuses it, as it refuses a clause id; no change edits a parked document, links one from a tracked file, or adds a test that reads one. Key dirs: `packages/provider-<name>` (the provider packages), `src/lib/db` (the engine-neutral database layer), `src/lib/llm`, `src/lib/storage`, `src/workspace` + `src/exports` (the npm-package library surface), `src/proxy.ts` (RBAC middleware).

### Rules & patterns

> **Providers are the lifeblood of this project: keep the triad, code and tests in lockstep, the document leg paused until M18b**, 1:1 per type-id a provider package's manifest declares (`engines[].id`):
> - Code: `packages/provider-<name>/src/` · Tests: `packages/provider-<name>/tests/integration/<type-id>-provider.test.ts`.
>   A package serves the type-ids its provider manifest declares, one of which names its directory; each type-id is declared by exactly one package.
>   `tests/unit/db/provider-triad.test.ts` holds this for every engine a provider package of the repository declares, and a test finds a provider's files through `tests/helpers/provider-layout.ts`.
> - **Agent leg.** None in core: an engine's agent overlay is its manifest's `agent.overlay`.
> - Code and tests stay 1:1 per type-id and change together **in the same PR**. The document leg is paused until M18b (owner, 2026-12-04): the per-engine documents of `docs/providers/` are parked (see Layout), a package document under `packages/provider-<name>/docs/` is the package's own, and the triad test requires none.

- **DB abstraction:** Strategy Pattern. A provider package is written against the provider SDK (`packages/provider-sdk`) and loaded by the host (`src/lib/provider-host/`). Inside `src/lib/db`, never branch on the type id; drive behaviour through capabilities/labels. Outside the provider layer, a per-engine fact is a row of a contract registry, never a type-id branch: the engine catalog, the connection group (`CONNECTION_FIELDS`, `SEED_ONLY_FIELDS`, the connection form and the connection string), the execution UI with its fence aliases, the query dialects, each tab type's editor language and each editor language's accent, the SQL grammar rows of `src/lib/db/sql-grammar/`, the SQL writing rows of `src/lib/db/sql-writing/`, the migration DDL rows of `src/lib/db/migration-ddl/` and the dialect request templates `src/lib/db/query-generators/` writes a tree click's text from are read from the record each engine's provider package serves from its manifest, with a declared function bound by its vocabulary name to Studio's shared SQL writing and migration DDL functions or to the package's own function on Studio's server, never in the browser; the redaction a query event keeps a statement under is the engine record's grant from its register row (`src/lib/db/sql-grammar/statement-redaction.ts`); `tests/unit/lib/no-engine-branches.test.ts` fails on any other branch on an engine id the published provider packages serve, outside its registries and its false positives with their reasons, and its debt list is empty, so a new branch is moved into a contract rather than listed.
- **Core imports into provider directories:** `src/lib/db/providers/` is gone since the legacy providers' deletion (#3204); `tests/unit/lib/db/provider-imports.test.ts` fails on a core import of any file that comes back there, and its allowlists are empty and only shrink. A statement language's confirmation row lives in its core family module (`src/lib/languages/<language>/` or `src/lib/sql/`), not beside a provider.
- **Manifest members:** a member of `packages/provider-sdk/src/manifest/manifest.schema.json` is required unless it passes the three tests in `$defs/engineDeclaration`'s description (one spelling of none, a probe showing Studio only does less under it, and the absent reading being what Studio did before it existed; a policy or MCP claim passes where its absence reads as its restrictive value, the one under which Studio grants least, so a claim whose restrictive value is true is stated only as false and reads true where it is left out); an optional member's absence is its only spelling of none, its absent reading is written once in the SDK's table (`packages/provider-sdk/src/manifest/absent-readings.ts`), which its segment's composer reads and whose value stated the validator refuses as `default-stated`, and readers take the composed type. So a fact one engine states changes the SDK, its composer and that one package, never every manifest; `scripts/isolation-ratchet.ts` refuses a required member any shipped engine holds only at its none value unless a `STAMPED_MEMBERS` entry names it.
- **Auth:** `NEXT_PUBLIC_AUTH_PROVIDER` = `local` (email/password), `oidc` (PKCE → the same JWT cookie) or `openshift` (the cluster's OAuth server, its token kept in server memory under a session handle); read only through `src/lib/config/auth-provider.ts`, and any other value stops the boot; `src/proxy.ts` enforces RBAC (admin vs user). [`docs/OIDC.md`](docs/OIDC.md), [`docs/OPENSHIFT.md`](docs/OPENSHIFT.md).
- **Storage:** write-through cache — localStorage serves reads, `useStorageSync` pushes mutations to the server (debounced). `STORAGE_PROVIDER` (server-side only) = `local` | `sqlite` | `postgres`. [`docs/STORAGE.md`](docs/STORAGE.md).
- **API routes:** all backend in `src/app/api/`, except `/health`, which is a route at the app root so the plainest liveness path exists; JWT-protected except the public set in [`src/proxy.ts`](src/proxy.ts) — `/login`, `/launch`, `/api/auth/*`, `/health`, `/api/health`, `/api/db/health`, `/api/ready`, `/api/storage/config`, `/_next`, `/favicon.ico` and static assets — plus two machine paths gated by bearer credentials of their own instead of the JWT: the agent drive callback and /api/mcp. `src/proxy.ts` is the authority; do not restate the list elsewhere.

## Configuration

Every env var is documented with an example in [`.env.example`](.env.example). The one thing that file cannot show you: `STORAGE_PROVIDER` / `STORAGE_SQLITE_PATH` / `STORAGE_POSTGRES_URL` are **server-side only** (not `NEXT_PUBLIC_`) and are discovered at runtime via `/api/storage/config`.

## Database Connections

Connections are typed by `type`; per-provider fields, query formats and measured behaviours live in the per-engine documents, parked until M18b at `../parked-docs/docs/providers/<type-id>.md`, or a package's `packages/provider-<name>/docs/<type-id>.md` (the API reference is parked too, see Layout above). The non-SQL providers map onto the SQL-oriented interface by convention: read the provider doc before assuming a surface exists.

## Docker & Helm

- **Docker:** multi-stage Bun build, standalone Next.js output; build args `JWT_SECRET_BUILD`, `ADMIN_PASSWORD_BUILD`, `USER_PASSWORD_BUILD`. The Dockerfile declares no `HEALTHCHECK` — `GET /api/db/health` is wired in `docker-compose.example.yml` and the chart probes.
- **Helm:** lint with `helm lint charts/libredb-studio --strict`. Values: `charts/libredb-studio/README.md`; rationale: [`docs/HELM_CHART.md`](docs/HELM_CHART.md).

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
