#!/usr/bin/env node
/**
 * npx launcher for LibreDB Studio (issue #110): `npx @libredb/studio`.
 *
 * The npm package ships the library build and this launcher, never the
 * server build. Instead this launcher downloads the standalone server
 * tarball for this platform from GitHub Releases (built by
 * .github/workflows/release-artifacts.yml), verifies it against the
 * SHA256SUMS release asset, caches it under ~/.libredb-studio/<version>/,
 * and spawns `node server.js` from the unpacked payload. The server keeps
 * its data (generated credentials, storage, samples) in
 * ~/.libredb-studio/data, outside every version's cache, unless
 * STORAGE_SQLITE_PATH says otherwise (storagePathEnv). Missing secrets
 * are handled by the server's zero-config bootstrap (issue #109), which
 * generates and prints admin credentials on first run.
 *
 * ESM in a .js file: bin/package.json sets "type": "module" for this
 * directory only - the root package.json must stay typeless because the
 * library dist ships CJS .js files consumed via require().
 *
 * The `#!/usr/bin/env node` shebang above keeps `bunx @libredb/studio` on
 * Node: `bunx` honours it and spawns a real node process, and the server
 * below is then started with `process.execPath`, so it inherits that node,
 * the runtime the release image runs (`CMD ["node", "server.js"]` in the
 * Dockerfile). Drop the shebang and a bunx user gets Bun instead.
 * `assessNodeRuntime` cannot tell, because Bun reports a
 * `process.versions.node` well above the floor - 26.3.0 on Bun 1.4.0, and
 * 26.12.1 measured on Bun 1.5.0. That path used to segfault while
 * `better-sqlite3`, the STORAGE_PROVIDER=sqlite backend, was a NAN addon
 * (oven-sh/bun#4290); since v13 it is a Node-API addon, and the standalone
 * server signs in and stores to SQLite under Bun 1.4.2. Only `bunx --bun`
 * reaches that path, and that is the caller asking. The server then runs
 * on Bun, so this launcher adds no NEXT_MANUAL_SIG_HANDLE and passes on
 * the one the operator set (docs/DISTRIBUTION.md, "Stopping the server").
 *
 * Three subcommands run before all of that. `providers lock --dir <absolute
 * directory> [--grants <absolute file>] [--reserved-engines <absolute
 * file>]` writes the lock of a providers directory, with an operator's
 * grants and the reserved engine ids handed over when given
 * (docs/DISTRIBUTION.md, "Locking a providers directory"). It imports the lock command's module,
 * dist/providers-lock.mjs, which `build:lib` builds into the package
 * (scripts/build-lock-module.mjs), and runs its `main`, so it needs no
 * download, cache or payload and never starts a server. `providers install
 * --set <absolute file> --out <absolute directory> ...` installs a provider
 * set from the npm registry into a new providers directory
 * (docs/PROVIDER_HOST.md, "Installing a package"): it imports the installer's
 * module, dist/providers-install.mjs (scripts/build-install-module.mjs), and
 * runs its `main` with LIBREDB_BUNDLED_PROVIDERS_DIR set to the package's own
 * dist/providers, the bundled packages the installed ones are checked
 * against; a value the caller set is refused, as for the server. `providers
 * catalog --report <absolute file>` writes a report of the registry's newest
 * verified provider catalog, each row installable here or not, through the
 * installer module's `catalog`, with the bundled directory set the same way.
 * Any other `providers` command prints the lock module's usage, which lists
 * all three, and exits 2. The rest of the arguments go to `parseLauncherArgs` unchanged.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  artifactName,
  assessNodeRuntime,
  assessProvenance,
  BUNDLED_PROVIDERS_REFUSAL,
  BUNDLED_PROVIDERS_VARIABLE,
  PROVIDER_INSTALLER_REFUSAL,
  PROVIDER_INSTALLER_VARIABLE,
  providerInstallerEnv,
  bundledProvidersEnv,
  extractArchive,
  DEFAULT_PORT,
  launchDirectoryEnv,
  startupUrl,
  LauncherUsageError,
  LOOPBACK_PLAINTEXT_FLAG,
  loopbackPlaintextEnv,
  MALLOC_TUNABLES_VARIABLE,
  MANUAL_SIGNAL_HANDLING_VARIABLE,
  mallocTunablesEnv,
  manualSignalHandlingEnv,
  mcpDefaultUrlEnv,
  parseLauncherArgs,
  parseSha256Sums,
  PROVENANCE_REPO,
  PROVENANCE_SIGNER_WORKFLOW,
  releaseDownloadUrl,
  resolveBindAddress,
  resolveCacheDir,
  resolveLedgerDir,
  resolvePathVariables,
  sha256File,
  STORAGE_PATH_VARIABLE,
  storagePathEnv,
  adminFileAccessEnv,
  storageProviderEnv,
  youngGenerationEnv,
} from "./lib/launcher-utils.mjs";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const USAGE = `LibreDB Studio ${pkg.version} launcher

Usage: npx @libredb/studio [options]
       npx @libredb/studio providers lock --dir <absolute directory> [--grants <absolute file>] [--reserved-engines <absolute file>]
       npx @libredb/studio providers install --set <absolute file> --out <absolute directory> [...]
       npx @libredb/studio providers catalog --report <absolute file>

Starts the LibreDB Studio standalone server. On first run the launcher
downloads the release archive for this platform (tar.gz; zip on Windows)
from GitHub Releases, verifies its SHA256 checksum, and caches it in
~/.libredb-studio/${pkg.version}/. Later runs start straight from the cache.

When the GitHub CLI (gh) is installed and authenticated, the launcher also
verifies the archive's signed build provenance. Missing gh, no login or no
network only prints a warning; an archive whose provenance is actively
rejected stops the launcher (override: LIBREDB_STUDIO_SKIP_PROVENANCE=1).

Options:
  --port <n>        Port to listen on (default: $PORT or ${DEFAULT_PORT})
  --host <addr>     Address to bind (default: 127.0.0.1). --host wins, then
                    $LIBREDB_BIND; $HOSTNAME counts only when it differs from
                    this machine's own name, so a value inherited from a shell
                    or injected by a container runtime is ignored; use
                    --host 0.0.0.0 to expose on the network
  --archive <path>  Start from a local standalone archive instead of
                    downloading (env: LIBREDB_STUDIO_ARCHIVE). WARNING:
                    local archives skip checksum verification unless
                    --archive-sha256 is given - only use archives you
                    built or obtained from a trusted source.
  --archive-sha256 <hex>
                    Expected sha256 of the --archive file; mismatch
                    refuses to start
  --verify-cache    Re-verify the cached tarball checksum and re-extract
                    the payload before starting
  --help, -h        Show this help

Commands:
  providers lock --dir <absolute directory> [--grants <absolute file>]
                    [--reserved-engines <absolute file>]
                    Write the lock of a providers directory,
                    providers.lock.json, and exit; --grants writes the
                    grants a file of grant register package rows holds
                    into its packages' entries, and --reserved-engines
                    hands engine ids reserved for LibreDB packages to the
                    packages a file of rows names. It downloads nothing,
                    reads no cache and starts no server.
  providers install --set <absolute file> --out <absolute directory>
                    [--grants <absolute file>] [--previous <absolute directory>]
                    [--sigstore-trusted-root <absolute file>] [--owned-out]
                    Fetch the provider set's packages from the npm registry,
                    verify each, and write them with their lock into the new
                    directory --out, or write nothing to --out. It starts no
                    server.
                    --owned-out removes an earlier run's --out and staging
                    leftovers first, for a directory no one else writes.
                    [--trial] [--report <absolute file>]: --trial runs every
                    step into a staging directory and removes it, writing
                    nothing to --out; --report writes a JSON report of the
                    run.
                    [--from <absolute file>] [--offline]
                    [--keep <absolute file>] [--registry-seconds <seconds>]:
                    --keep writes a pack file of what it read from the
                    registry, --from takes what such a file holds before it
                    asks the registry, --offline never asks it, and
                    --registry-seconds bounds all its reads together: the
                    run reports when they are over, and the process may end
                    later while a name lookup or a connection still hangs.
  providers catalog --report <absolute file>
                    [--sigstore-trusted-root <absolute file>]
                    Fetch and verify the registry's newest provider catalog
                    and write a JSON report of its rows, each installable
                    here or not with the rule that refuses it. --from,
                    --offline, --keep and --registry-seconds as above; the
                    pack it writes holds the catalog alone.

The server binds to 127.0.0.1 by default; exposing it on the network is an
explicit opt-in (--host, LIBREDB_BIND, or a HOSTNAME that differs from this
machine's own name). All environment variables are forwarded to the server
(PORT, HOSTNAME, JWT_SECRET, ADMIN_PASSWORD, STORAGE_PROVIDER,
STORAGE_SQLITE_PATH, ...). A relative path in a path variable such as
SEED_CONFIG_PATH resolves against the directory the command is run from.
When JWT_SECRET or ADMIN_PASSWORD are not set, the server generates them on
first run and prints the admin credentials once.

The server keeps its data (the generated credentials, the storage database
and the sample databases) in ~/.libredb-studio/data unless STORAGE_SQLITE_PATH
names another storage file, outside every version's cache, so an upgrade
starts on the same data.

Connections, saved queries, accounts and settings are kept in that storage
database, or with STORAGE_PROVIDER=libredb in a LibreDB database file beside
it. STORAGE_PROVIDER=local keeps the connections and queries in the browser
instead.

An administrator's SQL can open any file you can, as on your own machine.
LIBREDB_ADMIN_FILE_ACCESS=database keeps it to the connection's own database,
which suits a server other people sign in to.

The AI agent appears once a model is set, on Admin, Settings or with
LLM_API_KEY and the other LLM_* variables, the only way with
STORAGE_PROVIDER=local. Its run history is kept in ~/.libredb-studio/workflow-data unless
WORKFLOW_LOCAL_DATA_DIR says otherwise. Set LIBREDB_AGENT_ENABLED=false to
configure AI and have no agent.`;

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(message);
  process.exit(1);
}

const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_ATTEMPTS = 3;

/** A download failure that a retry cannot change (definitive HTTP answers). */
class NoRetryError extends Error {}

