# Workspace packages

This directory holds Studio's bun workspace packages, declared by the root `package.json` as `"workspaces": ["packages/*"]`.
Its one package is the grant register, `packages/grant-register/` (`@libredb/grant-register`): the schema and reader of the rows that grant an engine's claims.
A bundled package's grant is its own manifest's `grants` member, and an operator's package's grant is its providers lock entry's.
The committed register, `packages/grant-register/src/register.json`, holds no row.

The provider SDK and the provider packages are not workspace packages: they live in libredb/libredb-studio-plugins, and Studio installs the SDK from the root `package.json` and the bundled set from `distribution/bundled/package.json` ([docs/TOOLCHAIN.md](../docs/TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).

## Layout

A workspace package is a directory `packages/<name>/` holding a `package.json`, its source under `src/` and its tests under `tests/`, with `tests/live/` left to be run by hand.
A file such as this README is not a package, and a directory without a `package.json` is refused by name by every gate that lists packages.
`scripts/workspace-packages.mjs` states this rule once, and the gates read it from there.

## Install

`bunfig.toml` sets `[install] linker = "hoisted"`, so a workspace root keeps the layout a root without packages gets and each package is linked at `node_modules/<name>`.
Without it, bun switches a workspace root to its isolated linker, which moves every dependency under `node_modules/.bun`.
`bun.lock` does not record the linker, so the file travels with every install, the images' included.

## Imports

A package's modules import its own files, Node built-ins, the names its `package.json` declares and `@libredb/provider-sdk`, and its tests may also import a `bun:` module.
A module outside its `src/` and `tests/` imports no `child_process`.
A package never imports an `@/` path or a path out of its own directory.
Studio's own code, under `src/`, `bin/`, `scripts/`, `tests/`, `e2e/` and `vscode-extension/src/`, reaches a package only by its name, never by a path into `packages/`.
Studio's code never imports a provider package, by name or by path: `@libredb/provider-sdk` and `@libredb/provider-loader` are the two `@libredb/provider-` names it imports, and a provider's code reaches Studio only through admission.
Nor does it import a driver a bundled provider package declares, unless `CORE_IMPORTED_DRIVERS` in `scripts/check-build-output.ts` names that importer.
`tests/unit/package-imports.test.ts` holds these rules.

## Docker

A frozen install without a package's `package.json` skips the package and still exits 0.
So each Dockerfile's deps stage copies `package.json bun.lock bunfig.toml` together and takes every package's `package.json` from a first stage, `workspace-manifests`, which copies the manifest of each directory right under `packages/`; no Dockerfile names a package.
`tests/unit/docker-workspace-install.test.ts` holds that.
The builder stage asserts that `.next/standalone/packages` does not exist, and `scripts/lib/prune-standalone-payload.sh` removes `packages/` from every standalone payload.

## Library

`@libredb/studio` on npm cannot depend on an unpublished package, so the library build (`tsup.config.ts`) bundles each workspace package, its code and its declarations, by the names `scripts/workspace-packages.mjs` lists.
The declaration build maps each `exports` entry of a package to its file under `packages/<name>/` through TypeScript `paths`, so each entry is one path string and a conditional-exports object is refused by name.
A package is never a root `dependencies`, `peerDependencies` or `optionalDependencies` entry, and each of its `dependencies` and `peerDependencies` is also the root's.
`bun run lib:load` enforces this on the packed package ([docs/TOOLCHAIN.md](../docs/TOOLCHAIN.md#the-packed-library-loads-libload)).

## Planes

Tests resolve the grant register's source and read the SDK and the bundled packages as installed: a package's `exports` and `types` point under its `src/`, and no test imports a `dist/` path or `@libredb/studio` by name.
`bun run lib:load`, `bun run lib:lock`, the lock module's build test and the out-of-tree acceptance are the only paths through a built artifact.
`tests/unit/source-plane.test.ts` holds both rules.

## Gates

Every gate that finds its files by a `src/` or `tests/` path also reads a package:

- the test runner (`tests/runner/discover.ts`) and the focused-test guard (`scripts/only-check.mjs`) read `packages/<name>/tests/`;
- the coverage merge keeps `packages/<name>/src/` records and `bun run coverage:check` holds each package as an area of its own, failing by name a package no record covers;
- SonarCloud, Biome, oxlint with its type-aware run, knip (each package a workspace) and `tsc` read the packages;
- the VS Code extension's bundle checks refuse package code in the host and webview bundles.

`tests/unit/package-gates.test.ts` plants a violation in a throwaway package for the install, Biome, oxlint's type-aware run and knip, and fails when one of them stops seeing it.
