# Toolchain

Why each tool in this repository is configured the way it is.
The configuration files are the authority; this page says what they hold and why, so a change to one starts from the reason.
The required CI checks are in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

## Formatting (Biome)

`bun run format` checks and `bun run format:fix` writes, with Biome ([`biome.json`](../biome.json)).
Biome is the formatter only: its linter and its assist are off, so it never disagrees with oxlint or ESLint about a rule.
It formats JavaScript and TypeScript with two-space indentation, double quotes, semicolons and a line width of 120.
CSS, JSON, Markdown and YAML are not formatted by it.
It reads `.gitignore`, and its `files.includes` names the directories it formats, the workspace packages and the VS Code extension among them, and leaves out generated and built files.

## Linting (oxlint, then ESLint)

`bun run lint` runs three steps in order: oxlint, ESLint, then the focused-test guard (`scripts/only-check.mjs`).
oxlint ([`.oxlintrc.json`](../.oxlintrc.json)) runs first because it is fast and syntactic: its correctness and suspicious categories are errors, and so are the accessibility rules it names.
ESLint ([`eslint.config.mjs`](../eslint.config.mjs)) keeps what oxlint cannot do: `eslint-config-next` owns the React, hooks and Next.js rules, and a rule oxlint also implements is turned off on one side so nothing is reported twice.
A narrow type-aware layer runs `no-floating-promises` and `no-misused-promises` with the TypeScript type checker over the API routes, the database layer, the statement languages, the storage layer and every workspace package's source.
It is narrow because the type checker is slow, and those are the asynchronous paths where an unhandled promise does harm.
`bun run lint:oxc` runs oxlint alone.

The focused-test guard refuses a committed `.only(` in any tracked test file.
Bun honours `.only` and then reports the file as passing with only the focused test counted, so the run's own report cannot show the tests it skipped.
The guard reads the source before the run instead, and reports a file and a line rather than a rule id.

### Provider source coupling lint

ESLint refuses, in `packages/provider-*/src/` (the provider kit excepted), a read of `process.env`, a call of `process.cwd()`, any value reference to `globalThis` or `global`, any use of `console`, the global `fetch`, and an HTTP module's global agent.
A provider takes every value from the connection and the context the host passes, keeps its state in its own instance, and reports through its result, its errors or that context.
It dials HTTP through the SDK's request (`@libredb/provider-sdk/net`), whose lookup is the host's egress service and whose agent belongs to the session.
There is no exception list, and `noInlineConfig` makes an `eslint-disable` comment inert in that block, since a per-line exception is an exception list too.
It is a coupling check, not a security control: an alias of `process`, a computed `require` and a driver under `node_modules` pass it.
[`tests/unit/provider-source-coupling-lint.test.ts`](../tests/unit/provider-source-coupling-lint.test.ts) plants each violation and asserts the rule reports it.

## Type checking

`bun run typecheck` runs `tsc --noEmit` in strict mode over the whole tree, the workspace packages included.
The type check, ESLint and `next build` run with `--max-old-space-size=8192`: the program the type check reads outgrew Node.js's default heap, and then 6 GB, on GitHub's runners.
[`tests/unit/ci-node-heap.test.ts`](../tests/unit/ci-node-heap.test.ts) holds every workflow step that type-checks the whole tree to that heap.

## Unused code (knip)

`bun run knip` ([`knip.json`](../knip.json)) fails on an unused file, an unused export and an unused or unlisted dependency.
Each workspace package is its own knip workspace, and `knip.json` lists the entry files that only a package's own tests or build reach.
A root file that imports a workspace package by name needs that package in the root `devDependencies` as `"workspace:*"`.

## Tests

