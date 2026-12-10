# LibreDB provider SDK

`@libredb/provider-sdk` is what a provider package of LibreDB Studio is written against.
A provider package teaches Studio one or more database engines: Studio defines what is to be done, and the package does it for its engine.
The package is a directory with a `package.json`, a manifest named `libredb-provider.json` and a build that writes one ES module bundle.
Studio checks the package, imports the bundle into its own process and calls it through the shapes this SDK declares.

This guide is the order of work, from an empty directory to a package Studio admits.
The rules themselves are the [provider contract](CONTRACT.md), and each rule is held by the SDK's code, its docblocks and its tests.

## Before you start

The SDK serves provider contract 0.1, the string `0.1` a manifest's `contract` names.
Studio admits a manifest only when that string is the contract Studio serves, so pin the SDK to one exact version and move to a new one when Studio does.

The SDK is not on a registry yet.
Build its tarball from a checkout of Studio with `bun run sdk:pack -- --out <directory>` and install the file it prints with npm.
The tarball holds the built modules with their declarations, the manifest schema, the smallest manifest, this guide and the contract.
It runs under Node.js 24 and under Bun.

## 1. Lay out the package

```text
package.json             name, version, "type": "module", a "build" script
libredb-provider.json    the manifest
src/index.ts             the entry: default-exports what defineProvider returns
build.mjs                the build the "build" script runs
```

`package.json` names the package and its version, both of which become path segments of the directory Studio reads it from.
Its `build` script is any command that takes `--outdir <absolute directory>` and writes the bundle there; the pack step runs it with Bun's shell from the package's directory.
Studio's own provider packages hold their build to `node <file>` for a JavaScript module the package holds, a rule of Studio's repository and not of the pack step.
The package declares the SDK and its drivers as its own dependencies; Studio installs none of them for it.

## 2. Start from the smallest manifest

Copy `@libredb/provider-sdk/smallest-manifest.json` to `libredb-provider.json`.
It is a valid manifest of one engine that states only what every engine must state.

Then change it to describe your engine:

- `engines[].id` is the engine's type id, the name connections and seeds use, and `displayName` is what users read.
- `runtime.entry` is the package-relative path of the bundle your build writes.
- `calls` says which calls your code answers beyond the mandatory ones.
  Write `not-offered` for each call you do not implement, and `not-offered` for each monitoring panel of an engine whose package does not offer `monitoring.panel`.
- `connection` lists the contract's connection fields the engine reads, its defaults, its TLS modes and whether an SSH tunnel may reach it.
- `compatibility` names each product you measured the package against, with the versions you tested.

Leave a member out where your engine has none of it.
An optional member's absence is its only spelling of none, and the validator refuses a member stated at the value its absence already reads as (`default-stated`).
`@libredb/provider-sdk/absent-readings` is the table of those values.

Check the manifest as Studio will, with the schema the SDK ships:

```ts
import { readFileSync } from "node:fs";
import { compileManifestValidator, refusalSentence } from "@libredb/provider-sdk/manifest";

const schema = readFileSync(new URL(import.meta.resolve("@libredb/provider-sdk/manifest.schema.json")));
const verdict = compileManifestValidator(schema).validate(JSON.parse(readFileSync("libredb-provider.json", "utf8")));
if (!verdict.admitted) for (const refusal of verdict.refusals) console.error(refusalSentence(refusal));
```

Run that check in a test of your package.

## 3. Write the entry

The entry default-exports the record `defineProvider` builds from the manifest and the implementation.

```ts
import { defineProvider, rowsSource } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import manifest from "../libredb-provider.json" with { type: "json" };

export default defineProvider(manifest, {
  async open(ctx) {
    // Resolve every host through ctx.socketEgress, then dial the checked address.
    return { handle: await connect(ctx) };
  },
  async close(session) {
    await session.end();
  },
  async health(session) {
    return { databaseSize: await session.size(), cacheHitRatio: "N/A", slowQueries: [], activeSessions: [] };
  },
  console: {
    async execute(session, request, ctx) {
      const { columns, rows } = await session.run(request.statement, ctx.signal);
      return { results: [rowsSource(columns, rows, rows.length)], warnings: [], executionTimeMs: 0, pageApplied: false };
    },
  },
});
```