/**
 * Download a release asset to a local file (atomic: .partial then rename).
 * Node's global fetch follows the GitHub -> CDN redirect automatically.
 * An idle watchdog aborts the request when no data arrives for
 * DOWNLOAD_IDLE_TIMEOUT_MS, so a hung connection never blocks forever while
 * slow-but-alive links stay unaffected.
 *
 * @param {string} url
 * @param {string} destination
 */
async function downloadOnce(url, destination) {
  const controller = new AbortController();
  /** @type {NodeJS.Timeout | undefined} */
  let idleTimer;
  const armIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => controller.abort(new Error(`no data received for ${DOWNLOAD_IDLE_TIMEOUT_MS / 1000}s`)),
      DOWNLOAD_IDLE_TIMEOUT_MS,
    );
  };
  armIdleTimer();
  try {
    const response = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (response.status === 404) {
      throw new NoRetryError(
        [
          `Release ${pkg.version} has no standalone server artifacts yet (HTTP 404 for ${url}).`,
          "Standalone tarballs are attached to GitHub releases by CI and do not exist for older versions.",
          "Options:",
          "  - run a newer release:  npx @libredb/studio@latest",
          "  - use a locally built tarball:  npx @libredb/studio --archive <path>",
          "    (build one with scripts/build-standalone-payload.sh from the repository)",
        ].join("\n"),
      );
    }
    if (!response.ok || !response.body) {
      const message = `Download failed with HTTP ${response.status} for ${url}`;
      // Other 4xx answers are definitive; 5xx and truncated bodies may recover.
      if (response.status >= 400 && response.status < 500) throw new NoRetryError(message);
      throw new Error(message);
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const partial = `${destination}.partial`;
    try {
      const body = Readable.fromWeb(response.body);
      body.on("data", armIdleTimer);
      await pipeline(body, fs.createWriteStream(partial));
      fs.renameSync(partial, destination);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  } finally {
    clearTimeout(idleTimer);
  }
}

/**
 * downloadOnce with bounded retries and linear backoff for transient
 * failures (network errors, idle timeouts, 5xx). Definitive answers
 * (404 guidance, other 4xx) fail immediately.
 *
 * @param {string} url
 * @param {string} destination
 */
async function download(url, destination) {
  for (let attempt = 1; ; attempt++) {
    try {
      console.log(attempt === 1 ? `Downloading ${url}` : `Retrying download (${attempt}/${DOWNLOAD_ATTEMPTS}): ${url}`);
      // oxlint-disable-next-line no-await-in-loop -- retries are sequential by design
      await downloadOnce(url, destination);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof NoRetryError || attempt >= DOWNLOAD_ATTEMPTS) fail(message);
      const delaySeconds = attempt * 2;
      console.warn(`Download failed (${message}); retrying in ${delaySeconds}s`);
      // oxlint-disable-next-line no-await-in-loop -- backoff between sequential attempts
      await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
    }
  }
}

