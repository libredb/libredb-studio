# Provider contract 0.1

This is the contract between a provider package and the host that loads it, LibreDB Studio.
A package states what its engines are and what its code answers; the host decides what it may do with them, calls the package in its own process and holds every answer to the contract's shapes.

The contract has no clause numbers.
Each rule lives in the SDK's code, its docblocks and its tests, and each section below names the entry point that holds it.
How to build a package step by step is the [provider author's guide](README.md).

## 1. Version

The contract is `0.1`.
The manifest names it in `contract`, the SDK states it as `PROVIDER_CONTRACT` in `@libredb/provider-sdk/calls`, and the record a package exports carries it.
A host serves exactly one contract and compares the manifest's with its own before it applies the schema, refusing another as `PROVIDER_CONTRACT_UNSUPPORTED`.
The manifest schema is pinned by its SHA-256, `MANIFEST_SCHEMA_SHA256` in `@libredb/provider-sdk/manifest`: `compileManifestValidator` refuses schema bytes with any other digest, so a validator always reads the schema its SDK was built with.
A package and its version are the package's own; nothing in the contract ties a package's version to the host's.

## 2. The package

A package is a directory holding:

- `package.json`, with a `name` and a `version`, and `"type": "module"` where its entry ends in `.js`;
- `libredb-provider.json`, the manifest, at the root;
- the files its build wrote, among them the ES module `runtime.entry` names.

The package's name, version, licence and Node.js range live in `package.json` only, never in the manifest.

The artifact a host admits is a bundle:

- every static import of every module file is a relative path that stays inside the package, or a name of Node.js's built-in list; a bare specifier is outside, whatever `node_modules` the package holds, so drivers are bundled in;
- no module loads code at run time where the import record cannot see it: no `createRequire`, no `import()` or `require()` of anything but a string, no `require` read other than to call it;
- no TypeScript file, in any letter case, a declaration file included;
- no native addon in an operator's providers directory: a `.node` file, or a manifest that declares `runtime.native`, is refused there, and only a package the host's own distribution ships may hold the addons its `runtime.native` targets name;
- `runtime.stateDirectory` is honoured only for a package the host's own distribution ships.

The providers directory holds each package as `<name>/<version>/`, or `@<scope>/<name>/<version>/`, beside its lock, `providers.lock.json`.
The lock pins every file of each package by its SHA-256 digest and records every import of every module file.
The directory must be writable only by the operator: the host reads the entry through the runtime's loader after it checked the lock, so a later change to a file is not seen.

## 3. The manifest

The manifest is JSON, read against `@libredb/provider-sdk/manifest.schema.json` (JSON Schema 2020-12) and the code rules the schema cannot state.
`compileManifestValidator(schemaBytes)` answers a validator whose `validate` reads a whole manifest and `validateEngine` one engine declaration.
A refusal names its rule and a JSON Pointer, never a value of the manifest; `SCHEMA_REFUSAL_RULES` lists the rules and `refusalSentence` words one.

Its top-level members:

- `contract`: section 1.
- `runtime`: the required `entry`, the bundle's package-relative path, and the optional `env`, every environment variable the package reads, each with its purpose, `native`, `stateDirectory` and `metadataEndpoint`.
- `calls`: what the package's code answers beyond the mandatory calls, a fact of the package and not of an engine (section 5).
- `engines`: one declaration per engine the package serves, at most 64, each engine id unique.
- `compatibility`: the products the package was measured against, each naming a declared engine, its versions and the versions tested.
- `vendor`: keys of the package's own, which the host never reads.

An engine declaration states its id and display name, whether it is `external` or `embedded`, its connection (fields, defaults, TLS modes, SSH tunnel, the files it opens on the host), its facets, its editor, its policy and MCP claims and its safeguards.
It may add the object model, the agent segment, statement language data, SQL text, SQL writing, migration DDL, SQL statement facts, a grant, presentation, cautions, a sample, container discovery and resource discovery.
The schema's descriptions say what each member means.

## 4. Required and optional members

A member is required unless it passes three tests:

1. One spelling: exactly one value says the engine has none of it (null, false or an empty list).
2. Direction: under that value the host only does less; a member under whose none value the host would skip a refusal, a confirmation, a mask or a guard is required.
3. History: the absent reading is what the host did before the member existed.

A required member is written at its none value where the engine has none.
An optional member's absence is its only spelling of none: the schema refuses the explicit none by its shape, and the validator refuses a member stated at the value its absence reads as, `default-stated`.
A policy or MCP claim is optional where its absence reads as its restrictive value, so a claim whose restrictive value is true is stated only as false.

Every absent reading is one row of `ABSENT_READINGS` in `@libredb/provider-sdk/absent-readings`.
Every reader of a segment reads it through the SDK's composer of that segment (`@libredb/provider-sdk/compose`), which writes each left-out member at its absent reading, so the host and a package read one manifest the same way.

The `$defs/engineDeclaration` description of the schema is the full statement of these tests.

## 5. Calls

The host calls the package's implementation as async functions in its own process.
Every request and answer is data in the value codec's domain (section 8), except the session handle `open` answers, which the host never reads.

Mandatory calls:

- `open(ctx)` opens a session for one connection and answers its handle, and may answer the server's version, the engine user, the cautions that apply and a refinement that narrows the declared calls for this session.
- `close(handle, ctx)` ends the session.
- `health(handle, ctx)` reaches the engine and answers its health.
- `console.execute(handle, request, ctx)` runs one statement and answers result sources, read in batches the host asks for.

Facets, each declared in `calls` as `offered` or `not-offered`:

- console: `cancel`, `endScope`, `transaction`;
- objects: `tree`, `source`, `keyScan`, `edit`;
- maintenance: `run`, `preview`;
- monitoring: `panel`, `poolStats`;
- Test Connection: `check`;
- agent: `reading`.

The implementation has a function for exactly the facets the manifest offers.
An engine facet that a call serves, such as a monitoring panel, may be offered only where the package offers that call.
`calls.console.execute.honours` lists the request fields the package honours: `params`, `offset`, `readOnly` and `plan`; the host never sends a field the package does not honour.

The host checks every request before the call and never calls a facet the session does not offer, a level or kind its object model does not state, or a maintenance operation its engine does not list (`@libredb/provider-sdk/calls`, the `check...Request` and `check...Facet` functions, `CALL_REFUSAL_RULES`).
The host reads every answer once by its closed form before passing anything on (`checkExecuteAnswer`, `checkTreeAnswer` and the other answer checks), refusing a member outside the form by name.

### The record

The entry's default export is the record `defineProvider(manifest, impl, functions?)` builds: `{ contract, manifest, impl }`, and `functions` where the package has a function table.
It is a plain frozen object with no class or brand, since several copies of the SDK may share the host's process.
`checkProviderModule` reads any value as such a record and answers every way it is not one (`DEFINITION_REFUSAL_RULES`); `defineProvider` throws them as a `ProviderDefinitionError`, and the host runs the same check with its own copy of the SDK.
Every key is read as an own data property: an accessor is refused without being called.

### The context

Every call gets a `CallContext`:

- `deadline`: one absolute time in epoch milliseconds that every step of the call consumes, and `signal`, which aborts at it or when the caller goes. A call is never started after either ended. A cleanup that follows a stopped call runs under a context of its own (`cleanupContext`).
- `env`: the variables `runtime.env` declares, read with `get`; any other name is refused before the host is asked. The SDK never reads `process`.
- `socketEgress`: the host's lookup. A package resolves every host it dials through it, and a refusal it raises is the host's, passed on unchanged. A context without it dials nothing.
- `readAllowance`: the billed-read allowance of the agent run or the call, where the host passes one; a package of an engine that bills its reads charges it before it sends a request.
- `studioVersion`: the host's version, where its build reports one.

`open` also gets the engine, the connection's fields as the host rewrote them (a tunnel's local end, an agent credential), the TLS settings, the egress decision, the trust material, the policy (read-only, writes refused, whether statements will be sent) and the optional pool, timezone, statement timeout, tunnel far end, admitted file and host paths, read roots and state directory.
Contexts and requests arrive deep-frozen; host services in the context are left as passed.

