# Toolchain

Why each tool in this repository is configured the way it is.
The configuration files are the authority; this page says what they hold and why, so a change to one starts from the reason.
The required CI checks are in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

## Formatting (bun fmt)

`bun run format` checks and `bun run format:fix` writes, with Bun's built-in formatter, `bun fmt`, configured in the `[fmt]` section of [`bunfig.toml`](../bunfig.toml).
Both run the Bun version check of [Linting (bun lint)](#linting-bun-lint) first, since a Bun before 1.5 has a formatter of its own under the same name.
Its output is Prettier-compatible.
It formats JavaScript and TypeScript with two-space indentation, double quotes, semicolons and a print width of 120; the width and `embeddedLanguageFormatting` are the only options set, the rest are bun fmt's defaults.
`embeddedLanguageFormatting = "off"` keeps the contents of a template of an embedded language as written, since bun fmt would otherwise format one tagged `css`, `gql`, `html` or `md`, among others, as that language and change its runtime value.
A `test.each` or `describe.each` table template is still realigned into columns.
Both scripts pass `--no-config`, so no Prettier or oxfmt configuration in the repository or in a directory above it, such as a `.prettierrc` in any of its forms, a `prettier.config.*`, a `prettier` key of `package.json` or an `.oxfmtrc.json`, decides the verdict, and `[fmt]` is the whole configuration.
Under `--no-config` bun fmt still reads every `.gitignore` of the repository, its `.git/info/exclude` and a `.prettierignore` at its root, each of which narrows the scope; a `.prettierignore` anywhere else, a `.gitignore` above the repository, `core.excludesFile` and `~/.config/git/ignore` are not read.
`--no-config` also skips [`.editorconfig`](../.editorconfig), whose indentation and line ending equal bun fmt's defaults, so an edit there changes what an editor writes and not what `bun run format` accepts.
CSS, JSON, Markdown and YAML are not formatted.
bun fmt formats every language it knows and has no switch per language, so the scope is an allowlist written as `.gitignore` lines in `ignorePatterns`: ignore everything, then un-ignore one root and one extension per line.
The roots are `src`, `tests`, `e2e`, `scripts`, `bin` and the VS Code extension, plus the TypeScript and ESM files at the repository root; the generated YAML parser entry is left out.
A line takes no brace group, so `*.{ts,tsx}` matches nothing and each extension has a line of its own.
Built files and the extension's `dist/` stay out through the `.gitignore` files, and `node_modules/` by a built-in rule.
bun fmt also skips every `*.min.js`, `*.min.mjs` and `*.min.cjs` file by a built-in rule, so the test below leaves them out of the files it expects listed.
[`tests/unit/format-scope.test.ts`](../tests/unit/format-scope.test.ts) holds the list to a table of roots and extensions and shows that a CSS, JSON, Markdown or YAML file never fails the check, so a new root is one row in the test and one block of lines in `bunfig.toml`.
It also fails on a caller of `bun fmt` without `--no-config` in the package scripts, the workflows and composite actions, `scripts/` and `tests/`, except that file's own `runFmt`.
It reads command lines and argument lists; the header of [`tests/helpers/bun-fmt-callers.ts`](../tests/helpers/bun-fmt-callers.ts) names the forms, and the two it does not read.
`--no-script` runs the formatter itself even if a `fmt` script is ever added to `package.json`.

## Linting (bun lint)

`bun run lint` runs four steps in order: a check that the running Bun is the one `packageManager` pins (`scripts/check-bun-version.ts`), Bun's built-in linter, its type-aware run, then the focused-test guard (`scripts/only-check.mjs`).
Each linter step is written `bun lint --no-script`, because a bare `bun lint` in a project with a `lint` script runs that script instead.
The version check runs first because on a Bun before 1.5 `bun lint` is not a built-in, so `bun lint --no-script` runs the `lint` script again without end, and the check stops it at the first level with a sentence naming both versions.
`bun lint` is the only linter: ESLint, typescript-eslint, eslint-config-next, oxlint and `oxlint-tsgolint` are not installed.
It reads oxlint's configuration files and carries its own copy of oxlint's rules, so a rule changes when a Bun release changes it and not with a package bump.
Measured against oxlint 1.97 on this tree when oxlint was removed, Bun 1.5.0 reported the same findings except in the React Compiler rules, which behave as oxlint 1.87's.
It is not the same rule for rule: Bun's `react-hooks/rules-of-hooks` misses a hook called under a condition when the function later has a `try` block that calls a function and returns, with a `finally`; both oxlint versions report it.
Three rules that oxlint 1.97 turns on under the categories below are not on in Bun's copy.
`typescript/no-non-null-asserted-nullish-coalescing` is in it but off by default, so `.oxlintrc.json` names it at error, as oxlint held it.
`typescript/no-unsafe-enum-assignment` is in it but off by default and needs types, and `typescript/no-unsafe-class-instance-assignment` is not in it; both are type-aware rules, which neither oxlint nor Bun runs over `.oxlintrc.json`, so neither was ever held.
`bun lint` also reads a `[lint]` table of `bunfig.toml` over the configuration file it is given, so `bunfig.toml` holds none and [`tests/unit/package-gates.test.ts`](../tests/unit/package-gates.test.ts) refuses one.
It also honours a root `oxlint-suppressions.json`, an `.eslintignore` in any directory and a configuration file in a directory below the root, so the tree tracks none and the same test refuses them.
In a run over the tree it skips every file a `.gitignore` names, even a tracked one, so the same test compares the linter's own list of files with the tracked source files and fails, naming the file, on one that is missing and that `ignorePatterns` in `.oxlintrc.json` does not leave out.
[`.oxlintrc.json`](../.oxlintrc.json) holds its correctness and suspicious categories at error and its perf category at warning, over the typescript, oxc, react, react-hooks, jsx-a11y, nextjs and import plugins.
It also names each rule eslint-config-next held under ESLint that those categories leave off, at the severity it had there, and the accessibility rules the project holds at error.
The React Compiler rules are oxlint's own ports of eslint-plugin-react-hooks' rules.
As the React Compiler does, they skip a whole function that holds a `react-hooks/exhaustive-deps` or `rules-of-hooks` disable comment, so none of them reports inside it.
`react/rule-suppression` is held at warning so that each such comment is listed on every run.
`react/no-danger` is named because `dangerouslySetInnerHTML` is an XSS sink, and [`tests/unit/package-gates.test.ts`](../tests/unit/package-gates.test.ts) fails when `bun lint` stops refusing it.
A disable comment is written `oxlint-disable`, with its reason, and one that suppresses nothing is reported.

Two rules of Bun's test runner are named at error, and they read only a file that imports `bun:test`.
`bun:test/valid-expect` refuses an `expect(...).resolves` or `.rejects` chain that is neither awaited nor returned, and an `expect` with no matcher, with no argument, or with a matcher that is not called.
`bun:test/no-focused-tests` refuses a focused test.

The type-aware run ([`.oxlintrc.type-aware.json`](../.oxlintrc.type-aware.json)) holds `no-floating-promises`, `no-misused-promises` and `await-thenable` with Bun's own type checker over the API routes, the database layer, the storage layer and the grant register.
It is narrow because those are the asynchronous paths where an unhandled promise does harm.
It is a configuration of its own because type-aware linting in `.oxlintrc.json` would also turn on every other type-aware rule of the categories that file enables, over the whole tree.

Two rules ESLint held have no oxlint rule and are not held any more; neither reported anything when ESLint was removed.
`react/no-deprecated` refused the React APIs an earlier React deprecated, such as the `componentWillMount` class lifecycle method.
`@next/next/no-location-assign-relative-destination` warned on a relative path given to `location.assign`.
One rule both tools hold reads differently: eslint-plugin-jsx-a11y's `role-has-required-aria-props` asked a `treeitem` for `aria-selected`, and oxlint's does not, so the key browser's rows, a tree with no selection, are no longer warned about.

The focused-test guard refuses a committed `.only(` in any tracked test file.
Bun honours `.only` and then reports the file as passing with only the focused test counted, so the run's own report cannot show the tests it skipped.
The guard reads the source before the run instead, and reports a file and a line rather than a rule id.
It and `bun:test/no-focused-tests` each see a form the other does not.
The guard reads the tests of every runner, Playwright's under `e2e/` and Mocha's under `vscode-extension/test/` included, and a focus on a renamed test function, `const t = test; t.only(`.
The rule reads a focus written as a bracket lookup, `test["only"](`, or with a comment before its parenthesis, which no text pattern reaches.

## Type checking

`bun run typecheck` runs the Bun version check of [Linting (bun lint)](#linting-bun-lint), then `bun check`, Bun's built-in port of TypeScript 7.1, in strict mode over the whole tree that `tsconfig.json` names.
The version check comes first because a Bun before 1.5 has a `bun check` of its own, which must not decide the verdict, and `--no-script` keeps a `check` script, should one be added, from running in the checker's place.
`bun check` reads the TypeScript library files from inside Bun rather than from the `typescript` package, and with `--incremental false` it writes no build-info file, since the whole check takes about 0.3 s on 12 CPUs and 0.85 s on 4.
`next build` runs the `tsc` of the `typescript` package (7.1.2 in `bun.lock`), a native program, for its own type check (Next.js's `experimental.useTypeScriptCli`, on by default).
So two checkers read the tree, and they can disagree after a Bun or a TypeScript upgrade; both run in the same required CI job, so a disagreement fails a pull request rather than a release.
TypeScript 7.1 ships an API of its own under `typescript/sync`, `typescript/async` and other subpaths, not the compiler API of TypeScript 6, and its synchronous client does not start under Bun (measured on Bun 1.5.0).
So the scripts and tests that read source as a syntax tree parse it through the asynchronous client, which runs `tsc --api` as a child process, with [`scripts/typescript-syntax.mts`](../scripts/typescript-syntax.mts), whose doc comment names the shapes of TypeScript 7's trees that catch a walker out.
The tests that resolve module names or ask the type checker read their project through [`tests/helpers/typescript-project.ts`](../tests/helpers/typescript-project.ts).
A Node.js heap option bounds neither Bun nor a native program, so the type check runs without one.
`next build` runs on Node.js's default heap too: its own processes completed from a cold `.next` under a 768 MiB heap, and the 8 GB raise it carried was needed only while TypeScript 6 checked the tree inside Node.js.
[`tests/unit/ci-node-heap.test.ts`](../tests/unit/ci-node-heap.test.ts) holds every workflow step that builds the app or runs the type check, and both scripts, to no heap.

## Unused code (knip)

`bun run knip` ([`knip.json`](../knip.json)) fails on an unused file, an unused export and an unused or unlisted dependency.
Under `tests/` its entries are the test files and the files nothing imports that a test, a workflow or a person runs by path, so a helper nothing imports or runs fails it.
knip does not report an unused export, value or type, in an entry file, so not in a test file or a file run by path.
In any other file it reports an unused value even when its own file uses it, but not such a type, because of `ignoreExportsUsedInFile`.
An unused helper fails knip only as a `.ts` or `.tsx` file, since `project` under `tests/` is `tests/**/*.{ts,tsx}`.

## Dependencies

A dependency pinned to an exact version moves only in a change of its own, checked again against the code that uses it.
These need a check by hand before a bump:

- `cytoscape` and `cytoscape-fcose` draw the Graph tab, and `src/components/results-graph/cytoscape-host.ts` is the only module that loads them.
  A bump is checked in a browser on a live graph result: drawing, selection, wheel zoom and PNG export, with no console error.
  fcose takes `cytoscape` as a peer and has had no release since 2023, so a Cytoscape bump is checked against it too.
- `@zumer/snapdom` captures the schema diagram and chart image exports (`src/components/schema-diagram/export.ts` and `src/components/DataCharts.tsx`).
  A bump is checked by exporting twice in a row, after the content changes and after a theme switch.
- `comrak-wasm` and `htmlparser2` render a Markdown document and read its anchors as GitHub does, for the link and citation tests (`tests/helpers/markdown-anchors.ts`).
  A bump can change the anchors, so it is checked against `tests/unit/markdown-anchors.test.ts`, whose cases hold GitHub's rendering, and against the anchors of every tracked Markdown file.
  For those, print `markdownAnchors` of each file `git ls-files '*.md'` lists before and after the bump, and diff the two: they stay the same.

The agent's `ai`, `@ai-sdk/*` and `workflow` pins are held by `tests/unit/agent-dependency-boundary.test.ts`.

The `patches/next@16.5.3.patch` patch is temporary. Next 16.5.3 replaces a proxy request's buffered body by copying a `Readable` over the `IncomingMessage`, including its event table and `_destroy`; the patch preserves the request's error listeners and Node's own destroy method so a client reset cannot become an uncaught exception. The `tests/integration/next-dev-client-reset.test.ts` regression checks both that reset behavior and the intentional exit 70 for a genuine uncaught exception. When Next moves, compare its `body-streams.ts` and drop the patch once the upstream replacement preserves those parts.

`trustedDependencies` lists the only packages allowed to run install scripts: `esbuild` alone.
Without it, bun applies a default list that rebuilds any package shipping a `binding.gyp`, `better-sqlite3` included, although `better-sqlite3` ships prebuilt binaries and its `gypfile: false` asks for no build.
`ssh2` is left out on purpose (`tests/unit/trusted-dependencies.test.ts`): its install script builds an optional native binding for the OpenSSL of the `node` that runs it, which under bun is bun, reporting OpenSSL 1.1.0, and that binding fails chacha20-poly1305 under Node's OpenSSL 3.
Without the binding ssh2 uses Node's own crypto.

`overrides` raises two transitive packages above what their parents allow, each for a published advisory:

- `source-map-js` (GHSA-68fv-2mgg-jv7q), which `@tailwindcss/node` and Next.js's own `postcss` copy still allow below 1.2.2, both in the CSS build only: drop it once both require 1.2.2 or later.
- `dompurify` (CVE-2026-140391 and CVE-2026-144292), which `monaco-editor` pins to 3.4.17: drop it once a `monaco-editor` release pins 3.5.0 or later.
  Monaco's served bundle inlines its own copy, so the entry fixes the lock and any other consumer of the npm package, not that copy.

## Tests

`bun run test` runs [`tests/run-tests.ts`](../tests/run-tests.ts), and every other `test:*` script is that runner with a narrower selection.
It runs every `*.test.ts` and `*.test.tsx` file under `tests/`, except a `live/` directory directly under it, whose files drive real engines and are run by hand.
Each file runs in its own Bun process, several at a time (`--jobs=N`).
The default of one job per available CPU follows CPU affinity and a cgroup CPU limit but not a memory limit; in a memory-limited container, or when a file is killed by SIGKILL from outside the runner, lower it with `--jobs=N`.
Since Bun 1.5 a module mock, a spy and fake timers no longer reach the next file in one `bun test` process, but module state, globals, `process.env` and prototype members still do, and 9 of 150 sample files (76 tests) failed when they shared a process.
So a process per file is still the isolation the suite needs, and it also gives each file its own verdict, its own time budget and its own coverage report.
One file is run by naming it, `bun tests/run-tests.ts tests/unit/x.test.ts`, never with bare `bun test` over a directory.
The runner is TypeScript rather than shell so that the one command behaves the same on Linux, macOS and Windows.
A pull request runs the suite on Linux; CI also runs it on Windows on each push to `main`, and on macOS once a day ([`macos-daily.yml`](../.github/workflows/macos-daily.yml)), since a hosted macOS runner can wait for over an hour before it starts.
`--list` prints what would run.

### Tools a test needs

A test file that runs `helm` opens with `// @requires helm`, and [`tests/unit/test-runner-requirements.test.ts`](../tests/unit/test-runner-requirements.test.ts) fails a file that runs it without the marker.
Where `helm` is not on `PATH` or the chart's PostgreSQL dependency is not built, the runner does not start those files and lists them under "Files not run on this machine" with the command that fixes it; selecting only such files is an error.
CI sets `LIBREDB_REQUIRE_HELM=1`, which stops the run instead, so the chart tests are never left out of a gate.
The dependency tarball is gitignored, so a fresh clone builds it with `helm repo add bitnami https://charts.bitnami.com/bitnami` and `helm dependency build charts/libredb-studio --skip-refresh`.

The packaging tests run the `packaging/` shell scripts and unpack what they produce, with a POSIX shell, `tar`, `zip`, `unzip` and `7z`.
A missing tool turns the tests that need it into skips whose titles give the reason, the summary lists them, and the run still ends green.
On Windows [`tests/helpers/posix-tools.ts`](../tests/helpers/posix-tools.ts) takes a tool from `PATH`, except WSL's `bash` and `sh` in System32, and otherwise from the Git for Windows installation it finds through `git --exec-path`, and spawns each by absolute path, since PowerShell's `PATH` lacks them.
Git for Windows has no `zip`, so the Azure package tests skip there, and no `7z`, which the standalone zip tests look for at `C:\Program Files\7-Zip\7z.exe` and then on `PATH`.
Assertions about file modes skip on Windows.
On macOS the tests look for `7z` by that name, so an installation that provides only `7zz` skips the standalone zip tests.

No `.env` file or `data/` directory is needed: `tests/setup.ts`, which `bunfig.toml` preloads into every test process, pins the credentials the suite runs under.
Bun still loads the dotenv files at the repository root into the test processes, so a variable `tests/setup.ts` does not pin can fail a file.
`bun tests/run-tests.ts` loads `.env`, `.env.local`, `.env.development` and `.env.development.local` and hands them to every file it runs, and each file's own `bun test` process, like a direct `bun test` of one file, also loads `.env`, `.env.test` and `.env.test.local`.
Move those files aside when a local run fails and CI passes.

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

### End-to-end tests

`bun run test:e2e` runs the Playwright suite under [`e2e/`](../e2e/) against a production build: [`playwright.config.ts`](../playwright.config.ts) builds the app and starts its servers itself, so there is no separate build step.
It needs the browsers once: `bunx playwright install chromium webkit`.
The suite runs in desktop Chromium; several specs run under projects of their own, some against further server processes on other ports, and the config says why for each.
The `security-headers` spec also runs in WebKit (`webkit-security`).
In CI the suite runs on push to `main`, not on a pull request, inside Playwright's container image; the functional smoke spec needs a Docker daemon, so it runs in a job of its own.
Subpath deployment has its own run, `bun run test:e2e:base-path` ([REVERSE_PROXY.md](REVERSE_PROXY.md#serving-under-a-path)).

The product is a browser application, so a browser bug is a product bug.
Beyond the one WebKit spec, Safari and older WebKit regressions, mobile layout, and the WebKitGTK engine behind the Linux desktop build need real devices; the project is tested with BrowserStack.

## Coverage measurement

`bun run test:coverage` is the runner with `--coverage --merge-into=coverage/lcov.info`: each test file writes its own lcov report, and [`scripts/merge-lcov.mjs`](../scripts/merge-lcov.mjs) merges them, keeping only records under `src/`.
Bun's lcov is per function: a process that only loads a module reports the functions it never ran as whole-span blocks, type annotations and other lines that are not executable included.
So the merge takes the record with the most executed lines as the authority for which lines are coverable, and takes each line's hit count as the highest across all records.
Two files run without coverage, `COVERAGE_EXEMPT_FILES` in [`tests/runner/discover.ts`](../tests/runner/discover.ts): each imports a whole module chain without exercising it, and could otherwise become that authority for a file no other process loads.

`bun run coverage:check` ([`scripts/check-coverage.mjs`](../scripts/check-coverage.mjs)) requires every line of `src/` in the merged report to run, except the blocks [`scripts/coverage-accepted-lines.json`](../scripts/coverage-accepted-lines.json) names.
Each entry there is a block of source no test can run, a raise for a state an earlier check already refuses, named by its file and its lines' text, with its reason and the issue that removes it.
The list only shrinks: an entry whose block runs, is gone or is found more than once fails the check, as does any other line that does not run, and the check prints each.
The VS Code extension runs the same script on its own report without `--every-line`, under a floor of 99% of its lines.

In CI the suite runs as four shards, each `bun run test --coverage --shard=I/4`, and one job merges them with `--merge-shards=4`.
The split is round-robin over the sorted file list: deterministic, balanced by count, and needing no weights file; a split weighted by duration was measured no faster at four shards, because the slowest file alone sets the floor.
Each shard ships its raw per-file reports and one merge reads all of them, because the merge is not associative: a merge of per-shard merges could elect a different authority than one merge of every report.
The merge refuses to start unless the shards' records account for every selected file exactly once.

## Provider packages

Studio holds no provider package and no workspace package: the grant register is a module of its source, [`src/lib/grant-register/`](../src/lib/grant-register/).

### The provider SDK and the bundled set

The SDK and every provider package are built, tested and published from [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), and Studio installs them from npm.
Studio installs `@libredb/provider-sdk` at an exact version in the root `package.json`, locked by the root `bun.lock`; the library imports it at run time and declares it as a dependency.
The bundled set is [`distribution/bundled/package.json`](../distribution/bundled/package.json), each package at an exact version, locked by `distribution/bundled/bun.lock`.
`bun run bundled:install` installs that set into `distribution/bundled/node_modules/` with a frozen lockfile, and Studio's tests and guards read the bundled packages from there ([`scripts/bundled-set.mjs`](../scripts/bundled-set.mjs)), so it runs after `bun install` in a fresh checkout, as [`scripts/ci-install.sh`](../scripts/ci-install.sh) does in CI.
The payload, image and library builds and `bun dev` install the same lockfile afresh in a directory of their own ([`scripts/bundled-providers.ts`](../scripts/bundled-providers.ts)).

A change to the SDK or to a provider reaches Studio as a release there and then a bump here:

1. Set the new exact version in `package.json` for the SDK, or in `distribution/bundled/package.json` for a provider package; a package that needs a newer SDK moves with it, since admission validates each manifest with Studio's SDK.
2. Rewrite the lockfile of what moved: `bun install` at the root for the SDK, and `bun install --ignore-scripts --linker=hoisted` inside `distribution/bundled/` for the set, since `bundled:install` refuses a list its lockfile does not match.
3. Run `bun run bundled:install`, then `bun run bundled:review`, `bun run providers:docs` and `bun scripts/generate-governance-manifest.ts --write`, and commit what they rewrite: `distribution/bundled-review.json`, the generated provider list and the governance contract manifest, whose engine catalog is read from the bundled packages ([GOVERNANCE.md](GOVERNANCE.md#engine-catalog)).
   A new package or a new engine id also needs the catalog that lists it: set the new exact version of `@libredb/provider-catalog` in the root `package.json`, run `bun install` and `bun run engines:reserved`, and commit `distribution/reserved-engines.json`.

[`tests/unit/write-confirmation-set.test.ts`](../tests/unit/write-confirmation-set.test.ts) fails until the review matches the installed set, so a bump that changes a grant or a confirmation record shows it as a diff of the review.
[`tests/unit/reserved-engines.test.ts`](../tests/unit/reserved-engines.test.ts) holds the reserved engine ids to the installed catalog and to the bundled set.
[`tests/unit/shipped-engines.test.ts`](../tests/unit/shipped-engines.test.ts) holds the shipped engine ids to the installed manifests, `bun run providers:docs:check` holds the provider list, [`tests/unit/governance-contract-manifest.test.ts`](../tests/unit/governance-contract-manifest.test.ts) holds the governance manifest, and CI's `Engine Smoke - Build Payload` job checks each package's registry signature and provenance ([DISTRIBUTION.md](DISTRIBUTION.md#bundled-providers-directory)).

### The provider pack step (`providers:pack`)

`bun run providers:pack` ([`scripts/providers-pack.ts`](../scripts/providers-pack.ts)) packs the provider package directories it is given into the artifacts a providers directory holds, each placed as `<out>/<name>/<version>/`.
For each package it runs the package's own `build` script with a minimal environment and an empty home directory, then judges what the build wrote with the lock command's own walk and admission's own checks: the import closure, no TypeScript file, a native addon only where the manifest declares it, and no runtime load the lock cannot record.
It writes no lock; the lock command locks what it placed.
Studio holds no bundler configuration of any package and names no engine here: what a build needs stays in that package's `build` script.
A build has no deadline, since ending a process tree differs on every platform; a CI job's timeout bounds a run.

## The library build (`build:lib`)

`bun run build:lib` builds the npm package `@libredb/studio` with tsup ([`tsup.config.ts`](../tsup.config.ts)) as both ES modules and CommonJS.
tsup's own declaration step is off, since it calls TypeScript 6's compiler API from the `typescript` package, which is TypeScript 7 here.
[`scripts/build-lib-declarations.ts`](../scripts/build-lib-declarations.ts) then bundles the declarations with rolldown and rolldown-plugin-dts, with tsup's entries and externals.
The plugin's `tsgo` generator emits each module's declaration through TypeScript 7's asynchronous API over `tsconfig.lib.json`, and the step writes the `.d.mts` and `.d.ts` files the `package.json` exports map names.
Around tsup, [`scripts/library-providers.ts`](../scripts/library-providers.ts) stages the bundled provider packages, admits them through the server's own boot admission, and places them in `dist/providers/`; the library's providers entry imports each one by a literal path, so a host that bundles the library carries the packages with it.
`bun run build` (Next.js) does not update the package's `dist`, so a change reachable from `src/exports/` is followed by `build:lib`.
`bun run attw` checks type resolution on the packed tarball, and `bun run lib:closure` checks what each entry's closure of chunks holds.

Bun 1.5's bundler was measured in place of tsup and the declaration step and left out.
It cannot split CommonJS output, so each CommonJS entry would carry its own copy of module state such as the provider cache, and in CommonJS output it replaces `import.meta.url` with the build machine's path.
The whole `build:lib` chain takes 7.6 s, so there is no time to win either.

### The packed library loads (`lib:load`)

`attw` resolves types and `lib:closure` reads the built text, and both pass a `dist` that cannot load.
`bun run lib:load` ([`scripts/check-lib-load.mjs`](../scripts/check-lib-load.mjs)) packs the package as it is published, extracts it where a consumer's install puts it, and fails by name on each of these: a bare specifier in `dist` that is not a declared dependency, a Node.js builtin or a `bun:` module, a computed `import()` or `require()`, and a module of the entry closures that does not load under Node.js, each entry loaded first, in a child of its own, as a host does.
It also loads the providers entry, admits the packages the build composed, and opens each admitted engine against a closed local port, so a composed package that cannot reach its own open fails here.
One program is named as the exception to the computed-import rule: `dist/providers-admit.mjs`, the file [`scripts/build-admit-module.mjs`](../scripts/build-admit-module.mjs) writes, which `npx @libredb/studio providers install` runs as a throwaway child to import each staged provider package's entry by its path.
That import is the provider loader's `import(pathToFileURL(entry).href)`, which cannot be a literal, since the entry is a package the operator installs; the installer has verified those bytes before the child runs and checks the tree again after it.
The file must hold exactly one computed import with that argument, so any other count or argument fails by name, and the same import in any other file fails as every computed import does.
Neither the admission program nor the installer is reached from the library's entries, so the closure load never loads them.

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

`bun run bench:host-page` ([`scripts/host-page-benchmark.ts`](../scripts/host-page-benchmark.ts)) answers generated pages of results through the provider host's in-process path and checks two owner-signed thresholds: T4, the longest event-loop slice while the host's execute runs, at most 50 ms in every case, and T5, the live memory the host adds beside the rows at the largest page, in the heap and in buffers outside it, at most 160 MiB.
It runs one fresh Node.js child per case, one at a time, and exits 1 when a threshold or a case fails.
It is never part of `bun run test`, since its timings hold only on an idle reference machine.
A failed threshold is the owner's decision, never a silent change of the number.
[`tests/unit/host-page-benchmark.test.ts`](../tests/unit/host-page-benchmark.test.ts) holds that its cases run the production path and its thresholds are the signed ones.

## Bun features not adopted

Each of these was weighed on Bun 1.5.0 and left out.
Every number below was measured; `bun compile` was not run, and its reasons come from Bun's documentation.

- `environment = "happy-dom"` for the whole test run: happy-dom's `Request` drops the `Host`, `Cookie` and `Origin` headers, and 10 of 150 sample files (132 tests) that check how the server reads them failed.
- The same environment declared per file with a first-line `// @vitest-environment happy-dom`, in place of the `tests/setup-dom.ts` preload: in such a file `fetch` is happy-dom's and sends a relative URL to `http://localhost:3000`.
  The 246 files that render a DOM made 249 real requests to whatever listened there, `POST /api/db/disconnect` and `POST /api/ai/query-safety` among them.
  Bun's own `fetch`, which the preload leaves in place, refuses a relative URL before any network access.
- `bun test --isolate --parallel` in place of the runner: it was no faster at 4 workers (43.1 and 51.4 s against 48.2 and 47.6 s) and held more than twice the memory.
  Its one coverage report counts as uncovered 1,463 lines that the merge ([Coverage measurement](#coverage-measurement)) does not count as coverable, and it has no time budget per file.
  Running it only outside coverage would make the local gate and CI run the suite two ways.
  oven-sh/bun#41655, a crash under `--isolate` with a native addon, is still open, though three runs over the 84 test files that load one did not reproduce it.
- `bun build` in place of tsup and the declaration step: see [The library build](#the-library-build-buildlib).
- `bun compile`: it would replace Node.js under every channel with an experimental mode that cannot cross-compile and that interprets code loaded from disk, which is how every provider package is loaded.
- `bun pm fetch` with `bun install --offline` for the root install: the fetch needs `package.json`, so its layer has almost the same key as today's install layer, and fetch plus offline install took 45.6 s against 45.1 s.
- `bun pm fetch` with `bun install --offline` for the bundled set: it saves about 9 s per image build, but the fetch would be a layer of an intermediate stage, which the image build's cache does not keep, so it would run again on every build that runs the stage, and an offline install whose target flags differ from the fetch's exits 0 one package short.
- `bun pm cache pack` in CI: it stores 377 MB against 379 MB for the cache directory, restores no faster on Linux (1.6 to 1.9 s against 1.2 s on 4 CPUs), and would turn one cache step into a restore, two unpacks, two packs and a save.

## VS Code extension

`vscode-extension/` is its own npm package beside the Bun root, with its own `package-lock.json`, because `vsce` reads a package's dependencies only through npm or Yarn 1.
A dependency is added with `npm install --save-exact` inside the directory, and CI installs with `npm ci --ignore-scripts`.
Its bundles and tests take Studio's database layer and provider host from the root's `src/`, and React, the provider SDK and every other package that source imports from the root's `node_modules`, so the root's `bun install` runs before `npm ci`.
`npm run build` ([`vscode-extension/esbuild.mjs`](../vscode-extension/esbuild.mjs)) writes the host bundle, the backend child bundle and the webview bundle, and the bundled providers directory `dist/providers/`, and then checks each bundle's metafile ([`vscode-extension/scripts/bundle-checks.mjs`](../vscode-extension/scripts/bundle-checks.mjs)): the host and webview bundles carry no grant register module, the host bundle carries no package but `vscode-jsonrpc`, and the webview bundle carries only the SDK entries it needs.
The unit leg runs under Mocha with tsx and c8 (`npm run test:unit`), and `npm run coverage:check` holds its report to Studio's coverage script.
The other legs are the browser leg (the results webview in Chromium), the integration leg against real databases, once on the job's Node.js and once on the pinned VS Code binary's (`LIBREDB_BACKEND_RUNTIME=node` or `vscode`), the e2e leg in VS Code itself, and the packed VSIX's install check.
The upgrade leg (`npm run test:upgrade`, [`vscode-extension/scripts/upgrade-check.mjs`](../vscode-extension/scripts/upgrade-check.mjs)) installs a VSIX packed from the tree over the published version `vscode-extension/test/upgrade-from.json` names and reads every stored item back.
It downloads that version from the Marketplace, so it runs in [`.github/workflows/vscode-extension-insiders.yml`](../.github/workflows/vscode-extension-insiders.yml), daily and on a dispatch, and never in `ci.yml`.
[`.github/workflows/vscode-extension.yml`](../.github/workflows/vscode-extension.yml) runs them all; `ci.yml` calls it on every push to `main` and on a dispatch, and the release workflow calls the same file on a `vscode-extension-*` tag, so a release passes the gates `main` passes.
The macOS and Windows runners cannot start the Linux database containers, so they run the e2e leg's smoke subset only.
`ci.yml` runs that smoke on Windows only, since a hosted macOS runner can stay unacquired for over an hour; [`.github/workflows/macos-daily.yml`](../.github/workflows/macos-daily.yml) runs it on macOS daily and on a dispatch, beside the test suite on macOS, and the release runs it on both.
The cache holds only the pinned VS Code builds, never the e2e leg's profile, since a cached profile would reach every later run; [`tests/unit/vscode-extension-workflow.test.ts`](../tests/unit/vscode-extension-workflow.test.ts) holds that and the workflow's other silent failures.
The VS Code builds the tests run on, in `vscode-extension/test/vscode-versions.json`, are bumped by hand, and Dependabot opens one pull request per dependency of the extension, since each is a build or test tool reviewed on its own.