/**
 * Unpack a payload archive into payloadDir (atomic: staging dir then rename).
 * `tar` exists on all supported platforms: GNU/bsd tar on linux and darwin,
 * the System32 bsdtar on win32 (which also reads the flat win32 .zip -
 * see extractionCommand in lib/launcher-utils.mjs, issue #114). Tarballs
 * are packed under a top-level libredb-studio-<version>/ root (issue #133),
 * which extractArchive strips. Nothing in the payload is kept across the
 * swap: the server keeps its data outside every version's cache (see
 * storagePathEnv in lib/launcher-utils.mjs).
 *
 * @param {string} archivePath
 * @param {string} payloadDir
 */
function extract(archivePath, payloadDir) {
  console.log(`Unpacking into ${payloadDir}`);
  const staging = `${payloadDir}.extracting`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  const { status, error } = extractArchive(archivePath, staging);
  if (error) fail(`Could not run tar: ${error.message}`);
  if (status !== 0) fail(`tar exited with code ${status} while unpacking ${archivePath}`);
  fs.rmSync(payloadDir, { recursive: true, force: true });
  fs.renameSync(staging, payloadDir);
}

/**
 * Ensure the release payload is downloaded, checksum-verified, and unpacked.
 *
 * @param {string} cacheDir
 * @param {string} payloadDir
 */