`bun run test` runs [`tests/run-tests.ts`](../tests/run-tests.ts), and every other `test:*` script is that runner with a narrower selection.
It runs every `*.test.ts` and `*.test.tsx` file under `tests/` and under each workspace package's `tests/`, except a `live/` directory directly under either, whose files drive real engines and are run by hand.
Each file runs in its own Bun process, several at a time (`--jobs=N`).
A process per file is the isolation the suite needs: Bun's `mock.module()` is process-wide with no undo, so a file that mocks a module would change it for every file in the same process.
So one file is run by naming it, `bun tests/run-tests.ts tests/unit/x.test.ts`, never with bare `bun test` over a directory.
The runner is TypeScript rather than shell so that the one command behaves the same on Linux, macOS and Windows.
`--list` prints what would run.

### What a file's verdict is read from, and how a run ends

A file's verdict is read from the JUnit report its process writes, not from its console output or its exit code alone.
A file fails when its process exits other than 0, when it writes no report or one the runner cannot read (a test that calls `process.exit(0)` leaves early without one), when its report counts no test at all, and when its report records a failure.
A file that runs past its budget is killed and reported as timed out: 300 seconds a file by default, changed with `--file-timeout=<seconds>`.
On Windows each test also gets a 60-second budget, since Bun's default of 5 seconds is not enough for the temporary files and processes some tests make there; `--test-timeout=<seconds>` sets one budget for every platform, and the main-only cross-platform CI legs pass it, while the Linux suite passes nothing, so a test that becomes slow still fails there.
The runner exits 0 when every file passed, 1 when a file failed, and 2 when it could not do its job (a usage error, a selector that names nothing, a scratch directory it could not remove).
Stopped by a signal, it kills the files still running, removes its scratch directory and exits 128 plus the signal's number.

### Golden files

A golden test compares the current tree with files checked into the repository.
`UPDATE_GOLDEN=1` makes such a test write its files from the current tree and then throw, so a rewrite is never a silent pass, and a CI run with the variable set fails.
[`tests/unit/golden-update-guard.test.ts`](../tests/unit/golden-update-guard.test.ts) holds both halves: every read of the variable is the condition of an `if` that always ends in a throw, and no workflow and no root `package.json` script names it.
The plan view's goldens are rewritten with `PLAN_GOLDENS=write` ([`tests/helpers/plan-goldens.ts`](../tests/helpers/plan-goldens.ts)).

## Coverage measurement

`bun run test:coverage` is the runner with `--coverage --merge-into=coverage/lcov.info`: each test file writes its own lcov report, and [`scripts/merge-lcov.mjs`](../scripts/merge-lcov.mjs) merges them, keeping only records under `src/` and `packages/<name>/src/`.
Bun's lcov is per function: a process that only loads a module reports the functions it never ran as whole-span blocks, type annotations and other lines that are not executable included.
So the merge takes the record with the most executed lines as the authority for which lines are coverable, and takes each line's hit count as the highest across all records.
Two files run without coverage, `COVERAGE_EXEMPT_FILES` in [`tests/runner/discover.ts`](../tests/runner/discover.ts): each imports a whole module chain without exercising it, and could otherwise become that authority for a file no other process loads.

`bun run coverage:check` ([`scripts/check-coverage.mjs`](../scripts/check-coverage.mjs)) holds two floors on the merged report: 99% of the lines of the whole report, and 90% of the lines of each area, an area being `src/` as a whole or one workspace package's `src/`.
Under either floor it fails and prints the uncovered file and line ranges of what failed.
A workspace package with a `src/` directory and no record at all fails it by name, since a package no test loads could never show a gap.
The VS Code extension runs the same script on its own report, where everything is one area and the whole-report floor binds.

In CI the suite runs as four shards, each `bun run test --coverage --shard=I/4`, and one job merges them with `--merge-shards=4`.
The split is round-robin over the sorted file list: deterministic, balanced by count, and needing no weights file; a split weighted by duration was measured no faster at four shards, because the slowest file alone sets the floor.
Each shard ships its raw per-file reports and one merge reads all of them, because the merge is not associative: a merge of per-shard merges could elect a different authority than one merge of every report.
The merge refuses to start unless the shards' records account for every selected file exactly once.

## Patched dependencies

