# CLAUDE.md

Guidance for Claude Code in this repo — conventions, rules, and gotchas only. Read the code and `docs/` for anything derivable from them.

> **This repo is published as the npm package `@libredb/studio`** — a CLI (`npx @libredb/studio`) plus an embeddable library surface built by `build:lib`. It is **not** embedded in `libredb-platform`: separate products since 2026-08-14, so "platform consumes this" is never a reason to keep or avoid anything (the platform integration rule file was deleted with that decision).

## Project Overview

Web-based SQL IDE for cloud-native teams: the engines its bundled provider packages declare (the type-ids in `engines[].id` of the bundled packages' manifests, the set `distribution/bundled/package.json` lists, are the engine list, listed by the generated `docs/DATABASE_PROVIDERS.md`, never a prose enumeration), plus AI query assistance.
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
bun run bundled:install  # the bundled provider set, before bun run test
bun dev                  # dev server (Turbopack)
bun run build            # production build
bun run format           # Biome formatter check (format:fix to write); CSS/JSON excluded
bun run lint             # oxlint, then its type-aware run (three promise rules), then the focused-test guard
bun run lint:oxc         # oxlint's first step only
bun run typecheck        # TypeScript 7 strict, the native tsc
bun run test             # every test file under tests/ (except its live/), one bun process per file
bun run test:unit        # one layer; also test:api, test:integration, test:hooks, test:security, test:evals, test:components
bun run test:e2e         # Playwright (builds and starts its own servers; see playwright.config.ts)
bun run test:coverage    # coverage report (merged lcov)
bun run coverage:check   # every line of src/ runs, except the blocks scripts/coverage-accepted-lines.json names
bun run build:lib        # tsup, then rollup-plugin-dts for declarations → @libredb/studio package dist (see rule below)
bun run attw             # type-resolution check against the packed tarball (run build:lib first)
bun run bundled:review   # rewrite distribution/bundled-review.json, the bundled engines' grants and confirmation records (a test holds it)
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

> **Toolchain rationale (Biome formatter-only, oxlint as the only linter, the narrow type-aware layer, attw) lives in `docs/TOOLCHAIN.md`.** Read it before changing any lint, format or packaging config.

> **Run `build:lib` after changing anything reachable from `src/exports/`** (workspace, providers, components, security, …) — `bun run build` (Next.js) does NOT update the package dist.

> **Tests, always `bun run test`, never bare `bun test` over a directory.** The runner ([`tests/run-tests.ts`](tests/run-tests.ts)) discovers every test file and runs each one in its own bun process, several at a time (`--jobs=N`, `--list`). `bun test tests/api` puts all of them in one process instead, where one file's `mock.module()` becomes every file's, because bun's module mocks are process-wide with no undo. To run one file, name it: `bun tests/run-tests.ts tests/unit/x.test.ts`.

> **Coverage:** `bun run test:coverage` is the same runner with `--coverage --merge-into=coverage/lcov.info`: one lcov per test file, merged by `scripts/merge-lcov.mjs`. Two files run without coverage on purpose; they are `COVERAGE_EXEMPT_FILES` in [`tests/runner/discover.ts`](tests/runner/discover.ts), with the reason in its docblock. Rationale: `docs/TOOLCHAIN.md`, "Coverage measurement".

## Pre-Commit Verification (MANDATORY)

Run the required-check gate set locally before claiming done. [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is the authority — this list mirrors it and can fall behind it:

```bash
bun install --frozen-lockfile && bun run bundled:install \
  && (cd vscode-extension && npm ci --ignore-scripts) \
  && bun run format && bun run lint && bun run typecheck && bun run knip \
  && bun run chart:check && bun run channels:showcase:check \
  && bun run readme:check && bun run providers:docs:check && bun run security:check \
  && bun run test && bun run build
```

A clean local pass is still not a guarantee: the same job also runs `build:lib`, `attw`, `lib:closure`, `lib:load` and `gofmt`/`go vet`/`go test` over `packaging/windows/launcher`, and the coverage gate below lives in a separate required job.

> **Line coverage is a hard CI gate (owner, 2026-12-13, #3313): every line of `src/` runs, except the blocks `scripts/coverage-accepted-lines.json` names; work TDD, always.** `scripts/check-coverage.mjs --every-line` fails the required `Unit & Integration Tests` job on any other line that does not run, and on a list entry whose block runs, is gone or is found more than once, so the list only shrinks: a change that makes a listed line run, or deletes it, removes its entry. A raise for a state an earlier check already refuses is first removed by a type, or by the earlier check handing back what it checked; it goes on the list only with its reason and the issue that removes it. Every behaviour change still lands with its tests **in the same PR**: write the failing test first, even unasked. No test is written only to cover a line no behaviour needs. `bun run test:coverage && bun run coverage:check` names each line and each entry that failed. The VS Code extension keeps its own floor of 99% of its lines. Measurement rationale: `docs/TOOLCHAIN.md`, "Coverage measurement".

## Architecture

- **DB drivers:** the two build configs do NOT externalize the same set, so read [`next.config.ts`](next.config.ts) and [`tsup.config.ts`](tsup.config.ts) rather than any prose list. A driver one build bundles is not always harmless: bundling rewrote a driver's `__dirname` to `/ROOT/...`, so its native addon could never load until #538 made that driver external. The storage layer's SQLite driver is `better-sqlite3`, Studio's own and no provider's.
- **Layout:** `docs/ARCHITECTURE.md` is the map, `docs/API_DOCS.md` the route reference and `docs/PROVIDER_HOST.md` Studio's side of a provider package. The provider contract and the provider author's guide are the SDK's (https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-sdk@0.5.0/sdk/CONTRACT.md, https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-sdk@0.5.0/sdk/README.md), carry no clause ids and move with the SDK. Per-engine facts are stated only by the generated `docs/DATABASE_PROVIDERS.md` and by a provider package's own document. `tests/unit/no-missing-document-citations.test.ts` refuses, in any tracked file, a cited document path that names no tracked file, a cited section title its document does not have, and a contract clause id. Key dirs: `distribution/bundled` (the bundled provider set), `src/lib/db` (the engine-neutral database layer), `src/lib/llm`, `src/lib/storage`, `src/workspace` + `src/exports` (the npm-package library surface), `src/proxy.ts` (RBAC middleware).

### Rules & patterns

A provider package lives in libredb/libredb-studio-plugins, which holds its code and tests 1:1 per type-id; Studio pins the published set in `distribution/bundled/package.json` and the SDK in `package.json`. A provider or SDK change is released there first; Studio then bumps the exact pin, runs the install that rewrites that pin's lockfile (the root `bun install` for the SDK, `bun install --ignore-scripts --linker=hoisted` inside `distribution/bundled/` for the set, since `bundled:install` is frozen), then `bun run bundled:install`, `bun run bundled:review`, `bun run providers:docs` and `bun scripts/generate-governance-manifest.ts --write`, and commits what the last three rewrite with the bump (`docs/TOOLCHAIN.md`, "The provider SDK and the bundled set").

- **DB abstraction:** Strategy Pattern. A provider package is written against the provider SDK (`@libredb/provider-sdk`, published from the plugins repository) and loaded by the host (`src/lib/provider-host/`). Inside `src/lib/db`, never branch on the type id; drive behaviour through capabilities/labels. Outside the provider layer, a per-engine fact is a row of a contract registry, never a type-id branch: the engine catalog, the connection group (`CONNECTION_FIELDS`, `SEED_ONLY_FIELDS`, the connection form and the connection string), the execution UI with its fence aliases, the query dialects, each tab type's editor language and each editor language's accent, the SQL grammar rows of `src/lib/db/sql-grammar/`, the SQL writing rows of `src/lib/db/sql-writing/`, the migration DDL rows of `src/lib/db/migration-ddl/` and the dialect request templates `src/lib/db/query-generators/` writes a tree click's text from are read from the record each engine's provider package serves from its manifest, with a declared function bound by its vocabulary name to Studio's shared SQL writing and migration DDL functions or to the package's own function on Studio's server, never in the browser; the redaction a query event keeps a statement under is the engine record's grant from its register row (`src/lib/db/sql-grammar/statement-redaction.ts`); `tests/unit/lib/no-engine-branches.test.ts` fails on any other branch on an engine id the published provider packages serve, outside its registries and its false positives with their reasons, and its debt list is empty, so a new branch is moved into a contract rather than listed.
- **Core imports into provider directories:** `src/lib/db/providers/` is gone since the legacy providers' deletion (#3204); `tests/unit/lib/db/provider-imports.test.ts` fails on a core import of any file that comes back there, and its allowlists are empty and only shrink. A statement language's confirmation row lives in its core family module (`src/lib/languages/<language>/` or `src/lib/sql/`), not beside a provider.
- **Manifest members:** a member of the published `@libredb/provider-sdk/manifest.schema.json` is required unless it passes the three tests in `$defs/engineDeclaration`'s description (one spelling of none, a probe showing Studio only does less under it, and the absent reading being what Studio did before it existed; a policy or MCP claim passes where its absence reads as its restrictive value, the one under which Studio grants least, so a claim whose restrictive value is true is stated only as false and reads true where it is left out); an optional member's absence is its only spelling of none, its absent reading is written once in the SDK's table (the plugins repository's `sdk/src/manifest/absent-readings.ts`), which its segment's composer reads and whose value stated the validator refuses as `default-stated`, and readers take the composed type. So a fact one engine states changes the SDK, its composer and that one package, never every manifest; the refusal of a required member any shipped engine holds only at its none value unless a `STAMPED_MEMBERS` entry names it moves to the libredb-studio-plugins repository's contract ratchet (#3451).
- **Auth:** `NEXT_PUBLIC_AUTH_PROVIDER` = `local` (email/password), `oidc` (PKCE → the same JWT cookie) or `openshift` (the cluster's OAuth server, its token kept in server memory under a session handle); read only through `src/lib/config/auth-provider.ts`, and any other value stops the boot; `src/proxy.ts` enforces RBAC (admin vs user). [`docs/OIDC.md`](docs/OIDC.md), [`docs/OPENSHIFT.md`](docs/OPENSHIFT.md).
- **Storage:** write-through cache — localStorage serves reads, `useStorageSync` pushes mutations to the server (debounced). `STORAGE_PROVIDER` (server-side only) = `local` | `sqlite` | `postgres`. [`docs/STORAGE.md`](docs/STORAGE.md).
- **API routes:** all backend in `src/app/api/`, except `/health`, which is a route at the app root so the plainest liveness path exists; JWT-protected except the public set in [`src/proxy.ts`](src/proxy.ts) — `/login`, `/launch`, `/api/auth/*`, `/health`, `/api/health`, `/api/db/health`, `/api/ready`, `/api/storage/config`, `/_next`, `/favicon.ico` and static assets — plus two machine paths gated by bearer credentials of their own instead of the JWT: the agent drive callback and /api/mcp. `src/proxy.ts` is the authority; do not restate the list elsewhere.

## Configuration

Every env var is documented with an example in [`.env.example`](.env.example). The one thing that file cannot show you: `STORAGE_PROVIDER` / `STORAGE_SQLITE_PATH` / `STORAGE_POSTGRES_URL` are **server-side only** (not `NEXT_PUBLIC_`) and are discovered at runtime via `/api/storage/config`.

## Database Connections

Connections are typed by `type`; per-provider fields, query formats and measured behaviours are stated by the generated `docs/DATABASE_PROVIDERS.md` and by a package's own document in the plugins repository where it has one. The non-SQL providers map onto the SQL-oriented interface by convention: read the provider doc before assuming a surface exists.

## Docker & Helm

- **Docker:** multi-stage Bun build, standalone Next.js output; build args `JWT_SECRET_BUILD`, `ADMIN_PASSWORD_BUILD`, `USER_PASSWORD_BUILD`. The Dockerfile declares no `HEALTHCHECK` — `GET /api/db/health` is wired in `docker-compose.example.yml` and the chart probes.
- **Helm:** lint with `helm lint charts/libredb-studio --strict`. Values: `charts/libredb-studio/README.md`; rationale: [`docs/HELM_CHART.md`](docs/HELM_CHART.md).

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