async function preparePayload(cacheDir, payloadDir) {
  const name = artifactName(pkg.version, process.platform, process.arch);
  const tarballPath = path.join(cacheDir, name);
  const sumsPath = path.join(cacheDir, "SHA256SUMS");
  fs.mkdirSync(cacheDir, { recursive: true });

  if (fs.existsSync(tarballPath)) console.log(`Using cached download ${tarballPath}`);
  else await download(releaseDownloadUrl(pkg.version, name), tarballPath);
  if (!fs.existsSync(sumsPath)) await download(releaseDownloadUrl(pkg.version, "SHA256SUMS"), sumsPath);

  const sums = parseSha256Sums(fs.readFileSync(sumsPath, "utf8"));
  const expected = sums.get(name);
  if (!expected) {
    fail(`SHA256SUMS of release ${pkg.version} has no entry for ${name} - refusing to unpack an unverifiable archive`);
  }
  const actual = await sha256File(tarballPath);
  if (actual !== expected) {
    fs.rmSync(tarballPath, { force: true });
    fail(
      `SHA256 mismatch for ${name}: expected ${expected}, got ${actual}. ` +
        "The corrupted download was deleted - run the command again.",
    );
  }
  // Log-line contract: "Checksum verified" is asserted verbatim by the
  // post-release npx-engine-smoke workflow - keep the wording stable.
  console.log("Checksum verified");
  verifyProvenance(tarballPath, name);
  extract(tarballPath, payloadDir);
}

/** How long the launcher waits for gh before giving up and warning. */
const PROVENANCE_TIMEOUT_MS = 15_000;