## 6. The function table

Some members of an engine declaration name a function instead of stating data.
`FUNCTION_TABLE_SLOTS` lists every such slot as a JSON Pointer relative to the engine.
The table is a plain record keyed by engine id and then by function name, and it is held to the manifest both ways: every name stated at a slot is an own function of that engine's table, and the table holds no other name and no undeclared engine.

A name at an SQL writing or migration DDL slot may be one of the host's shared functions, `SHARED_SQL_WRITING_FUNCTIONS` and `SHARED_MIGRATION_DDL_FUNCTIONS` in `@libredb/provider-sdk/sql`; such a name is never looked up in the table.
The host calls a table function on its server only, and holds the answer to the slot's form and bound where the SDK states one (`FUNCTION_ANSWER_FORMS`, `checkFunctionAnswer`).

## 7. Claims and grants

An engine's `policy` and `mcp` members state what the package asks for: its write reach, the agent credential form, whether MCP may expose its connections.
A claim is a request, not a permission.
The host grants an engine's claims from one place:

- for a package the host's own distribution ships, the engine's `grants` member in its manifest;
- for an operator's package, the grant rows the operator wrote into the providers lock with `providers lock --grants <file>`, keyed by the package's name, version and digest.

Where no grant applies, every claim is read at its restrictive value, whatever the manifest asks.
A grant of SQL text or statement language claims names the digest of the reviewed grammar and language data, `grammarSha256` and `languageSha256`, and holds only while the engine declares exactly that text; `@libredb/provider-sdk/digests` computes both.