A dependency Studio needs fixed before its upstream release is patched in place.
`patchedDependencies` in `package.json` names one patch per exact `name@version`, the patch lives in `patches/`, and `bun install` applies it.

| Package | Patch | What it fixes |
|---|---|---|
| `cassandra-driver@4.10.0` | `patches/cassandra-driver@4.10.0.patch` | A frame the driver cannot read fails the connection instead of leaving the error unheard, and a reconnection closes the connections no pool owns. |
| `ioredis@5.11.1` | `patches/ioredis@5.11.1.patch` | A reply the parser cannot hold, and a socket error the socket survives, take the fatal-error path, so the commands in flight fail instead of never settling. |
| `oracledb@26.0.0` | `patches/oracledb@26.0.0.patch` | A refused proxy connection closes its socket, and data arriving after a graceful disconnect is read from the stream it came from. |

When the installed version stops matching a key, as after a version bump, Bun 1.4.4 only warns, installs the package unpatched, drops the entry from `bun.lock` and exits 0, `--frozen-lockfile` included.
So [`tests/unit/patched-dependencies.test.ts`](../tests/unit/patched-dependencies.test.ts) fails instead: each entry's package must be installed at the key's version with every hunk of its patch applied, every file in `patches/` must belong to an entry, `bun.lock` must record the entries, and this table must have a row for every entry and no other.
A provider package that ships a patched driver keeps a byte copy of the root's patch under its own `patches/`, and the same test refuses a copy that drifts.
To make a patch, run `bun patch <name>`, edit the package in `node_modules/<name>`, run the test that holds the fix, then run `bun patch --commit node_modules/<name>`, which writes the patch file, the `patchedDependencies` entry and the `bun.lock` record; then add the row to this table.
Never edit a file under `node_modules` any other way: Bun links installed files from its global cache, so an edit in place changes the cache entry every later install on the machine links.
Each Dockerfile copies `patches/` in before its dependency install, since Bun refuses an install whose patch file is missing.

## Workspace packages (`packages/`)

The root `package.json` declares `"workspaces": ["packages/*"]`, and [`packages/README.md`](../packages/README.md) holds the package rules: layout, imports, Docker, the library and the gates.
[`scripts/workspace-packages.mjs`](../scripts/workspace-packages.mjs) states the layout once, and the runner, the focused-test guard, the coverage merge and gate and the library build read it from there.
[`bunfig.toml`](../bunfig.toml) sets the hoisted linker: without it, Bun 1.4.4 switches a workspace root to its isolated linker as soon as one package exists, which moves every dependency under `node_modules/.bun`.
The linker is not recorded in `bun.lock`, so the file travels with every install, the images' included.
Without a package's `package.json`, a frozen install skips the package and still exits 0, so every Dockerfile takes every package's manifest before its install, and [`tests/unit/docker-workspace-install.test.ts`](../tests/unit/docker-workspace-install.test.ts) holds that.
[`tests/unit/package-gates.test.ts`](../tests/unit/package-gates.test.ts) plants a violation in a throwaway package for the install, Biome, ESLint and knip, and fails when one of them stops seeing it.

### The SDK tarball

`bun run sdk:pack -- --out <dir>` ([`scripts/sdk-pack.ts`](../scripts/sdk-pack.ts)) builds `@libredb/provider-sdk` into a tarball of ES modules with declarations, which a provider developer outside the repository installs with npm and builds against under Node.js or Bun.
In the repository, the SDK's `types` and every `exports` entry point at its TypeScript source, and every consumer in the repository (Next.js, the library build, the extension's bundles, the type check and Bun's tests) reads that source.
The packed `package.json` points at `dist/` instead, written at pack time by one rule, so the repository's manifest never changes.
Conditional exports or a custom condition would make some of those consumers read `dist/`: Studio would then build against a build output that fails when absent and passes silently when stale.
The build and the staged package live in a temporary directory outside the repository, so nothing is written under `packages/provider-sdk/`.
[`packages/provider-sdk/tests/pack.test.ts`](../packages/provider-sdk/tests/pack.test.ts) packs the tarball, installs it offline with npm, and imports every entry under Node.js and Bun, with types.