/**
 * Check the downloaded archive's SLSA attestation with the GitHub CLI, then
 * apply the launcher's tri-state policy (issue #123, step 3).
 *
 * Runs only where preparePayload runs: on a fresh download and on
 * --verify-cache, never on a cache hit and never for --archive (a local
 * archive was never claimed to come from a release).
 *
 * gh is optional - the package's contract is zero dependencies - so anything
 * that merely prevents verification (no gh, not logged in, no network) warns
 * and continues. Only a definite negative refuses to start; assessProvenance
 * owns that distinction and is where the reasoning lives.
 *
 * @param {string} archivePath
 * @param {string} name
 */
function verifyProvenance(archivePath, name) {
  if (process.env.LIBREDB_STUDIO_SKIP_PROVENANCE) {
    console.warn("Provenance verification skipped (LIBREDB_STUDIO_SKIP_PROVENANCE is set)");
    return;
  }
  const run = spawnSync(
    "gh",
    // prettier-ignore
    ["attestation", "verify", archivePath, "--repo", PROVENANCE_REPO, "--signer-workflow", PROVENANCE_SIGNER_WORKFLOW],
    { encoding: "utf8", timeout: PROVENANCE_TIMEOUT_MS },
  );
  const { action, message } = assessProvenance({
    spawnError: run.error ?? null,
    exitCode: run.status,
    stderr: run.stderr ?? "",
    version: pkg.version,
    artifactName: name,
  });
  if (action === "fail") fail(message);
  if (action === "warn") console.warn(message);
  else console.log(message);
}

/**
 * Spawn `node server.js` from the payload, forwarding the full environment.
 * Local-first: the server binds to loopback unless `--host`, `LIBREDB_BIND` or a
 * `HOSTNAME` that differs from this machine's own name says otherwise
 * (resolveBindAddress owns that rule and the reasoning - issue #813; the
 * standalone Next server would otherwise default to 0.0.0.0).
 *
 * SIGINT and SIGTERM are forwarded to the server from the moment it exists, and
 * this process exits with the server's exit code, or 1 when a signal ended it.
 * The forwarding is installed right before the spawn, in the same synchronous
 * step, and Node.js and Bun run a signal listener only from their event loop,
 * so a signal that reaches this process while the spawn runs is held and
 * forwarded as soon as the server exists. One that reaches it earlier, while
 * it downloads, verifies or unpacks the payload, takes its default action and
 * ends this process, which has started no server to forward it to.
 *
 * @param {string} payloadDir
 * @param {number | null} port
 * @param {string | null} host
 */
