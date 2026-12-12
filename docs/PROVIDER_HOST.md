# Provider host

Studio serves every database engine through a provider package.
The provider SDK, `@libredb/provider-sdk` ([its source](https://github.com/libredb/libredb-studio-plugins/tree/3b19c8c1d3eddca958fbb396153101f1a6a1d76c/sdk)), states what a package is and what it must do; this page is Studio's side: where Studio reads packages from, what it checks before it runs one, and what a package's code is handed once it runs.
The code is [`src/lib/provider-host/`](../src/lib/provider-host/) and the loader [`src/lib/provider-loader/`](../src/lib/provider-loader/).
The SDK and the packages are released from [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), and Studio takes a release by bumping its exact pin ([TOOLCHAIN.md](TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).

## Where packages come from

A server reads two providers directories, each holding packages as `<name>/<version>/` (a scoped name as `@scope/<name>/<version>/`) beside their lock, `providers.lock.json`:

- Studio's bundled providers directory holds the packages a distribution ships, the list [`distribution/bundled/package.json`](../distribution/bundled/package.json).
  `LIBREDB_BUNDLED_PROVIDERS_DIR` names it; it is Studio's own, set by each channel's launcher, never by an operator ([DISTRIBUTION.md](DISTRIBUTION.md#bundled-providers-directory)).
- The operator's providers directory, named by `LIBREDB_PROVIDERS_DIR` ([`.env.example`](../.env.example)), holds any further packages.
  Unset or blank means none; set an absolute path, since a relative one is resolved against the working directory at boot.

The published npm library reads no directory: its build admits the bundled packages, places them in its `dist/providers/`, and imports each by a literal path, so a host that bundles the library carries them ([`library-admission.ts`](../src/lib/provider-host/library-admission.ts)).
The VS Code extension's backend admits its VSIX's bundled directory alone and reads no operator directory.

Each directory, everything in it and its lock are reserved: no connection's database file or host path may name them.
On the server, only [`providers-dir.ts`](../src/lib/provider-host/providers-dir.ts) reads the two variables.

## The lock

A directory is read only through its lock.
The lock command writes it: `npx @libredb/studio providers lock --dir <absolute directory>`, or the image's `libredb-studio providers lock`, or `bun run providers:lock -- --dir <absolute directory>` in a checkout.
Each entry holds a package's name, version, engine ids and entry, the SHA-256 digest of its files, and its import record: every static import of every module file.
The command refuses a module that loads at run time what the record cannot hold (a `createRequire`, a computed `import()` or `require()`), and writes nothing when it refuses anything.
[DISTRIBUTION.md](DISTRIBUTION.md#locking-a-providers-directory) lists its refusals and its output.

At boot the lock reader ([`providers-lock.ts`](../src/lib/provider-host/providers-lock.ts)) refuses the whole lock as `PROVIDER_LOCK_INVALID` when the directory or the lock is missing, unreadable, over its byte cap or not the lock's format.
Otherwise it checks each entry: its name and engine ids against the other entries and the bundled packages, its directory inside the providers directory by real path, the digest of its files, its `package.json` and manifest against the entry, and its entry file.
The digest is computed at every boot, so a package edited after its lock was written is refused.
Nothing in this step imports or runs a package's code.

## Admission

Each package that passed its lock is admitted or refused by [`admission.ts`](../src/lib/provider-host/admission.ts), one at a time, the bundled directory first, each directory in package-name order.
The first refusal ends a package's admission, and a refused package is logged once by a one-line sentence that names it by the name and version of its lock entry and never carries a value read from the package.

| Code | Refused when |
|---|---|
| `PROVIDER_LOCK_INVALID` | the lock as a whole cannot be read, which stops the boot (below) |
| `PROVIDER_PATH_OUTSIDE` | the package directory leaves the providers directory, or holds a link or a special file, or its entry is not a file |
| `PROVIDER_DIGEST_MISMATCH` | its files are missing, unreadable, over a limit, or differ from the lock's digest |
| `PROVIDER_IDENTITY_MISMATCH` | its `package.json` or manifest differs from its lock entry |
| `PROVIDER_ID_COLLISION` | its name or an engine id is taken: by a bundled package, by another entry, by a package admitted earlier, or by Studio's own package name |
| `PROVIDER_CONTRACT_UNSUPPORTED` | its manifest names a contract other than Studio's, `0.1` |
| `PROVIDER_SCHEMA_INVALID` | its manifest fails the SDK's validator, or names a language or function Studio does not hold |
| `PROVIDER_MODULE_FORMAT` | its entry is not an ES module, or it holds a TypeScript file |
| `PROVIDER_LOAD_FAILED` | its import closure leaves the package, or its import throws, passes its deadline or exports no plain record as `default` |
| `PROVIDER_NATIVE_UNSUPPORTED` | it holds a native addon, or declares one, where Studio admits none |
| `PROVIDER_RECORD_INVALID` | what it exports differs from its manifest, or fails the SDK's record check |
| `PROVIDER_CATALOG_CONFLICT` | it states a name another admitted package or Studio itself already holds (below) |

Each code has a closed list of rules, `PROVIDER_REFUSAL_RULES` in [`provider-refusals.ts`](../src/lib/provider-host/provider-refusals.ts), and the log line names the rule.
The import is the loader's `loadPackage`, under a 10-second deadline; the deadline cannot stop synchronous code, so a package that hangs at import holds the boot.
A native addon (a `.node` file) is admitted only in a package of the bundled directory whose manifest declares it as a target's file; in the operator's directory every native addon, and every manifest declaring one, is refused.

## The engine catalog

Once every package is admitted or refused, boot ([`boot.ts`](../src/lib/provider-host/boot.ts)) runs the catalog's set rules over all admitted packages together.
A package that states an engine id, a fence alias, a query dialect, a tab type, an editor language, a statement language, an MCP tool, a paste scheme or a state directory that another package or Studio's own tables already hold is refused as `PROVIDER_CATALOG_CONFLICT`, every claimant alike.
The packages the rules keep are registered, and the server's engine catalog is composed from them and installed before any request is served.
A connection's `type` then names an engine that is served, one that is unavailable because only refused packages name it (its connections fail naming the refusal codes), or one Studio does not know.
`LIBREDB_ENABLED_PROVIDERS` narrows which served engines this server may open ([`.env.example`](../.env.example)).

A lock refused as a whole, the bundled one or the operator's, a directory that is set but missing among them, stops the boot with exit 1 and a line naming the lock and the rule, and no catalog is installed.

## Claims and grants

A manifest's policy, MCP, connection, agent mode and SQL text members are claims: requests, never facts Studio believes as stated.
Each claim is granted as the more restrictive of the engine's request and Studio's grant row for it, and at its restrictive value where no row exists ([`claim-grants.ts`](../src/lib/db/claim-grants.ts)).
Where a grant comes from depends on the directory a package was admitted from:

- A bundled package's grants are each engine's `grants` member in its own manifest, LibreDB's review shipped with Studio ([`manifest-grants.ts`](../src/lib/provider-host/manifest-grants.ts)); a bundled lock holding a grant is refused.
- An operator package's grants are its lock entry's, written by `providers lock --grants <absolute file>` from a list of grant rows, each keyed by the package's name, version and digest and an engine.
  Its manifest's `grants` are never read, and boot logs a warning when a manifest states them.

So a grant serves only the artifact its lock entry pins.
A lock written without `--grants` grants nothing, and each claim an operator's grant loosens is logged at boot by package, engine and claim name.
In a checkout, `bun run providers:key -- --dir <absolute artifact directory>` prints the keys a grant row names a package and its engines by, so nobody hashes a package or a grammar by hand ([`scripts/providers-key.ts`](../scripts/providers-key.ts)).

## What a package's code is handed

The process has one host core ([`instance.ts`](../src/lib/provider-host/instance.ts)), installed once at boot, and every call into a package's session runs through it ([`core/`](../src/lib/provider-host/core/)).
Every open runs through one function, [`open-engine.ts`](../src/lib/provider-host/open-engine.ts): the open check first, then the package's own `open` with a context the core builds ([`open-context.ts`](../src/lib/provider-host/open-context.ts)).
That context holds the connection's values only for the fields the engine's declaration names, so a secret reaches a package only under a field name it states; where Studio opened the connection's SSH tunnel, the host and port are the tunnel's local end.
Its open is also handed a socket egress service and the environment variables its manifest declares, and every later call on that session is given the same.
Every call runs under a deadline and a signal, and an answer is checked before Studio reads it: a refusal or an answer of the wrong form fails that one call, not the server.

A function a manifest names in its function table (a dialect's request writer, an SQL writing or migration function) runs on Studio's server only, synchronously, through [`package-functions.ts`](../src/lib/provider-host/package-functions.ts), handed frozen copies and its answer held to its slot's form.
The browser never runs a package's code: it asks the server, for example `POST /api/db/sql-writing` and `POST /api/db/objects/request` ([API_DOCS.md](API_DOCS.md)).

An exception nobody catches ends the server with exit code 70 and one line that names the package whose code the stack runs through ([`package-directories.ts`](../src/lib/provider-host/package-directories.ts), [DISTRIBUTION.md](DISTRIBUTION.md#uncaught-errors-and-restarts)).

## Installing a package

1. Put the package's built artifact in the operator's providers directory as `<name>/<version>/`, with its `package.json` and its manifest, `libredb-provider.json`, at its root.
2. Write the lock: `npx @libredb/studio providers lock --dir <absolute directory>`, adding `--grants <absolute file>` for the claims you grant.
3. Set `LIBREDB_PROVIDERS_DIR` to the directory and restart the server.
4. Read the boot log: each package is logged as admitted, with its engine ids, or refused, with its code and rule.

Write the lock again after any change in the directory; a package changed after its lock is refused at the next boot.
A package cannot replace an engine or a package name the bundled directory serves.

## Repository commands

- `bun run providers:pack` packs the provider package directories it is given into artifacts ([TOOLCHAIN.md](TOOLCHAIN.md#the-provider-pack-step-providerspack)).
- `bun run providers:lock -- --dir <absolute directory>` writes a lock, the same bytes as the shipped command.
- `bun run providers:key -- --dir <absolute artifact directory>` prints a package's grant keys.