`open`, `close`, `health` and `console.execute` are mandatory.
Every other call is a facet: implement exactly the facets the manifest offers, since `defineProvider` refuses both a facet offered and missing and one implemented and not offered.
`defineProvider` throws a `ProviderDefinitionError` naming every refusal, so a record that does not match its manifest fails when the entry loads.

Each call gets a context:

- `ctx.deadline` and `ctx.signal`: one deadline for the whole call, and a signal that aborts at it or when the caller goes. Stop work when the signal aborts.
- `ctx.env`: the environment variables `runtime.env` declares, read with `ctx.env.get(name)`. A package never reads `process.env`.
- `ctx.socketEgress`: the host's lookup. Resolve every host you dial through it, so the socket gets only an address Studio's egress rule admits.

Requests and contexts arrive frozen: build new objects instead of changing them.
A request field such as `params`, `offset`, `readOnly` or `plan` reaches the package only where `calls.console.execute.honours` lists it.

Raise a failure with `providerError(kind, details)`, its kind one of `PROVIDER_ERROR_KINDS`, so Studio can tell a lost connection from a refused login or a bad statement.
Studio shows a package's own words only where the engine's grant allows them; otherwise it answers its own sentence naming the error's code.

## 4. Add the function table, where you need one

Some manifest members name a function instead of stating data: an agent overlay's catalog composers, a dialect row's request functions, a confirmation reader and others.
`FUNCTION_TABLE_SLOTS` in `@libredb/provider-sdk/calls` lists every such slot.
Pass the functions as the third argument of `defineProvider`, keyed by engine id and then by the name the manifest states:

```ts
export default defineProvider(manifest, impl, { exampledb: { readConfirmation } });
```

The table and the manifest are held to each other both ways: every name stated is a function of the table, and the table holds no other name.
Studio calls such a function on its server only, and holds its answer to the slot's form where the SDK states one (`checkFunctionAnswer`).
A name at an SQL writing or migration DDL slot may instead be one of Studio's shared functions, `SHARED_SQL_WRITING_FUNCTIONS` and `SHARED_MIGRATION_DDL_FUNCTIONS` in `@libredb/provider-sdk/sql`, which needs no table entry.

## 5. Build the artifact

The build writes the bundle at `runtime.entry` under `--outdir`, with every file the bundle loads, and writes no `package.json` or `libredb-provider.json` there.
Bundle the SDK and every driver into it: a module of the artifact may import only files inside the artifact and Node.js built-ins.
The artifact holds no TypeScript file, and no module of it loads code at run time by a computed `import()` or `require()` or through `createRequire`.
An operator's providers directory admits no native addon: a `.node` file, or a manifest that declares `runtime.native`, is refused there.

A build with esbuild is one command:

```sh
esbuild src/index.ts --bundle --format=esm --platform=node --target=node24 --outfile="$OUTDIR/dist/index.mjs"
```

The artifact is the build's output with the package's `package.json` and `libredb-provider.json` beside it at its root.

## 6. Test it

`@libredb/provider-sdk/testing` is for tests only; Studio never loads it.

- `serve(record)` puts the record behind a memory transport that frames every call as JSON through the value codec, with the checks Studio's host runs before and after each call. A test that drives the served record calls the package as Studio does.
- `checkRequestReader`, `checkConfirmationReader`, `checkAgentReading` and `checkAgentCard` hold a request reader, a confirmation reader, a curated agent reading and a recommendation card to what Studio's host does with each.
- `memoryByteTransport` is the byte transport of `@libredb/provider-sdk/net` with no socket, answered by the test, so a client written over it runs its own request and answer rules in a test.

Test against a real server as well: the manifest states what the engine does, and only the server shows whether it is true.

## 7. Install it in Studio