function startServer(payloadDir, port, host) {
  // The server runs with its cwd in the payload cache, so a relative path the operator set is
  // resolved here, against the directory the command was run from.
  const env = resolvePathVariables(process.env, process.cwd());
  if (port !== null) env.PORT = String(port);
  env.HOSTNAME = resolveBindAddress({
    host,
    libredbBind: process.env.LIBREDB_BIND,
    hostnameEnv: process.env.HOSTNAME,
    systemHostname: os.hostname(),
  });
  if (!env.NODE_ENV) env.NODE_ENV = "production";
  // kubectl proxy (plain HTTP to this machine) is offered only by a server no other machine can reach.
  Object.assign(env, loopbackPlaintextEnv(env.HOSTNAME, env[LOOPBACK_PLAINTEXT_FLAG]));
  // The agent's run history (#331 T5). The server is spawned with cwd set to the
  // payload directory, so the workflow SDK's cwd-relative default would put the
  // ledger inside a cache that re-extraction does not preserve — and the agent
  // would report itself unavailable the moment that cache is read-only. A
  // per-user directory keeps one history across folders and upgrades; an operator
  // who sets the variable keeps whatever they set.
  if (!env.WORKFLOW_LOCAL_DATA_DIR) env.WORKFLOW_LOCAL_DATA_DIR = resolveLedgerDir(os.homedir());
  // The server's data directory is the directory of its storage file, and its own default, ./data, would resolve
  // inside this version's payload, which the next version does not read. So an operator who set no
  // STORAGE_SQLITE_PATH, or an empty one, gets the storage file in the per-user data directory (storagePathEnv),
  // the rule every other launcher follows with its own channel's directory; presence is read from process.env, which
  // ignores letter case on Windows, and an operator's value is passed on as resolvePathVariables left it.
  Object.assign(env, storagePathEnv(os.homedir(), process.env[STORAGE_PATH_VARIABLE]));
  // The server's store is that file unless the operator chose another storage (storageProviderEnv), read as above.
  Object.assign(env, storageProviderEnv(process.env.STORAGE_PROVIDER));
  Object.assign(env, adminFileAccessEnv(process.env.LIBREDB_ADMIN_FILE_ACCESS));
  // The payload's bundled providers directory (docs/DISTRIBUTION.md, "Bundled providers directory"), always: main
  // refused a value the caller set before any payload step.
  Object.assign(env, bundledProvidersEnv(payloadDir));
  // The installer module this package ships (dist/providers-install.mjs), always: main refused a value the caller set.
  Object.assign(env, providerInstallerEnv(fs.realpathSync(new URL("..", import.meta.url))));
  // The directory the command was run from, always: the server resolves a relative value of a variable a provider
  // package's manifest declares as a path against it, as resolvePathVariables above does for Studio's own.
  Object.assign(env, launchDirectoryEnv(process.cwd()));
  // Studio's shutdown handler ends the server on SIGTERM and SIGINT where it runs on Node.js, this launcher's
  // own runtime (docs/DISTRIBUTION.md, "Stopping the server"); presence is read from process.env, as above.
  Object.assign(env, manualSignalHandlingEnv(process.versions, process.env[MANUAL_SIGNAL_HANDLING_VARIABLE]));
  // glibc's mmap threshold stays fixed in the server on Linux, which keeps its idle memory low and steady
  // (mallocTunablesEnv); an operator's GLIBC_TUNABLES, read from process.env as above, is passed on as given.
  Object.assign(env, mallocTunablesEnv(process.platform, process.env[MALLOC_TUNABLES_VARIABLE]));
  // V8's young generation stays at 8 MB semi-spaces in the server (youngGenerationEnv); an operator's NODE_OPTIONS,
  // read from process.env as above, follows the flag, so their own options are kept and their own value wins.
  Object.assign(env, youngGenerationEnv(process.env.NODE_OPTIONS));
  // The MCP address of this start (#246), derived from the address and port the server is about to take, always. The
  // server uses it while LIBREDB_MCP_URL is not set, and an operator sets that one for another address, such as a public
  // one behind a reverse proxy.
  Object.assign(env, mcpDefaultUrlEnv(env.HOSTNAME, env.PORT));
  // Log-line contract: npx-engine-smoke.yml parses the resolved version from
  // "Starting LibreDB Studio <version> " - keep the prefix stable.
  console.log(`Starting LibreDB Studio ${pkg.version} on ${startupUrl(env.HOSTNAME, env.PORT)}`);
  // Installed before the spawn, so no signal falls between the server existing and its forwarding; the
  // listener cannot run before `child` is set, since Node.js and Bun run it only from the event loop, after
  // this synchronous step.
  for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
    process.on(signal, () => child.kill(signal));
  }
  const child = spawn(process.execPath, ["server.js"], { cwd: payloadDir, env, stdio: "inherit" });
  child.on("error", (error) => fail(`Could not start server.js: ${error.message}`));
  child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
}

/**
 * Runs `providers <argv>`: `lock` runs the lock command's `main` with the rest of
 * the arguments and exits with its code; `install` runs the installer's `main`
 * the same way, and `catalog` its `catalog`, each with the package's
 * dist/providers as the bundled providers directory; anything else prints the
 * lock module's usage, exit 2. The exit
 * code is set, not forced with process.exit, so a piped stdout is written out
 * before the process ends.
 * @param {string[]} argv the arguments after `providers`
 */