### The provider pack step (`providers:pack`)

`bun run providers:pack` ([`scripts/providers-pack.ts`](../scripts/providers-pack.ts)) packs provider packages of the repository into the artifacts a providers directory holds, each placed as `<out>/<name>/<version>/`.
For each package it runs the package's own `build` script with a minimal environment and an empty home directory, then judges what the build wrote with the lock command's own walk and admission's own checks: the import closure, no TypeScript file, a native addon only where the manifest declares it, and no runtime load the lock cannot record.
It writes no lock; the lock command locks what it placed.
Studio holds no bundler configuration of any package and names no engine here: what a build needs stays in that package's `build` script.
A build has no deadline, since ending a process tree differs on every platform; a CI job's timeout bounds a run.

## The library build (`build:lib`)

`bun run build:lib` builds the npm package `@libredb/studio` with tsup ([`tsup.config.ts`](../tsup.config.ts)) as both ES modules and CommonJS, with declarations.
Around tsup, [`scripts/library-providers.ts`](../scripts/library-providers.ts) stages the bundled provider packages, admits them through the server's own boot admission, and places them in `dist/providers/`; the library's providers entry imports each one by a literal path, so a host that bundles the library carries the packages with it.
The workspace packages are bundled, code and declarations, because a published package cannot depend on an unpublished one.
`bun run build` (Next.js) does not update the package's `dist`, so a change reachable from `src/exports/` is followed by `build:lib`.
`bun run attw` checks type resolution on the packed tarball, and `bun run lib:closure` checks what each entry's closure of chunks holds.

### The packed library loads (`lib:load`)

`attw` resolves types and `lib:closure` reads the built text, and both pass a `dist` that cannot load.
`bun run lib:load` ([`scripts/check-lib-load.mjs`](../scripts/check-lib-load.mjs)) packs the package as it is published, extracts it where a consumer's install puts it, and fails by name on each of these: a packed manifest naming a workspace package, a bare specifier in `dist` that is not a declared dependency, a Node.js builtin or a `bun:` module, a computed `import()` or `require()`, and a module of the entry closures that does not load under Node.js.
It also loads the providers entry, admits the packages the build composed, and opens each admitted engine against a closed local port, so a composed package that cannot reach its own open fails here.

### The lock command module (`lib:lock`)

The lock command ships to operators as one ES module, `dist/providers-lock.mjs`, built by [`scripts/build-lock-module.mjs`](../scripts/build-lock-module.mjs) after tsup and in each Dockerfile's builder stage.
It bundles everything the command reaches into one file for Node.js, with no minification, and carries acorn's licence notice, since acorn is the only third-party package it holds; the build fails on any other package input and on any import that is not a `node:` builtin.
`bun run lib:lock` ([`scripts/check-lib-lock.ts`](../scripts/check-lib-lock.ts)) runs it the way an operator does, `npx @libredb/studio providers lock --dir <directory>`, from the packed package with an empty home directory, and fails unless Studio's own lock reader admits the lock it writes and that lock is byte for byte the one `bun run providers:lock` writes.

## The provider loader

`@libredb/provider-loader` ([`src/lib/provider-loader/`](../src/lib/provider-loader/)) is the one place Studio brings a provider package's code into its process: it imports the package's entry by its file URL under a deadline, reads only the namespace's `default`, and keeps the process's registry of admitted records.
It is plain CommonJS with a hand-written declaration, because Next.js leaves it to Node.js's `require` (it is in `serverExternalPackages` in [`next.config.ts`](../next.config.ts)), so it runs as Node.js finds it, with no build step.
It is a `file:` dependency rather than a workspace package: Turbopack bundles a package Bun links from a workspace once per bundle and replaces its `import()` with a stub that throws, while a real directory under `node_modules` stays external, so a process holds one copy of the loader and one registry.
Bun copies the directory at install time, so an edit to the loader reaches the installed copy only through `bun install`, and [`tests/unit/lib/provider-loader/packaging.test.ts`](../tests/unit/lib/provider-loader/packaging.test.ts) fails until it does.
Each Dockerfile copies the loader's directory before its install, since without it the install still exits 0, with no loader.

