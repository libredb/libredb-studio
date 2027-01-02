# Provider host

Studio serves every database engine through a provider package.
The provider SDK, `@libredb/provider-sdk` ([its source](https://github.com/libredb/libredb-studio-plugins/tree/main/sdk)), states what a package is and what it must do; this page is Studio's side: where Studio reads packages from, what it checks before it runs one, and what a package's code is handed once it runs.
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
Each entry holds a package's name, version, engine ids and entry, the SHA-256 digest of its files, its import record (every static import of every module file), and the reserved engine ids the operator handed to it.
The command refuses a module that loads at run time what the record cannot hold (a `createRequire`, a computed `import()` or `require()`), and writes nothing when it refuses anything.
[DISTRIBUTION.md](DISTRIBUTION.md#locking-a-providers-directory) lists its refusals and its output.

At boot the lock reader ([`providers-lock.ts`](../src/lib/provider-host/providers-lock.ts)) refuses the whole lock as `PROVIDER_LOCK_INVALID` when the directory or the lock is missing, unreadable, over its byte cap or not the lock's format.
Otherwise it checks each entry: its name and engine ids against the other entries and the bundled packages, its directory inside the providers directory by real path, the digest of its files, its `package.json` and manifest against the entry, and its entry file.
The digest is computed at every boot, so a package edited after its lock was written is refused.
Nothing in this step imports or runs a package's code.

## Reserved engine ids

A saved connection names its engine by id alone, so the package that serves `postgres` receives the saved PostgreSQL connections and their passwords.
The engine ids of LibreDB's own packages are therefore reserved: each id [`distribution/reserved-engines.json`](../distribution/reserved-engines.json) lists is free for the packages it is listed under, by their whole npm name, the file's `prefix` and the listed name, and for no other.
The list comes from the published provider catalog and is fixed at each release, so a package published later is not reserved on an older server.

`providers lock` refuses a package under another name that serves such an id, writes nothing, leaves the earlier lock as it is, and prints the row that hands the id over.
So a build that runs the command over such a package stops with exit 1 until the row is there.
Where the package the id is reserved for is there, shipped with Studio or in the same directory, take the other package out of the directory: a row does not make it serve.
The row is for a server without that package.
Put it in a JSON list and name the file with `--reserved-engines <absolute file>`:

```json
[{ "package": "@acme/provider-pg", "engine": "postgres" }]
```

The command writes each row into its package's entry as `reservedEngines`, and refuses a row that matches no package of the directory or no engine of it.
Hand an id to one package only: two packages of the directory that serve one id are both refused at the start.
The command never reads the lock it replaces, so name the file at every run.
A row for an id that is not reserved is accepted, so one file serves before and after a release that reserves it.

The server refuses no package for a reservation.
A package whose lock has no such row, one written by an older release among them, goes on serving; each start logs a warning with the row, and Admin, Engines shows it, until the lock is written again with the row.
The packages the installer fetches are LibreDB's own, so its lock needs no row.

This keeps another package from quietly becoming the server of a LibreDB engine.
It is no protection against someone who can write the providers directory: they can write the row, the lock by hand, or a package under a LibreDB name, which the `local` source of its entry shows did not come through the installer.

LibreDB Studio 2.9.0 and older do not start on a lock that holds such a row.
To go back, write the lock again with that version's command, without the flag.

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
| `PROVIDER_CATALOG_CONFLICT` | it states a name another package or Studio itself already holds (below) |

Each code has a closed list of rules, `PROVIDER_REFUSAL_RULES` in [`provider-refusals.ts`](../src/lib/provider-host/provider-refusals.ts), and the log line names the rule.
For a `PROVIDER_CATALOG_CONFLICT` it also names each package that holds the name, unless the package is refused for that name with no other beside it.
The import is the loader's `loadPackage`, under a 10-second deadline; the deadline cannot stop synchronous code, so a package that hangs at import holds the boot.
A package none of whose engines is in use ([The engine catalog](#the-engine-catalog)) is not imported: its files are checked against the lock, its manifest is read and the checks above that need no import are made, and none of its code runs.
It is refused for the same reasons as when it is loaded; only a fault an import shows, such as an entry that throws, is found when one of its engines is put in use.
A native addon (a `.node` file) is admitted only in a package of the bundled directory whose manifest declares it as a target's file; in the operator's directory every native addon, and every manifest declaring one, is refused.

## The engine catalog

Once every package is admitted, left out or refused, boot ([`boot.ts`](../src/lib/provider-host/boot.ts)) runs the catalog's set rules over the admitted and the left out ones together, so a package keeps its names whether or not its engines are in use.
A left out package whose import would fail keeps them too, since only the import shows that, and another package that states one of them is refused: put its engine in use to see the fault, or take the package out of the directory.
A package that states an engine id, a fence alias, a query dialect, a tab type, an editor language, a statement language, an MCP tool, a paste scheme or a state directory that another package or Studio's own tables already hold is refused as `PROVIDER_CATALOG_CONFLICT`.
A bundled package keeps its name, and only the other one is refused; two bundled packages, and two that are not bundled, are both refused.
Where a bundled package states a query dialect, a tab type or an editor language, only a package that states it otherwise is refused.
The admitted packages the rules keep are registered, and the server's engine catalog is composed from them and installed before any request is served.
A connection's `type` then names an engine that is served, one that is on the server and not in use, one that is unavailable because only refused packages name it (its connections fail naming the refusal codes), or one Studio does not know.
Of a package left out because none of its engines is in use, the catalog keeps what names its engines, such as their names, compatible products and address prefixes, and how each connection field they declare is stored.
Of a package that passed its lock entry, has a manifest this Studio accepts and was then refused, the catalog keeps one thing: how each connection field it declares is stored, so its connections can be saved ([Where a sealed value opens](STORAGE.md#where-a-sealed-value-opens)).
`LIBREDB_ENABLED_PROVIDERS` names the engines in use ([`.env.example`](../.env.example)).
An entry no package names is skipped and named in the log and on the admin page; when no entry is known, every connection is refused.
Unset, the engines an administrator chose under Admin, Engines are in use ([Choosing the engines](#choosing-the-engines)).
Under `GOVERNANCE_SOURCE`, with browser storage and where nobody chose, every engine is in use.
An engine that is left out keeps its names and its state directory, and its connections answer 400 `ENGINE_NOT_IN_USE`.

A lock refused as a whole, the bundled one or the operator's, a directory that is set but missing among them, stops the boot with exit 1 and a line naming the lock and the rule, and no catalog is installed.

## Choosing the engines

Studio loads the packages of the engines in use and no others, so a server with few engines starts faster and takes less memory.
What decides is settled once at the start, by the first of these that holds:

1. `LIBREDB_ENABLED_PROVIDERS` names the engines in use.
2. Under `GOVERNANCE_SOURCE` every engine is in use, and the page saves nothing.
3. With browser storage (`STORAGE_PROVIDER` `local`) every engine is in use, since there is no store to keep a choice in.
4. The newest version of the provider set in the server store, where it holds a choice.
5. Otherwise every engine is in use: a store that existed before anybody chose, and a new one the next section leaves without a list.

An administrator makes the choice under Admin, Engines, without the provider installer and without network access.
Where nobody chose yet the page ticks the engines of the connections on the server, those of the samples and the packages of the operator's directory; connections kept in a browser are not counted, because the server does not know them.
A save takes effect when Studio restarts, and nothing in Studio restarts it.
Until then the page says what is in use and what the restart changes, and names each running copy that still uses an earlier choice, from the rows the copies write ([Installing from the admin screen](#installing-from-the-admin-screen)).
Connections of an engine that goes out of use stay saved and open again when it is back; the page names them, by the person who has them, before it saves, and asks as well where a list of connections could not be read.
A database of an engine not in use that discovery finds is not among the connections the page counts; the admin Overview lists it as skipped.
A person is shown as the store files their rows: with OIDC or OpenShift sign-in that is `sub:` and an identifier.

An administrator also adds an engine in New Connection, where the engines not in use are listed below the ones in use, and where a search, a pasted address or a saved connection of one leads.
It is saved at once, with every other engine of its package, as the next version and can be used after the restart; when that restart also takes engines out of use, the dialog first says which, and names the connections that stop, or their number where they are more than three.
Everybody else reads there that an administrator can add it.

A choice is a version of the provider set in the form `libredb.provider-set/2`, which says of each package whether it is in use:

```json
{
  "schema": "libredb.provider-set/2",
  "catalog": null,
  "packages": [],
  "choice": [
    { "package": "@libredb/provider-postgres", "inUse": true },
    { "package": "@libredb/provider-sqlite", "inUse": false }
  ]
}
```

`packages` and `catalog` are what the installer installs, as in the form without a choice, and a save keeps them.
A package the choice does not name is not in use when Studio ships it, since a later Studio brought it, and in use when it lies in the operator's directory, since the operator put it there.
A package it names that is not on the server is skipped; the page and the log name it, and a save keeps its entry.
An engine whose package was refused at the start cannot be changed on the page.
Each save is written only over the version the page was drawn from, so of two administrators the second is told who saved first.

Under Earlier choices the page lists the newest 20 versions that changed the engines in use, and goes back to one by writing it as a new version; the packages to install stay those of the newest version that can be read.
Before version 1 is every engine, also on a server that began with a list: going back to it is the way to have them all.

When the store does not answer, or its newest version cannot be read, every engine is in use and the log says why at error, so a failure never looks like a choice.
While the newest version cannot be read the page offers no ticks and the way back to every listed version that can.

A Studio of 2.9.0 or older does not understand a choice.
With the installer off it does not read the provider set, and every engine is in use.
With the installer on it refuses the version and serves the packages it ships, without the ones the installer would have fetched, until the newer Studio runs again.

### The engines a new server begins with

A server store that a start creates from nothing gets its first choice, version 1, from Studio: the packages [`distribution/first-engines.json`](../distribution/first-engines.json) lists and every package of the operator's directory are in use, and the other packages Studio ships are not.
The page shows it under Earlier choices with the author `LibreDB Studio`.
To use another engine, tick it under Admin, Engines, save and restart Studio; nothing is downloaded.
For every engine at once, go back to before version 1 there, or name the engines in `LIBREDB_ENABLED_PROVIDERS`.

A new store gets no list, so that every engine is in use:

- where `LIBREDB_ENABLED_PROVIDERS` or `GOVERNANCE_SOURCE` decides;
- where the operator brings connections: a seed file at `SEED_CONFIG_PATH` or at its default path, `SEED_DISCOVERY_PATH` or `SEED_KUBERNETES_DISCOVERY_PATH`, a named file counting also while it is missing;
- where the providers directories hold neither a listed package nor one of the operator's.

A store that exists is never given a list: not by an upgrade, not when one of these is removed later, and not where somebody created the tables by hand.
On such a server the other sections of Admin say that every engine is in use and lead to the choice, until somebody saves one or dismisses the line in that browser.
A server that moves from browser storage has a new store, so it begins with the list too ([STORAGE.md](STORAGE.md#moving-from-local-to-server-storage)).

## Claims and grants

A manifest's policy, MCP, connection, agent and SQL text members are claims: requests, never facts Studio believes as stated.
Each claim is granted as the more restrictive of the engine's request and Studio's grant row for it, and at its restrictive value where no row exists ([`claim-grants.ts`](../src/lib/db/claim-grants.ts)).
Where a grant comes from depends on the directory a package was admitted from:

- A bundled package's grants are each engine's `grants` member in its own manifest, LibreDB's review shipped with Studio ([`manifest-grants.ts`](../src/lib/provider-host/manifest-grants.ts)); a bundled lock holding a grant is refused.
- An operator package's grants are its lock entry's, written by `providers lock --grants <absolute file>` from a list of grant rows, each keyed by the package's name, version and digest and an engine.
  Its manifest's `grants` are never read, and boot logs a warning when a manifest states them.

So a grant serves only the artifact its lock entry pins.
A lock written without `--grants` grants nothing, and each claim an operator's grant loosens is logged at boot by package, engine and claim name.
Of a package that was not loaded, because it was refused or because none of its engines is in use, only the grant of how its connection fields are stored is in force, so only that claim is logged.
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

### From the npm registry, verified

The installer writes a new operator providers directory from a provider set, a JSON file that names what a deployment runs:

```json
{
  "schema": "libredb.provider-set/1",
  "catalog": { "version": "<catalog version>", "integrity": "sha512-..." },
  "packages": [{ "name": "@libredb/provider-<name>", "version": "<exact version>", "integrity": "sha512-..." }]
}
```

Packages are sorted by name, each name once; `"downgrade": true` on a package confirms a version below the one it replaces.
Run `npx @libredb/studio providers install --set <absolute file> --out <absolute directory>`, or the image's `libredb-studio providers install` with the same arguments, or `bun run providers:install --` with them in a checkout of Studio, where `LIBREDB_BUNDLED_PROVIDERS_DIR` must name a bundled providers directory.
The npm launcher and the image name their own bundled providers directory and refuse a `LIBREDB_BUNDLED_PROVIDERS_DIR` the caller set, exit 1.
`--grants <absolute file>` passes the operator's grants to the lock, read before anything is fetched, `--previous <absolute directory>` names the directory being replaced, and `--sigstore-trusted-root <absolute file>` replaces the pinned Sigstore trusted root with a newer one.
`--out` must not exist; the installer writes it whole or not at all.
`--owned-out` states that `--out` and its staging directories belong to this installer alone, such as an init container's emptyDir that no one else writes: an `--out` that exists and a staging directory an earlier run of that `--out` left are then removed before the run, each named on standard output, and the set is installed again.
Use it only for a directory no one else writes; without it, an existing `--out` and a leftover staging directory are refused.
Such a directory is made anew by every run that uses it, so its files are not flushed to their storage; without the flag each one is, before `--out` appears.

It reads only `@libredb/provider-*` packages from `https://registry.npmjs.org`, and accepts a version only when every check passes ([`verify.ts`](../src/lib/provider-install/verify.ts)):

- the tarball's sha512 is the set's integrity and the registry's;
- the registry's signature verifies with a pinned npm registry key;
- exactly one SLSA v1 provenance, verified against the pinned Sigstore trusted root, names the plugins repository's `release.yml` on `refs/heads/main` and the same digest;
- the registry names GitHub as the version's trusted publisher.

The catalog package, `@libredb/provider-catalog`, is checked the same way at the version the set pins and at the registry's newest, and every set package must have a row in the pinned catalog with the same integrity that neither catalog withdraws.
A pinned catalog older than the registry's newest is accepted; one whose sequence is above the newest is refused as a rollback.

Each package is then refused, by a named rule, when its own files state dependencies or lifecycle scripts, another contract than `0.1`, a native addon or a state directory, when a bundled package of another name serves one of its engine ids, when its tarball is over 8 MiB or unpacks past 32 MiB or holds anything but plain files and directories under `package/`, and when its version is below the one `--previous` holds without `"downgrade": true` ([`package-rules.ts`](../src/lib/provider-install/package-rules.ts)).
A package of the set whose name the bundled directory holds is part of this Studio, so Studio's own copy is used, at the version and with the grants it ships with.
The installer neither fetches nor judges the set's copy, prints one line naming the package, the version the set pins and the version Studio ships, which can be lower, and installs the other packages.
The set's digest still covers the whole set.
A row of the grants file for a package the bundled directory holds is not used, whether or not the set names the package, and is printed; a row for a package neither holds is refused (`install-lock`).
A set with nothing left to install succeeds without reading the registry and writes a directory whose lock holds no entry.

No package code runs until every check passed: the installer extracts the packages into a staging directory beside `--out`, writes its lock with each package as a `registry` entry and the integrity it verified, admits it in a throwaway child process with the server's own boot admission, and only then renames it to `--out`.
The child is killed after 30 seconds (`install-admission-timeout`), and a staging directory it changed in any way is refused (`install-admission-tampered`).
Without `--grants` the lock holds no grant, so each package runs with every claim at its restrictive value.

Exit codes: 0 written, printing the set's digest, `--out` and one line per package installed; 1 refused, every refusal printed as `<rule>: <package or path>: <reason>` and nothing written to `--out`; 2 a command line it cannot read, a report or `--keep` file that exists or whose parent is not a directory this user may write, one of the two at `--out`, inside it or at the path of the other, a set, trusted root or `--from` file it cannot read, a trusted root file that is not a Sigstore trusted root, or no bundled providers directory named; 3 a registry read failed, the URL named, with no retry and nothing written to `--out`, also when a pack was refused before.
Without a pack (below) a run that has a package to install needs the registry, so an image that installs at start then fails to start while the registry is unreachable; installing at image build time, or once into a volume, needs no registry at start.
Measured on 2026-12-14 under Node.js 24.24, with a bundled directory holding none of the set, the installer's peak resident memory was 152 MiB for 2 packages, 188 MiB for 10 and 248 MiB for 38, and its child admission's stayed below it in each run.

Set `LIBREDB_PROVIDERS_DIR` to `--out` and restart the server.

### Without the registry, from a pack

A pack is one file that holds what an install read from the registry, so the same set can be installed where the registry cannot be reached.
Write it on a machine that reaches the registry, then install from it on the other one:

```bash
npx @libredb/studio providers install --set /srv/set.json --out /srv/providers --keep /srv/pack.json
npx @libredb/studio providers install --set /srv/set.json --out /srv/providers --from /srv/pack.json --offline
```

A pack is JSON of the schema `libredb.provider-pack/1` ([`pack.ts`](../src/lib/provider-install/pack.ts)): `catalog`, the catalog package with its `version`, `integrity`, `archive` (the npm tarball in Base64) and `proof` (npm's attestations document of that version), and `packages`, each with its `name`, `version`, `integrity` and `archive`, sorted by name.
Its archives are 32 MiB together at most and the file 48 MiB; a set over that is refused as `install-pack-size`, and a file that is no pack as `install-pack`.
A pack that cannot be written is refused as `install-pack-write` with the error's code, such as `ENOSPC` for a full disk, and nothing of it is left.

Nothing in a pack is believed.
Its catalog is proven again, by its sha512 and its provenance, and a package is used only when the sha512 of its archive is the integrity the set pins; every rule above for a package's row, its withdrawal, its files, its contract, its engine ids, its version and its admission is then applied as to a fetched one.
A pack does not hold the registry's signature nor the trusted publisher the registry names, since both are in the package's document on the registry, so an install from a pack does not check these two.
Where no other source is asked, a withdrawal after the pack was written is not known.

`--from <absolute file>` reads a pack, and the registry for the rest:

- When the pack holds every package of the set and a proven catalog with a row of each, and that catalog is not older than the one the set pins, the run makes no request.
- Otherwise the registry's newest catalog is read too, the one with the higher sequence judges every package of the set, and only the packages the pack does not hold are fetched, each named on standard output.
- When the catalog is not proven, the run says why and reads the registry's catalogs as without a pack.

`--offline`, only beside `--from`, never asks the registry: a catalog that is not proven is refused as `install-pack-catalog`, and a package the pack does not hold as `install-not-kept`.
A pack's catalog older than the one the set pins is used, and one line names both versions, since a withdrawal in between is not known.

`--keep <absolute file>` writes a new pack of the newest proven catalog and every package that no rule refused, when something in it came from the registry; the file must not exist.
It is written before the child admission, and also when a registry read failed, with what was proven until then, so the next run with that file as `--from` asks for the rest alone.

`--registry-seconds <1 to 600>` bounds all registry reads of the run together; once they ran out, the run reports the failed read and its exit code is 3, as for any other.
The bound is on the reads: the process itself may end later, while a name lookup or a connection still hangs.

### Trying a set, and the reports

`--trial` runs every step above, the child admission and its tamper check included, into the staging directory and then removes it, so nothing is written to `--out`.
`--out` still names where the set would go and is checked as for an install, and `--owned-out` clears it as for an install.
Its exit codes are the install's, 0 meaning the set would be written.

`--report <absolute file>` writes one JSON report of the run, `libredb.provider-install-report/1`, for a trial or an install, written or refused, and for a registry failure or a stop of exit 2 once the command line was read and the report file was accepted.
It holds the set's digest, the pinned and newest catalog versions read, each package with its integrity, engines, unpacked size, native and state directory facts, the engines its lock grants nothing (every claim of each at its restrictive value) and its outcome, every refusal as `rule`, `subject` and `sentence`, and the run's start, length and child admission time ([`report.ts`](../src/lib/provider-install/report.ts) is the schema and its strict reader).
With `--from` and a proven catalog in the pack, `pinned` and `newest` both name the one catalog that judged the set, the pack's or the registry's newest, which need not be the one the set pins.
A package Studio ships has the outcome `bundled` and states `bundledVersion`, the version Studio ships, beside the version the set pins; no other outcome states that member.
The file must not exist and its parent must be a directory this user may write, checked before anything is fetched.
The report is written whole into a temporary file beside it and renamed into its place, where it replaces what came to stand there during the run; a report that cannot be written ends the run with the error.

The child admission imports the packages of the set alone.
A package Studio ships is verified and read there by its manifest, so it holds its name, engine ids, aliases, tab types and schemes against the set's packages as on a server, but one that cannot be imported shows only when a server starts.

`providers catalog --report <absolute file> [--sigstore-trusted-root <absolute file>]` fetches the registry's newest `@libredb/provider-catalog`, verifies it with the installer's four checks, and writes `libredb.provider-catalog-report/1`: each package version's catalog row, and whether this Studio could install it, and if not the rules that would refuse it (`install-bundled-name`, `install-bundled-engine`, `install-native`, `install-state-directory`, `install-withdrawn`, `install-contract`).
It runs on the same channels as `providers install` (`npx @libredb/studio providers catalog`, the image's `libredb-studio providers catalog`, `bun run providers:catalog --` in a checkout); exit 0 read, 1 the catalog refused, or read and its pack not written, 2 usage, 3 a registry read failed.
It takes `--from`, `--offline`, `--keep` and `--registry-seconds` as `providers install` does, reports the newer of the pack's proven catalog and the registry's, and writes a pack that holds the catalog alone.

Measured on 2027-01-02 under Node.js 24.24, three trials of each set with the built module (`dist/providers-install.mjs`) against catalog 1.73.0, first from the public registry and then from the pack a run with `--keep` wrote, with `--offline`, each run under `/usr/bin/time`, on 2 CPUs and with the process limited to 1 GiB of memory, by which Node.js sizes its heap; without a limit the ten packages peak at about 260 to 320 MiB.
The sets were one package (`postgres`), and the first 2 and 10 installable packages of Studio's own by name (`activemq` to `couchbase`); the bundled directory held every other package this Studio ships.
Peak memory is GNU time's maximum resident set size, the largest process of the run, its child admission included as a waited child; the admission time is the report's `admissionMs`.

| Packages | From | Peak resident memory (MiB) | Wall time (s) | Child admission (s) |
| --- | --- | --- | --- | --- |
| 1 | registry | 157, 153, 151 | 1.52, 1.53, 1.55 | 0.49, 0.49, 0.50 |
| 1 | pack | 144, 142, 145 | 0.69, 0.72, 0.72 | 0.50, 0.50, 0.50 |
| 2 | registry | 148, 156, 147 | 1.64, 1.74, 1.71 | 0.51, 0.50, 0.50 |
| 2 | pack | 144, 146, 150 | 0.72, 0.73, 0.72 | 0.52, 0.52, 0.51 |
| 10 | registry | 185, 177, 187 | 9.95, 3.99, 4.31 | 0.54, 0.54, 0.56 |
| 10 | pack | 166, 167, 166 | 1.19, 1.15, 1.20 | 0.54, 0.53, 0.55 |

The time from the registry is mostly the wait for its answers, which differs from run to run.

### Installing from the admin screen

`LIBREDB_PROVIDER_INSTALL=store` keeps the deployment's provider set in the server store, where the admin screen writes it, and installs it at every boot.
Unset, empty, `off`, `false` and `0` are off, where the set, if any, comes from values (the chart's `providers.install`, a derived image or a mounted directory); any other value stops the boot by name.
[`install-mode.ts`](../src/lib/provider-install/install-mode.ts) is the only reader of the switch and of the four variables read with it.

Store mode stops the boot, naming every problem at once, when the storage provider is not `sqlite`, `libredb` or `postgres`, when `GOVERNANCE_SOURCE` is set, when `LIBREDB_PROVIDERS_DIR` is set, when `LIBREDB_PROVIDER_INSTALL_DIR` is unset, not absolute, missing or not writable by the server, when `LIBREDB_PROVIDER_GRANTS_FILE` is set and is not an absolute path to a file, when the distribution ships no installer or its installer has no `providers-admit.mjs` beside it, and when the server has no bundled providers directory (`LIBREDB_BUNDLED_PROVIDERS_DIR`, which every launcher sets), since the installer checks a set against the bundled packages.
`LIBREDB_PROVIDER_INSTALLER` names the installer module, and only Studio's launchers set it: the images, `npx @libredb/studio` and `bun dev` and `bun start` in a checkout ([DISTRIBUTION.md](DISTRIBUTION.md#provider-installer)).
The desktop, Windows and Linux packages ship none, so store mode does not start there.
On Kubernetes the chart's `providers.screen` writes these variables and refuses the values store mode cannot work with ([HELM_CHART.md](HELM_CHART.md#17-provider-install-screen)).

After the host core and before admission, the server reads the newest version of the provider set from its store: with the installer on, and otherwise where neither `LIBREDB_ENABLED_PROVIDERS` nor `GOVERNANCE_SOURCE` is set.
In store mode it then installs that version afresh, at every boot, from the registry: every start of a replica in store mode whose set has a package to install needs the registry, or the mirror its proxy and CA variables lead to.
Each replica has its own directory, `LIBREDB_PROVIDER_INSTALL_DIR/<host name>/`, so replicas that share a volume never touch each other's, and a boot first removes everything in it, each entry named in the log.
No set an earlier boot left is adopted, even of the same digest: package code runs as the server's user in the installer's child admission and could have rewritten it, so only the directory this boot's installer wrote is trusted.
The installer is handed the packages of a version that holds a choice, without the choice, and no package to install starts no installer.
The installer runs as a child process, never imported, into `set-<digest>` with `--owned-out`, `--report` and `--grants` when a grants file is set.
The child gets its own environment: `PATH`, `NODE_EXTRA_CA_CERTS`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, their lowercase spellings and `NODE_USE_ENV_PROXY` when set, the server's bundled providers directory and a `TMPDIR`; never `JWT_SECRET`, the storage key or a database URL, since its child admission runs package code.
The set directory is adopted as the operator providers directory, and admission reads it as it reads any operator directory.

A package of the set that Studio itself ships, as after an upgrade to a release that bundles it, is served from the bundled directory, and the boot logs it at warn with the version the set pins and the one Studio ships.
The other packages are installed as before, and a set of such packages alone is served at its version with nothing installed.
No boot and no plan for another package takes it out of the stored set, since a replica of the older Studio still needs it during a rolling upgrade.
The screen names each one with both versions, says when Studio's is the older, and lists it with Remove.
Removing it takes no engine away, so its plan names no connection; keep it while a replica runs an older Studio, or if the deployment may go back to one.
The rollout still asks for a restart after that removal, because the page compares the digest of the set each replica booted with, and a removal changes it.
A desired set that names no package installs nothing, and the screen says so instead of asking for a restart to install it.

The pods of a fresh install can start before the store accepts connections, as they do beside the chart's bundled PostgreSQL, so the boot waits for the store before it gives up on it.
The start waits for the store for 35 seconds in all, a read that hangs included: attempts at 0, 1, 3, 7, 15, 23 and 31 seconds.
Each failed read is logged at warn with its attempt and error.
After that no saved choice is known, so every engine is in use unless `LIBREDB_ENABLED_PROVIDERS` names them, and with the installer on the failure is `install-store-unreadable`, naming the bound, the attempts and the last error.
A store that lacks a setting of its own, such as PostgreSQL without `STORAGE_POSTGRES_URL`, is not waited for.
A version that was read and cannot be understood is not asked for again.
The bound fits the chart's startup budget with the screen on, at least 180 seconds: the 35-second wait plus the installer's 120-second deadline is 155 seconds, which leaves 25 seconds for the rest of the server's boot.
The start does not wait for the replica's own report, and after a store that did not answer the first one is written 60 seconds later.

A boot that cannot install the desired set does not stop: it is the explicit state `install-failed`, logged at error with the failed digest and each rule and sentence, and the replica serves the bundled packages alone.
The rules are the installer's own, plus `install-timeout`, `install-report-missing`, `install-report-mismatch`, `install-store-unreadable`, the stored set's reader's (`set-digest` and the set rules) and `install-directory-refused` for an installed set whose lock admission refuses as a whole.
No boot retries; the next boot, or a revert from the screen, does.

Each replica writes a row to the store's `provider_replicas` behind its start and every 60 seconds, when the start asked the store: its host name, the version and digest it applied, `serving` or `install-failed` with the failure as JSON (`failedDigest`, `refusals` and `serving: "bundled"`), when it booted and when it was last seen.
Without the installer, a store that did not answer and a version that cannot be read are written as `install-failed` too.
A boot prunes the rows not seen for 24 hours.
A server that shuts down gracefully stops its timer, waits for a report still being written, and writes its row once more as `stopped`, keeping the set version and digest it ran, with no detail.
The rollout view still lists a stopped row and never counts it: a restart is required only while a replica seen in the last ten minutes, and not stopped, runs another digest than the desired one, and the restart cost counts the same replicas.
A replica killed without its shutdown (a lost node, `SIGKILL`, an out-of-memory kill) leaves its last row as it was, so it counts as running, and keeps "restart required" on, until it is ten minutes unseen.
Every copy on one store needs the same installer setting: one without the installer follows no set that holds packages alone, so beside copies with it the rollout would go on asking for a restart.

The child's heap is bounded at 256 MiB and its run at 120 seconds, killed with its process group past that, each more than twice the peak measured over the 38 installable packages of catalog 1.1.0.
A server that stops while the installer runs kills its process group too.
Measured on 2026-12-15 under Node.js 24.24 with the built module against the public registry, a bundled directory holding no package, three runs of each set under `/usr/bin/time -v` with the process limited to 1 GiB of memory, the heap sampled every 5 ms with `v8.getHeapStatistics()`:

| Packages | Heap used, peak (MiB) | Heap committed, peak (MiB) | Wall time (s) | Peak resident memory (MiB) |
| --- | --- | --- | --- | --- |
| 10 | 43.4, 61.8, 29.8 | 68.9, 92.0, 73.7 | 4.06, 3.87, 4.14 | 184, 193, 175 |
| 38 | 75.4, 70.8, 76.4 | 105.2, 104.9, 105.4 | 33.04, 17.20, 14.52 | 248, 248, 251 |

The heap bound covers the installer process alone; its child admission is a process of its own.

The admin screen's routes are listed in [API_DOCS.md](API_DOCS.md); off mode answers each with 409 and the reason the screen is read-only: `install-governance`, `install-local-storage` or `install-switch-off`.
The screen is the part Provider packages and Provider set of Admin, Engines: in off mode it names that reason and renders no install control; in store mode it shows the verified catalog to plan from, each plan's trial, claims, restart cost and removal warning before it is applied, the rollout per replica, polled every 30 seconds while the page is visible, and the set's history to revert from.
The catalog route runs the installer's `catalog` command as a child, as the boot runs `install`, and keeps a verified read for five minutes per replica; concurrent readers share one run.
Its report pins the catalog by version, sequence and integrity, and each row says whether this Studio could install it, with the installer's reasons where not.

A plan takes the desired set, changes one package, sorts it by name and pins it to the newest verified catalog, removals and reverts too.
A version below the desired one needs `confirmDowngrade`, and the plan marks that package `downgrade`.
Over a version that holds a choice the plan keeps it: an installed package is in use, a removed one loses its entry unless Studio ships it, and a plan that leaves no engine in use is refused as `choice-empty`.
The plans route then tries the set with `install --trial` in a child, in a scratch directory of the replica's own directory that is removed afterwards, with `--grants` when a grants file is set.
The trial's report states each passed package's lock digest and its verified manifest, so the route answers, for each ungranted engine, the claims its grant row would loosen, read as boot reads an operator grant, each with the package's value and the restrictive value Studio holds it at until then, and the grant row the operator would add, read as data by the SDK's manifest validator and never run.
A trial that ran to its end, passed or refused, is stored as a plan for 15 minutes; one that did not is answered and not stored.

The request waits for the trial: measured above at about 4 to 8 seconds for ten packages and up to 33 seconds for 38, within the child's 120 second deadline.
When the replica's catalog read is older than five minutes, the request first reads the catalog in a child of the same deadline, so a proxy in front of Studio must allow a request of up to four minutes.
One trial runs at a time per replica, and a second while it runs is answered 409 `trial-running`.
The trial's child adds its own memory beside the server, at most the peak resident memory measured above.
The catalog and plans routes answer 500 `installer-incomplete` before running a child when the installer or its admission module is gone since boot.
A trial that left no report is answered 502 `trial-no-report` with the installer's last 20 stderr lines, server paths named as the screen names them, and logged at error.
A client that stops waiting ends a running trial: the server aborts the request's signal when its client disconnects, measured on the standalone server, and the trial's child is killed with its process group, answered 409 `trial-cancelled` and not stored.
A trial that had already ended has stored its plan, which expires unapplied; the screen aborts only while the server has not answered, so a plan the server answered is shown.

Applying a plan writes the next set version only when the desired version is still the plan's base, so two admins never overwrite each other; a removal is applied only by `DELETE` with its plan.
Studio never restarts itself: the plan answers what the restart costs here, from facts the process holds.
Those are where `JWT_SECRET` and `ADMIN_PASSWORD` came from, `LIBREDB_DATA_PERSISTENCE` (`persistent`, `ephemeral`, or unset, shown as undeclared), OpenShift sign-in, the storage provider, a local agent ledger, the replicas seen in the last ten minutes and not stopped, the trial's install time, and the boot heap the added packages take against the container's limit from cgroup `memory.max`, shown as unknown where it cannot be read.
A removal plan also names the stored and seeded connections of the package's engines, by owner, id and name, except for a package Studio ships.
Each plan and each apply is a `provider_set` audit event naming its subject, never a report, a manifest or a connection.

### From an artifact you have

1. Put the package's built artifact in the operator's providers directory as `<name>/<version>/`, with its `package.json` and its manifest, `libredb-provider.json`, at its root.
2. Write the lock: `npx @libredb/studio providers lock --dir <absolute directory>`, adding `--grants <absolute file>` for the claims you grant and `--reserved-engines <absolute file>` for a reserved engine id you hand over ([Reserved engine ids](#reserved-engine-ids)).
3. Set `LIBREDB_PROVIDERS_DIR` to the directory and restart the server.
4. Read the boot log: each package is logged as admitted, with its engine ids, or refused, with its code and rule.

Write the lock again after any change in the directory; a package changed after its lock is refused at the next boot.
A package cannot replace an engine or a package name the bundled directory serves.
An engine id of a LibreDB package that is not there needs your row ([Reserved engine ids](#reserved-engine-ids)).

## Repository commands

- `bun run providers:pack` packs the provider package directories it is given into artifacts ([TOOLCHAIN.md](TOOLCHAIN.md#the-provider-pack-step-providerspack)).
- `bun run providers:lock -- --dir <absolute directory>` writes a lock, the same bytes as the shipped command.
- `bun run providers:install -- --set <absolute file> --out <absolute directory>` installs a provider set, as the shipped command does.
- `bun run providers:catalog -- --report <absolute file>` writes the catalog report, as the shipped command does.
- `bun run providers:key -- --dir <absolute artifact directory>` prints a package's grant keys.