async function providersCommand(argv) {
  // The package's runtime floor holds for the subcommand too; this is not a
  // download, cache or payload step.
  const runtime = assessNodeRuntime(process.versions.node);
  if (runtime.action === "fail") fail(runtime.message);
  if (argv[0] === "install" || argv[0] === "catalog") {
    // Only Studio names its bundled providers directory, here the package's own, which the library build placed.
    if (process.env[BUNDLED_PROVIDERS_VARIABLE] !== undefined) fail(BUNDLED_PROVIDERS_REFUSAL);
    const installCommand = await import("../dist/providers-install.mjs");
    process.env[BUNDLED_PROVIDERS_VARIABLE] = path.join(
      fs.realpathSync(new URL("..", import.meta.url)),
      "dist",
      "providers",
    );
    const command = argv[0] === "install" ? installCommand.main : installCommand.catalog;
    process.exitCode = await command(argv.slice(1));
    return;
  }
  const lockCommand = await import("../dist/providers-lock.mjs");
  if (argv[0] === "lock") {
    process.exitCode = lockCommand.main(argv.slice(1));
    return;
  }
  console.error(lockCommand.USAGE);
  process.exitCode = 2;
}

async function main() {
  if (process.argv[2] === "providers") {
    await providersCommand(process.argv.slice(3));
    return;
  }

  let args;
  try {
    args = parseLauncherArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof LauncherUsageError) {
      console.error(`${error.message}\n`);
      fail(USAGE);
    }
    throw error;
  }

  if (args.help) {
    console.log(USAGE);
    return;
  }

  // Refuse runtimes the payload cannot run on, up front, before any download
  // happens (see assessNodeRuntime). There are no degraded tiers above the
  // floor - the payload's one native module is ABI-independent.
  const runtime = assessNodeRuntime(process.versions.node);
  if (runtime.action === "fail") fail(runtime.message);

  // Only Studio sets the bundled providers directory: a value the caller set, the empty one included, is refused
  // here, before any archive, cache or download step (docs/DISTRIBUTION.md, "Bundled providers directory").
  // Presence is read from process.env, which is case-insensitive on Windows. The `providers lock` subcommand above
  // starts no server and is not refused.
  if (process.env[BUNDLED_PROVIDERS_VARIABLE] !== undefined) fail(BUNDLED_PROVIDERS_REFUSAL);
  // The same for the provider installer the server runs in provider install store mode (docs/DISTRIBUTION.md,
  // "Provider installer"): only this launcher names it.
  if (process.env[PROVIDER_INSTALLER_VARIABLE] !== undefined) fail(PROVIDER_INSTALLER_REFUSAL);

  const cacheDir = resolveCacheDir(pkg.version, os.homedir());
  const archive = args.archive || process.env.LIBREDB_STUDIO_ARCHIVE || null;
  let payloadDir;
  if (archive) {
    const archivePath = path.resolve(archive);
    if (!fs.existsSync(archivePath)) fail(`Archive not found: ${archivePath}`);
    // Local archives bypass download and, unless --archive-sha256 pins a
    // digest, checksum verification too; they are re-extracted on every run
    // so a rebuilt tarball always takes effect.
    if (args.archiveSha256) {
      const actual = await sha256File(archivePath);
      if (actual !== args.archiveSha256) {
        fail(`SHA256 mismatch for ${archivePath}: expected ${args.archiveSha256}, got ${actual}`);
      }
      console.log(`Using local archive ${archivePath} (checksum verified)`);
    } else {
      console.log(`Using local archive ${archivePath} (checksum verification skipped)`);
    }
    payloadDir = path.join(cacheDir, "payload-local");
    extract(archivePath, payloadDir);
  } else {
    if (args.archiveSha256) fail("--archive-sha256 requires --archive");
    payloadDir = path.join(cacheDir, "payload");
    if (!args.verifyCache && fs.existsSync(path.join(payloadDir, "server.js"))) {
      console.log(`Using cached payload ${payloadDir} (re-check it anytime with --verify-cache)`);
    } else {
      // --verify-cache re-runs the full prepare flow: the cached tarball is
      // re-hashed against the cached SHA256SUMS and the payload re-extracted.
      await preparePayload(cacheDir, payloadDir);
    }
  }

  if (!fs.existsSync(path.join(payloadDir, "server.js"))) {
    fail(`Payload in ${payloadDir} has no server.js - not a LibreDB Studio standalone archive`);
  }
  startServer(payloadDir, args.port, args.host);
}

main().catch((error) => {
  fail(`LibreDB Studio launcher failed: ${error instanceof Error ? error.message : String(error)}`);
});
