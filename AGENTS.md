# AGENTS.md

Instructions for coding agents working in this repository.
People start at [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Project

LibreDB Studio is a browser-based database IDE, run as a standalone Next.js app and shipped as the npm package `@libredb/studio`, a CLI plus a library built from `src/exports/`.
The two render different chrome, so a UI change verified in one is not verified in the other.
It is not embedded in libredb-platform: the two are separate products since 2026-08-14.
The engines are the ones the bundled provider packages pinned in `distribution/bundled/package.json` declare, listed only by the generated [docs/DATABASE_PROVIDERS.md](docs/DATABASE_PROVIDERS.md); never count them in prose (`tests/unit/no-engine-count-in-documents.test.ts`) and never enumerate them.
Per-engine facts (fields, query formats, measured behaviour) are stated only there and in a provider package's own document; read it before assuming a non-SQL engine has a surface.
Provider packages and the provider SDK live in [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), are released there first and reach Studio as an exact pin bump ([docs/TOOLCHAIN.md](docs/TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).

## Commands

```bash
bun install && bun run bundled:install            # dependencies, then the bundled provider set the tests load
bun run test                                      # every test file under tests/ except tests/live/, one bun process each
bun tests/run-tests.ts tests/unit/x.test.ts       # one file
bun run test:coverage && bun run coverage:check   # names each line of src/ that does not run
bun run test:e2e                                  # Playwright, builds and starts its own servers
bun run build:lib && bun run attw                 # the npm package dist and its type resolution
```

Never run bare `bun test` over a directory: module state, globals, `process.env` and prototype members set by one file reach the next file in the same process (a module mock no longer does, since Bun 1.5).
Run `bun run build:lib` after changing anything reachable from `src/exports/`; `bun run build` does not update the package dist.

### VS Code extension

`vscode-extension/` builds with npm after the root `bun install` ([docs/TOOLCHAIN.md](docs/TOOLCHAIN.md#vs-code-extension)); run these from the repository root:

```bash
(cd vscode-extension && npm ci --ignore-scripts && npm run typecheck && npm run build)   # the root typecheck excludes it; bundles, metafile checks, notices
(cd vscode-extension && npm run test:unit && npm run coverage:check && npm run test:browser)   # unit leg at 99% of its lines; browser leg after bunx playwright install chromium
(cd vscode-extension && LIBREDB_BACKEND_RUNTIME=node npm run test:integration)          # or =vscode
(cd vscode-extension && xvfb-run -a npm run test:e2e && npm run package && npm run test:vsix)   # e2e needs a display on Linux; test:vsix installs the packed VSIX
```

## Before you finish

Run this gate locally: it covers most of `Lint, Typecheck and Build` and `Unit & Integration Tests`, and [.github/workflows/ci.yml](.github/workflows/ci.yml) is the authority this list can fall behind.

```bash
bun install --frozen-lockfile && bun run bundled:install && (cd vscode-extension && npm ci --ignore-scripts) \
  && bun run format && bun run lint && bun run typecheck && bun run knip \
  && bun run chart:check && bun run channels:showcase:check && bun run readme:check \
  && bun run providers:docs:check && bun run models:docs:check && bun run security:check && bun run test && bun run build
```

CI also runs `build:lib`, `attw`, `lib:closure`, `lib:load`, `lib:lock`, and `gofmt`, `go vet` and `go test` over `packaging/windows/launcher`, and enforces line coverage in its own required job.
The required `Secret Scan`, `Engine Smoke - Build Payload` and `Out-of-tree Provider Acceptance` checks run only in CI, and CI runs the tests with Helm and `LIBREDB_REQUIRE_HELM=1`, which fails a chart test that a local run without Helm only lists as not run.

## Tests and coverage

- Every behaviour change lands with its tests in the same pull request; write the failing test first.
- Every line of `src/` must run, except the blocks `scripts/coverage-accepted-lines.json` names, and that list only shrinks: `coverage:check` also fails on an entry whose block runs, is gone or is found more than once.
- A throw for a state an earlier check already refuses is first removed, by a type or by the earlier check handing back what it checked; only when that is not yet possible does it go on the list, with its reason and the issue that removes it.
- No test is written only to cover a line no behaviour needs.

## Rules

- Never branch on an engine type id: a per-engine fact is a row of a contract registry read from the engine's manifest record ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) lists them).
  `tests/unit/lib/no-engine-branches.test.ts` fails on such a branch, and `tests/unit/isolation-ratchet.test.ts` on engine knowledge added to Studio's source outside `src/lib/grant-register/`, so a new per-engine fact moves into a contract.
- `src/lib/db/providers/` is gone; `tests/unit/lib/db/provider-imports.test.ts` fails on a core import of any file that comes back there.
- `NEXT_PUBLIC_AUTH_PROVIDER` (`local`, `oidc` or `openshift`) is read only through `src/lib/config/auth-provider.ts` (`tests/unit/lib/config/auth-provider-single-reader.test.ts`), and any other value stops the boot.
- `src/proxy.ts` enforces RBAC and is the only list of the public routes (`tests/api/proxy.test.ts` pins it); do not restate it.
- Every environment variable `src/` reads is documented with an example in `.env.example` (`tests/unit/env-documentation.test.ts`); the `STORAGE_*` variables are server-side only, never `NEXT_PUBLIC_`, and the browser learns only the storage mode, from `/api/storage/config`.
- The two builds do not externalize the same database drivers: read `next.config.ts` and `tsup.config.ts`, not a prose list.
- A cited document path with a directory, and its section title, must exist and a contract clause id is refused (`tests/unit/no-missing-document-citations.test.ts`), though a root-level path is not checked; every relative Markdown link resolves (`tests/unit/doc-links.test.ts`).

## Generated files

Change these only through their generator, then commit the output; a check or test fails on drift, except for the Next.js blocks, which `next dev` rewrites.

- `bun run providers:docs`: `docs/DATABASE_PROVIDERS.md` and the README engine blocks.
- `bun run models:docs`: the model roster block of `docs/llms/README.md`.
- `bun run openai:windows`: `src/lib/agent/context/window/openai-windows.generated.json`, the windows of OpenAI's own models.
- `bun run bundled:review`: `distribution/bundled-review.json`.
- `bun run engines:reserved`: `distribution/reserved-engines.json`, from the pinned `@libredb/provider-catalog`.
- `bun run shortcuts:sync`: the shortcut line of `docs/FEATURES.md`.
- `bun run channels:showcase`, `bun run editor:languages` and `bun run yaml:entry:generate`: the `*.generated.*` files under `src/lib/distribution/`, `src/lib/editor/` and `src/lib/yaml/`.
- `bun run prose:baseline` and `bun run isolation:baseline`: the ratchet baselines under `tests/unit/`, which only fall.
- `bun run distribution:matrix`: the marked regions of `distribution/CHANNELS.md`.
- `bun scripts/generate-governance-manifest.ts --write`: `tests/fixtures/governance/contract-v1.json`.
- The two Next.js blocks at the end of this file: `next dev` writes them, so never edit them by hand.

## Documents

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) is the map, [docs/API_DOCS.md](docs/API_DOCS.md) the route reference and [docs/PROVIDER_HOST.md](docs/PROVIDER_HOST.md) Studio's side of a provider package.
- [docs/TOOLCHAIN.md](docs/TOOLCHAIN.md) explains the formatter, linters, type checks, packaging and coverage; read it before changing any of their config.
- [docs/STORAGE.md](docs/STORAGE.md), [docs/OIDC.md](docs/OIDC.md), [docs/OPENSHIFT.md](docs/OPENSHIFT.md), [docs/HELM_CHART.md](docs/HELM_CHART.md), [docs/MEMORY.md](docs/MEMORY.md) and [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) own their topics.
- The provider contract and author's guide are the SDK's: [CONTRACT.md](https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/CONTRACT.md) and [README.md](https://github.com/libredb/libredb-studio-plugins/blob/main/sdk/README.md).

## Pull requests and releases

- Branch from `main` and open with `gh pr create --base main`; there is no `dev` or `release/*` branch.
- Required checks: `Lint, Typecheck and Build`, `Unit & Integration Tests`, `Secret Scan`, `Engine Smoke - Build Payload` and `Out-of-tree Provider Acceptance`.
- On a pull request `ci.yml` runs only the jobs behind four of those checks plus Helm Chart Lint (`Secret Scan` is `security-scan.yml`); the other jobs run on push to `main`, or on a branch with `gh workflow run ci.yml --ref <branch>`.
- A `package.json` version bump also commits `bun run chart:bump` and `make -C operator bundle`; tag only once both are on `main`.
- A change to a packaged file under `charts/libredb-studio/` raises `Chart.yaml` `version` by hand when the current one is released ([CONTRIBUTING.md](CONTRIBUTING.md#helm-chart-changes)).
  `bun run chart:bump` then regenerates the operator's copy under `operator/helm-charts/libredb-studio/` (never edit that copy), `bun run chart:check` holds it, and `helm dependency build charts/libredb-studio && helm lint charts/libredb-studio --strict` must pass.
- Product tags are bare semver on `main` with no `v` prefix; the chart uses `libredb-studio-<chart version>` and the extension `vscode-extension-<version>`, so `git tag | tail` is not the latest release ([docs/DISTRIBUTION.md](docs/DISTRIBUTION.md)); the `v`-prefixed tags below 0.9.28 are frozen history.
- A release follows [.claude/skills/cut-release/SKILL.md](.claude/skills/cut-release/SKILL.md), started by the maintainer and never improvised.
- Examples use the canonical image `ghcr.io/libredb/libredb-studio`; Docker Hub is a mirror only.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