## 8. Values

A value that crosses a JSON boundary is written by the value codec, `encodeValue` and `decodeValue` in `@libredb/provider-sdk/values`.
JSON carries null, booleans, strings, finite numbers, arrays and plain objects; every other value is a tagged object whose own keys are exactly `$` and `v`:

| Tag | Value |
|---|---|
| `i64` | a `bigint` from -2^63 to 2^64 - 1 |
| `bytes` | a `Uint8Array` |
| `ts` | a valid `Date` |
| `nf` | `NaN`, `Infinity` or `-Infinity` |
| `obj` | a data object whose own keys are exactly `$` and `v` |

The domain is closed: anything else, and nesting past `MAX_VALUE_DEPTH`, is refused with a `ValueCodecError` naming the place, never the value.
Decoding is strict and canonical.

## 9. Errors

A package raises a classified failure with `providerError(kind, details)` from `@libredb/provider-sdk/errors`.
The kind is one of `PROVIDER_ERROR_KINDS`; the kinds only the host raises are `CORE_ERROR_KINDS`.
The details are the message and, where they apply, `engineCode`, `sqlState`, `outcome: "not-sent"` (only on a kind of `PROVIDER_NOT_SENT_KINDS`, when the statement cannot have reached the database), `reasonCode` on `execution-profile` and `fixStatement` on `authentication`, each held to its pattern.
A thrown value that carries no such record is read as an internal failure.

Whether a client receives the package's words is the engine's grant (`ownWords`); without it the client receives the host's sentence naming the error's code.

## 10. What a host refuses

A host does not start when a providers directory is missing, it or its lock cannot be read, or the lock is not in its format (`PROVIDER_LOCK_INVALID`): it names the lock and the rule and exits.

At boot, before any of the package's code runs, a host refuses a package whose:

- directory resolves outside the providers directory, holds a symbolic link or an entry that is neither a file nor a directory, or whose `runtime.entry` is not a regular file of it (`PROVIDER_PATH_OUTSIDE`);
- files do not match its lock entry (`PROVIDER_DIGEST_MISMATCH`);
- `package.json` name or version, or manifest engine ids or entry, differ from what its lock entry names (`PROVIDER_IDENTITY_MISMATCH`);
- engine id or package name another admitted package already holds (`PROVIDER_ID_COLLISION`);
- contract is not the host's (`PROVIDER_CONTRACT_UNSUPPORTED`);
- manifest the validator refuses, or that names a query, editor or formatter language or a shared SQL writing function the host does not hold (`PROVIDER_SCHEMA_INVALID`);
- entry is not an ES module, or whose files include a TypeScript file (`PROVIDER_MODULE_FORMAT`);
- import closure leaves the package (`PROVIDER_LOAD_FAILED`);
- native addons the directory does not admit (`PROVIDER_NATIVE_UNSUPPORTED`).

Then it imports the entry and refuses a record whose import throws or passes its deadline (`PROVIDER_LOAD_FAILED`), whose manifest differs from the file, or that `checkProviderModule` refuses (`PROVIDER_RECORD_INVALID`).

Last, it reads every admitted package together with the host's own catalog, and refuses as `PROVIDER_CATALOG_CONFLICT` each package that, against the host's catalog or another admitted package:

- serves the same engine id;
- states the same fence alias, or a fence alias that is another package's engine id;
- states a query dialect, a tab type or an editor language under the same name with another value; a name the host holds must be stated exactly as the host holds it;
- is granted a statement language the host holds or another engine is granted, or one whose MCP statement tool has the name of another's;
- states the same paste URL scheme, or a paste prefix that is a prefix of another package's or starts with it;
- states the same state directory name or environment variable.

So every name a package declares in these places is its own, unless it states a shared editor fact exactly as every other holder does.
Every package of such a conflict is refused, a package the host's own distribution ships included.

A refused package serves no engine; the host logs the reason and keeps running.

At each call, a host refuses a request the session does not offer before the package is called, and an answer outside its form after.

## 11. Conformance

`@libredb/provider-sdk/testing` holds what a package's own tests run against; the host never loads it:

- `serve(record)` frames every call as JSON through the value codec, with the host's request and answer checks, so a test calls the package as the host does;
- `checkRequestReader` and `checkConfirmationReader` hold a reader to never throwing, one answer per input and a time budget linear in the input, and `runRequestReaderCheck` and `runConfirmationReaderCheck` run them in a bounded Node.js child process;
- `checkAgentReading` and `checkAgentCard` hold a curated reading and a recommendation card to what the host does with them;
- `memoryByteTransport` answers the byte transport of `@libredb/provider-sdk/net` with no socket.

A package conforms when its manifest is admitted, `defineProvider` accepts its record, every offered call answers within its form under `serve`, and its claims are true of the engine it measured.