1. Place the artifact in a providers directory as `<name>/<version>/`, or `@<scope>/<name>/<version>/` for a scoped name.
   In a checkout of Studio, `bun scripts/providers-pack.ts --out <absolute directory> <absolute package directory>` runs your build and places the artifact with the checks admission runs.
   Both paths are absolute, and the output directory already exists outside the checkout; the command refuses a relative path with exit code 2.
2. Write the directory's lock, which pins every file by its SHA-256 digest: `npx @libredb/studio providers lock --dir <absolute directory>`.
   Write it again after every change in the directory.
3. Start Studio with `LIBREDB_PROVIDERS_DIR` set to the directory.
   At boot Studio checks each package against its lock, validates its manifest, imports its entry and checks the record; a package it refuses is logged with the reason and serves no engine.

Studio grants an operator's package no claim of its own: every claim, such as the write reach or what MCP may read, is read at its most restrictive value.
An operator grants claims with a grants file passed to the lock command as `--grants <absolute file>`.
The grammar and language digests a grant row names are the ones `engineDigests` in `@libredb/provider-sdk/digests` computes.

## Entry points

Import the SDK by these specifiers only.

| Specifier | What it holds |
|---|---|
| `@libredb/provider-sdk` | Every export of the module entries below except `@libredb/provider-sdk/manifest-schema`, `@libredb/provider-sdk/grpc` and `@libredb/provider-sdk/testing`; the two JSON files are read by their own specifiers. |
| `@libredb/provider-sdk/manifest` | The manifest types, the schema digest, the validator and its refusals. |
| `@libredb/provider-sdk/manifest.schema.json` | The manifest's JSON Schema, which the validator compiles. |
| `@libredb/provider-sdk/smallest-manifest.json` | The smallest valid manifest, the starting point of a new package. |
| `@libredb/provider-sdk/absent-readings` | The value each optional manifest member's absence reads as. |
| `@libredb/provider-sdk/compose` | A manifest segment composed with every left-out member at its absent reading. |
| `@libredb/provider-sdk/digests` | The grammar and language digests a grant names. |
| `@libredb/provider-sdk/manifest-schema` | The schema's text as a module, for a host that bundles its code. |
| `@libredb/provider-sdk/values` | The value codec and the readers of a value's JSON text. |
| `@libredb/provider-sdk/errors` | The error kinds, the error record's fields and `providerError`. |
| `@libredb/provider-sdk/calls` | The call shapes, `defineProvider`, the function table's slots and the result helpers. |
| `@libredb/provider-sdk/sql` | The SQL grammar facts, the statement splitter and keyword readers, and Studio's shared SQL writing and migration DDL functions. |
| `@libredb/provider-sdk/agent` | What an SQL dialect composes the agent's catalog statements with. |
| `@libredb/provider-sdk/rows` | Column naming and rows keyed by position. |
| `@libredb/provider-sdk/console` | The console grammar for HTTP-shaped and command line consoles, and its JSON values. |
| `@libredb/provider-sdk/vector` | The checks and readers every vector engine shares. |
| `@libredb/provider-sdk/objects` | The order of object paths. |
| `@libredb/provider-sdk/net` | The HTTP request a provider dials with, text and bytes. |
| `@libredb/provider-sdk/xml` | A bounded XML reader. |
| `@libredb/provider-sdk/tokenizer` | The editor tokenizer an engine states as data, and its interpreter. |
| `@libredb/provider-sdk/completion` | The editor completions an engine states as data, and their interpreter. |
| `@libredb/provider-sdk/plan` | The plan tree a plan reader answers, and the formatters of a plan's amounts. |
| `@libredb/provider-sdk/grpc` | The gRPC channel, its credentials and its TLS reader; needs the optional peer `@grpc/grpc-js`. |
| `@libredb/provider-sdk/testing` | The memory test transport and the checks, for tests only. |

## Where to go next

- The [provider contract](CONTRACT.md): what a package states, what it answers, and what a host refuses.
- A complete package written outside Studio against the packed SDK alone is Studio's out-of-tree acceptance fixture, [tests/fixtures/out-of-tree-provider](https://github.com/libredb/libredb-studio/tree/main/tests/fixtures/out-of-tree-provider).