## The host page benchmark

`bun run bench:host-page` ([`scripts/host-page-benchmark.ts`](../scripts/host-page-benchmark.ts)) answers generated pages of results through the provider host's in-process path and checks two owner-signed thresholds: T4, the longest event-loop slice while the host's execute runs, at most 50 ms in every case, and T5, the live heap the host adds beside the rows at the largest page, at most 160 MiB.
It runs one fresh Node.js child per case, one at a time, and exits 1 when a threshold or a case fails.
It is never part of `bun run test`, since its timings hold only on an idle reference machine.
A failed threshold is the owner's decision, never a silent change of the number.
[`tests/unit/host-page-benchmark.test.ts`](../tests/unit/host-page-benchmark.test.ts) holds that its cases run the production path and its thresholds are the signed ones.

## VS Code extension

`vscode-extension/` is its own npm package beside the Bun root, with its own `package-lock.json`, because `vsce` reads a package's dependencies only through npm or Yarn 1.
A dependency is added with `npm install --save-exact` inside the directory, and CI installs with `npm ci --ignore-scripts`.
Its bundles and tests resolve React, the drivers and the provider layer from the root's `node_modules`, so the root's `bun install` runs before `npm ci`.
`npm run build` ([`vscode-extension/esbuild.mjs`](../vscode-extension/esbuild.mjs)) writes the host bundle, the backend child bundle and the webview bundle, and the bundled providers directory `dist/providers/`, and then checks each bundle's metafile ([`vscode-extension/scripts/bundle-checks.mjs`](../vscode-extension/scripts/bundle-checks.mjs)): the host bundle carries no workspace package code, and the webview bundle carries only the SDK entries it needs.
The unit leg runs under Mocha with tsx and c8 (`npm run test:unit`), and `npm run coverage:check` holds its report to Studio's coverage script.
The other legs are the browser leg (the results webview in Chromium), the integration leg against real databases, once on the job's Node.js and once on the pinned VS Code binary's (`LIBREDB_BACKEND_RUNTIME=node` or `vscode`), the e2e leg in VS Code itself, and the packed VSIX's install check.
The upgrade leg (`npm run test:upgrade`, [`vscode-extension/scripts/upgrade-check.mjs`](../vscode-extension/scripts/upgrade-check.mjs)) installs a VSIX packed from the tree over the published version `vscode-extension/test/upgrade-from.json` names and reads every stored item back.
It downloads that version from the Marketplace, so it runs in [`.github/workflows/vscode-extension-insiders.yml`](../.github/workflows/vscode-extension-insiders.yml), daily and on a dispatch, and never in `ci.yml`.
[`.github/workflows/vscode-extension.yml`](../.github/workflows/vscode-extension.yml) runs them all; `ci.yml` calls it on every push to `main` and on a dispatch, and the release workflow calls the same file on a `vscode-extension-*` tag, so a release passes the gates `main` passes.
The macOS and Windows runners cannot start the Linux database containers, so they run the e2e leg's smoke subset only.
`ci.yml` runs that smoke on Windows only, since a hosted macOS runner can stay unacquired for over an hour; [`.github/workflows/macos-daily.yml`](../.github/workflows/macos-daily.yml) runs it on macOS daily and on a dispatch, beside the test suite on macOS, and the release runs it on both.
The cache holds only the pinned VS Code builds, never the e2e leg's profile, since a cached profile would reach every later run; [`tests/unit/vscode-extension-workflow.test.ts`](../tests/unit/vscode-extension-workflow.test.ts) holds that and the workflow's other silent failures.
The VS Code builds the tests run on, in `vscode-extension/test/vscode-versions.json`, are bumped by hand, and Dependabot opens one pull request per dependency of the extension, since each is a build or test tool reviewed on its own.
