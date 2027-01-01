/**
 * Pure helpers for the npx launcher (bin/studio.js, issue #110).
 *
 * Zero runtime dependencies, Node builtins only, and no network access:
 * everything here is unit tested in tests/unit/launcher-utils.test.ts.
 * The CLI entry stays thin and composes these helpers.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import * as path from "node:path";

export const DEFAULT_PORT = "3000";

/**
 * Format a local startup link without changing the server's bind address.
 * @param {string | null | undefined} hostname
 * @param {string | number | null | undefined} port
 * @returns {string}
 */
export function startupUrl(hostname, port) {
  let host = hostname || "127.0.0.1";
  if (host === "0.0.0.0") host = "127.0.0.1";
  else if (host === "::" || host === "[::]") host = "[::1]";
  else if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  return `http://${host}:${port || DEFAULT_PORT}`;
}

/**
 * The canonical MCP address the server uses when the operator set none (#246): the startup URL of
 * the address and port the server binds, plus /api/mcp. Every MCP token is then bound to it, so a
 * changed --host or --port invalidates the tokens minted before. A prebuilt payload cannot be
 * relocated under a basePath at runtime, so none is added.
 *
 * @param {string | null | undefined} hostname
 * @param {string | number | null | undefined} port
 * @returns {string}
 */
export function mcpUrlFor(hostname, port) {
  return `${startupUrl(hostname, port)}/api/mcp`;
}

/**
 * The variable that states the MCP address of this start (src/lib/settings/values.ts reads it). It is a copy of
 * `MCP_DEFAULT_URL_ENV` in that module, which tests/unit/launcher-utils.test.ts holds equal to this one.
 */
export const MCP_DEFAULT_URL_VARIABLE = "LIBREDB_MCP_DEFAULT_URL";

/**
 * The MCP address the launcher hands the server: that of the host and port the server binds, always, over any value
 * the caller set, since it states a fact about this start. It has a variable of its own, so LIBREDB_MCP_URL holds only
 * what the operator set, and the server uses the launcher's address while that one is not set. Pure.
 *
 * @param {string | null | undefined} hostname
 * @param {string | number | null | undefined} port
 * @returns {Record<string, string>}
 */
export function mcpDefaultUrlEnv(hostname, port) {
  return { [MCP_DEFAULT_URL_VARIABLE]: mcpUrlFor(hostname, port) };
}

/**
 * The environment variables the server reads as a filesystem path. The launcher spawns server.js
 * with its cwd in the payload cache, so a relative value would resolve against
 * ~/.libredb-studio/<version>/payload instead of the directory the operator ran the command from:
 * SEED_CONFIG_PATH=./seed-connections.yaml used to skip the seed connections as "not found".
 * Each entry was checked where it is read:
 *
 * - SEED_CONFIG_PATH: src/lib/seed/sources/file.ts
 * - SEED_DISCOVERY_PATH: src/lib/seed/discovery-loader.ts
 * - STORAGE_SQLITE_PATH, STORAGE_LIBREDB_PATH: src/lib/data-dir.ts, which the storage providers read them through
 * - every built-in sample's path override, `<ENGINE>_EMBEDDED_SAMPLE_PATH`: src/lib/seed/samples.ts, classified by
 *   SAMPLE_PATH_VARIABLE_FORM rather than listed here
 * - VAULT_K8S_TOKEN_PATH: src/lib/seed/vault-client.ts
 * - WORKFLOW_LOCAL_DATA_DIR, AGENT_MODEL_TUNING_PATH: src/lib/agent/config.ts
 * - NODE_EXTRA_CA_CERTS: read by Node itself when server.js starts, and by src/lib/db/trust-material.ts, which the boot
 *   check src/lib/config/ca-bundle-preflight.ts runs and which keeps its CA certificates for a provider whose TLS
 *   library does not read Node's trust store (docs/OIDC.md)
 * - GOVERNANCE_PRIVATE_KEYS_FILE: src/lib/governance/keyring.ts, read only under governance
 * - KUBERNETES_ACCESS_REVIEW_TOKEN_PATH, KUBERNETES_ACCESS_REVIEW_CA_PATH: src/lib/kubernetes-access/config.ts, read
 *   only with the Kubernetes access review on
 * - SEED_KUBERNETES_DISCOVERY_PATH: src/lib/seed/kubernetes-discovery-loader.ts
 * - OPENSHIFT_OAUTH_TOKEN_FILE, OPENSHIFT_API_CA_FILE: src/lib/openshift-auth/config.ts, read only in openshift sign-in
 * - LIBREDB_PROVIDERS_DIR: src/lib/provider-host/providers-dir.ts, read once at boot
 * - LIBREDB_PROVIDER_INSTALL_DIR, LIBREDB_PROVIDER_GRANTS_FILE: src/lib/provider-install/install-mode.ts, read at boot
 *   only in provider install store mode, whose preflight refuses a relative value the launcher did not resolve
 * - MASKING_POLICY_PATH: src/lib/masking-policy-config.ts, read at boot for display masking policy file loading
 *
 * A variable only a provider package reads is not listed: its manifest declares it as a path (`runtime.env[].path`),
 * and the server resolves a relative value against the directory launchDirectoryEnv states. tests/unit/launcher-utils.test.ts
 * holds every entry here to one a file under src names.
 *
 * The guard in tests/unit/launcher-utils.test.ts fails when .env.example documents a *_PATH, *_DIR
 * or *_FILE variable that is in none of this list, URL_PATH_VARIABLES and OTHER_PROGRAM_PATH_VARIABLES, is not of
 * SAMPLE_PATH_VARIABLE_FORM, and is declared as a path by no provider package's manifest.
 */
export const PATH_VARIABLES = Object.freeze([
  "SEED_CONFIG_PATH",
  "SEED_DISCOVERY_PATH",
  "STORAGE_SQLITE_PATH",
  "STORAGE_LIBREDB_PATH",
  "VAULT_K8S_TOKEN_PATH",
  "WORKFLOW_LOCAL_DATA_DIR",
  "AGENT_MODEL_TUNING_PATH",
  "NODE_EXTRA_CA_CERTS",
  "GOVERNANCE_PRIVATE_KEYS_FILE",
  "KUBERNETES_ACCESS_REVIEW_TOKEN_PATH",
  "KUBERNETES_ACCESS_REVIEW_CA_PATH",
  "SEED_KUBERNETES_DISCOVERY_PATH",
  "OPENSHIFT_OAUTH_TOKEN_FILE",
  "OPENSHIFT_API_CA_FILE",
  "LIBREDB_PROVIDERS_DIR",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "MASKING_POLICY_PATH",
]);

/**
 * The name of every built-in sample's path override: `<ENGINE>_EMBEDDED_SAMPLE_PATH`, `<ENGINE>` an engine id in upper
 * case. A sample's variables follow from its engine id (src/lib/seed/sample-names.ts), and a sample may come from a
 * provider package the server admits only once it runs, so the launcher, which runs before the server and ships
 * without src, resolves every variable of this form. It is a copy of `SAMPLE_PATH_VARIABLE_FORM` in that module,
 * which tests/unit/launcher-utils.test.ts holds equal to this one.
 */
export const SAMPLE_PATH_VARIABLE_FORM = /^[A-Z][A-Z0-9]{0,31}_EMBEDDED_SAMPLE_PATH$/;

/**
 * Variables whose name looks like a filesystem path but whose value is a URL path, with the reason
 * each must never be resolved against a directory.
 */
export const URL_PATH_VARIABLES = Object.freeze({
  BASE_PATH: "the URL prefix the app is served under behind a reverse proxy",
  NEXT_PUBLIC_MONACO_VS_PATH: "the URL the browser loads the Monaco editor from",
  VAULT_K8S_AUTH_PATH: "the mount of the Kubernetes auth method inside the Vault API URL",
});

/**
 * Variables named like a filesystem path that the server never reads, with the program in the image that does. The
 * launcher runs the server only, so it leaves them as they are.
 */
export const OTHER_PROGRAM_PATH_VARIABLES = Object.freeze({
  KUBERNETES_DISCOVERY_TOKEN_PATH: "docker/discover-kubernetes.mjs, the Kubernetes discovery exporter",
  KUBERNETES_DISCOVERY_CA_PATH: "docker/discover-kubernetes.mjs, the Kubernetes discovery exporter",
});

/**
 * A copy of `env` in which every relative value of a PATH_VARIABLES entry, and of every variable of
 * SAMPLE_PATH_VARIABLE_FORM, is resolved against `cwd`, the directory the launcher was run from. Absolute and empty (or whitespace-only) values
 * are left as they are, so the server's own default still applies to an empty one.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} cwd
 * @returns {Record<string, string | undefined>}
 */
export function resolvePathVariables(env, cwd) {
  const resolved = { ...env };
  const samplePaths = Object.keys(env).filter((name) => SAMPLE_PATH_VARIABLE_FORM.test(name));
  for (const name of [...PATH_VARIABLES, ...samplePaths]) {
    const value = resolved[name];
    if (value === undefined || value.trim() === "" || path.isAbsolute(value)) continue;
    resolved[name] = path.resolve(cwd, value);
  }
  return resolved;
}

/**
 * An environment value as a trimmed string, so `undefined`, an empty value and
 * whitespace are one case rather than three at each call site.
 *
 * @param {unknown} value
 * @returns {string}
 */
function envText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The address `node server.js` is bound to (issue #813).
 *
 * Precedence, and the reason for each step:
 *
 * 1. `--host` wins outright. It is the argument on THIS invocation, and an
 *    exported variable cannot know which command is running - so the flag the
 *    operator just typed outranks anything ambient.
 * 2. `LIBREDB_BIND` is the unambiguous override, and reading it here is what
 *    makes the native channels uniform: the `.deb`/`.rpm` and Homebrew wrappers
 *    resolve it (`packaging/linux/libredb-studio`, the Homebrew template) and
 *    `docker/bind-address.mjs` reads it before `HOSTNAME`. It is also the way
 *    out of the one case step 3 costs - a container named after itself, below.
 * 3. `HOSTNAME` counts only when it differs from this machine's own hostname.
 *    Shells export `HOSTNAME=<machine name>`, and a container runtime injects the
 *    container id (Docker) or the pod name (a kubelet) - all three are, from
 *    inside, equal to `os.hostname()`. So an inherited value is nearly always
 *    "nobody chose", and honouring it binds the server where loopback clients
 *    cannot reach it: measured in `node:24-alpine` on Docker 29.2.1,
 *    `curl http://localhost:3000/login` answered 000 while the container address
 *    answered 200 (issue #813). This is the rule `docker/bind-address.mjs`
 *    already applies to the image (#432).
 * 4. Otherwise loopback - the local-first default every native channel states.
 *
 * One cost, stated rather than hidden: a host named after the address it also
 * pins (`--hostname 0.0.0.0` together with `HOSTNAME=0.0.0.0`) is
 * indistinguishable from an injected value at step 3, so that pin is dropped.
 * Step 2 is the answer - `LIBREDB_BIND` carries no second meaning - and `--host`
 * is unambiguous for a single run.
 *
 * Pure: the machine hostname is passed in, never read here.
 *
 * @param {{ host?: string | null, libredbBind?: string | undefined, hostnameEnv?: string | undefined, systemHostname?: string | undefined }} [options]
 * @returns {string}
 */
export function resolveBindAddress({ host, libredbBind, hostnameEnv, systemHostname } = {}) {
  if (host) return host;
  const chosen = envText(libredbBind);
  if (chosen !== "") return chosen;
  const inherited = envText(hostnameEnv);
  if (inherited !== "" && inherited !== envText(systemHostname)) return inherited;
  return "127.0.0.1";
}

/**
 * The variable the Kubernetes provider reads before it lets a connection reach this machine over plain HTTP, the
 * kubectl proxy route. Set by the launcher only when the server binds to loopback, so a server other machines can
 * reach never offers the route; Docker, Helm and the operator never set it.
 */
export const LOOPBACK_PLAINTEXT_FLAG = "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT";

/**
 * Whether a bind address is this machine only: 127.0.0.0/8, ::1 (bracketed or not) or localhost, in any case.
 *
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isLoopbackBind(hostname) {
  const host = envText(hostname)
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The environment the launcher adds for the Kubernetes provider: the loopback plain-HTTP flag when the server binds
 * to loopback and the operator set no value of their own, nothing otherwise. Pure.
 *
 * @param {unknown} hostname the address the server binds
 * @param {unknown} current the flag's value in the launcher's environment
 * @returns {Record<string, string>}
 */
export function loopbackPlaintextEnv(hostname, current) {
  if (envText(current) !== "" || !isLoopbackBind(hostname)) return {};
  return { [LOOPBACK_PLAINTEXT_FLAG]: "true" };
}

/** The variable that names Studio's bundled providers directory (src/lib/provider-host/providers-dir.ts reads it). */
export const BUNDLED_PROVIDERS_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

/**
 * The one sentence every packaged launcher prints, exit 1, when the environment it starts in already holds
 * LIBREDB_BUNDLED_PROVIDERS_DIR, the empty value included (docs/DISTRIBUTION.md, "Bundled providers directory"): only
 * Studio sets the variable, so a caller's value is refused rather than kept or silently replaced. The Linux, Homebrew
 * and snap wrappers, the Windows launcher and the desktop shell print the same text, and
 * tests/unit/packaging-bundled-providers-dir.test.ts holds them equal to this constant. It carries no apostrophe, no
 * backslash and no `#{`, so it fits a single-quoted shell echo, a Ruby heredoc, a Go string and a Rust string as it is.
 */
export const BUNDLED_PROVIDERS_REFUSAL =
  "libredb-studio: LIBREDB_BUNDLED_PROVIDERS_DIR is set in the environment this launcher runs in, and only Studio sets it: this launcher sets it to the providers directory of its payload, so unset it (docs/DISTRIBUTION.md#bundled-providers-directory).";

/**
 * The bundled providers directory the launcher hands the server (docs/DISTRIBUTION.md, "Bundled providers
 * directory"): the payload's own `providers`, always, since bin/studio.js refuses a value the caller set before any
 * payload step. The value is always absolute: server.js changes into its own directory before it reads the variable,
 * so a relative payload directory (a relative HOME) is resolved here against the launcher's working directory, the
 * same directory spawn resolves the server's cwd against. Pure.
 *
 * @param {string} payloadDir the payload server.js runs from, absolute or relative to the launcher's cwd
 * @returns {Record<string, string>}
 */
export function bundledProvidersEnv(payloadDir) {
  return { [BUNDLED_PROVIDERS_VARIABLE]: path.resolve(payloadDir, "providers") };
}

/**
 * The variable that names Studio's built provider installer module to the server, whose boot install runs it as a child
 * in provider install store mode (src/lib/provider-install/install-mode.ts reads it).
 */
export const PROVIDER_INSTALLER_VARIABLE = "LIBREDB_PROVIDER_INSTALLER";

/**
 * The sentence bin/studio.js prints, exit 1, when the environment it starts in already holds LIBREDB_PROVIDER_INSTALLER
 * (docs/DISTRIBUTION.md, "Provider installer"): only Studio names the module the server runs as its installer, so a
 * caller's value is refused rather than kept or silently replaced.
 */
export const PROVIDER_INSTALLER_REFUSAL =
  "libredb-studio: LIBREDB_PROVIDER_INSTALLER is set in the environment this launcher runs in, and only Studio sets it: this launcher names the provider installer its package ships, so unset it (docs/DISTRIBUTION.md#provider-installer).";

/**
 * The provider installer the launcher hands the server: the package's own `dist/providers-install.mjs`, with its child
 * admission `providers-admit.mjs` beside it, as an absolute path. Pure.
 *
 * @param {string} packageDir the package's root directory
 * @returns {Record<string, string>}
 */
export function providerInstallerEnv(packageDir) {
  return { [PROVIDER_INSTALLER_VARIABLE]: path.resolve(packageDir, "dist", "providers-install.mjs") };
}

/**
 * The variable that names the directory the launcher was run from (src/lib/provider-host/launch-directory.ts reads
 * it). It is a copy of `LAUNCH_DIRECTORY_VARIABLE` in that module, which tests/unit/launcher-utils.test.ts holds equal
 * to this one.
 */
export const LAUNCH_DIRECTORY_VARIABLE = "LIBREDB_LAUNCH_DIRECTORY";

/**
 * The launch directory the launcher hands the server: the directory it was run from, always, over any value the
 * caller set, since the server runs from the payload cache and no other directory is the one the operator typed a
 * relative path in. The server resolves a relative value of a variable a provider package's manifest declares as a
 * path against it. Pure.
 *
 * @param {string} cwd the launcher's working directory, absolute (process.cwd())
 * @returns {Record<string, string>}
 */
export function launchDirectoryEnv(cwd) {
  return { [LAUNCH_DIRECTORY_VARIABLE]: cwd };
}

/** The variable that, set to `true`, gives Studio's shutdown handler the exit (src/lib/shutdown-handler.ts reads it). */
export const MANUAL_SIGNAL_HANDLING_VARIABLE = "NEXT_MANUAL_SIG_HANDLE";

/**
 * The environment a launcher adds so that Studio's shutdown handler ends the server it starts
 * (docs/DISTRIBUTION.md, "Stopping the server"): `true` when the server runs on Node.js, the runtime
 * every release channel starts it on, and the operator set no value, nothing otherwise. The server
 * runs on the launcher's own runtime, since both launchers spawn process.execPath, so `versions` is
 * the launcher's process.versions. On Bun the operator decides: the server accepts `true` on Bun
 * 1.5.0 or later and refuses it on an earlier one (`exitOwnerAtBoot()` in src/lib/shutdown-handler.ts).
 * Presence decides, not content: an empty value is the operator's choice of Next.js's handler, and any
 * other value is passed on for the server to accept or refuse by name. Pure.
 *
 * @param {{ readonly node: string, readonly bun?: string }} versions
 * @param {string | undefined} current the variable in the launcher's environment, read from process.env
 * @returns {Record<string, string>}
 */
export function manualSignalHandlingEnv(versions, current) {
  if (current !== undefined || typeof versions.bun === "string") return {};
  return { [MANUAL_SIGNAL_HANDLING_VARIABLE]: "true" };
}

/** The variable glibc reads its malloc tunables from, once, when a process starts (the glibc manual, "Tunables"). */
export const MALLOC_TUNABLES_VARIABLE = "GLIBC_TUNABLES";

/**
 * The environment a launcher adds so that glibc's malloc keeps a fixed mmap threshold in the server it starts:
 * `glibc.malloc.mmap_threshold=131072`, glibc's own initial 128 KiB, on Linux when the operator set no
 * GLIBC_TUNABLES, nothing otherwise. Setting the threshold switches off glibc's dynamic adjustment (mallopt(3),
 * M_MMAP_THRESHOLD), which raises the threshold to the size of a freed mmapped block, up to 32 MiB, so later blocks
 * of that size come from the brk heap and stay resident after they are freed; in 8-boot sets of the standalone server
 * (#3199) the last idle reading spread from 199,692 to 294,100 KiB without the setting and stayed between 185,892
 * and 191,032 KiB with it. A Linux libc other than glibc, such as musl, ignores the variable. Presence decides, not
 * content: an operator's value, the empty one included, is theirs and is passed on as given, never merged, so an
 * operator who sets GLIBC_TUNABLES for another reason loses this default unless their value repeats it. glibc reads
 * the variable only when a process starts, so it belongs in the server's spawn environment, never in a .env file.
 * Pure.
 *
 * @param {NodeJS.Platform} platform the launcher's process.platform, the server's too
 * @param {string | undefined} current the variable in the launcher's environment, read from process.env
 * @returns {Record<string, string>}
 */
export function mallocTunablesEnv(platform, current) {
  if (current !== undefined || platform !== "linux") return {};
  return { [MALLOC_TUNABLES_VARIABLE]: "glibc.malloc.mmap_threshold=131072" };
}

/**
 * The environment a launcher sets so that V8 caps the server's young generation at 8 MB semi-spaces:
 * NODE_OPTIONS with `--max-semi-space-size=8` first, followed by the operator's own NODE_OPTIONS when it is set and
 * non-empty. At boot and after request bursts V8 grows the young generation to 64 MB (Node 26) or 128 MB (Node 24) of
 * semi-space and keeps it resident; with the flag the standalone server is ready at 191 MB RSS instead of 243 MB
 * (#3532). Inside NODE_OPTIONS the last occurrence of a flag wins, so an operator's own `--max-semi-space-size` still
 * decides and their other options are kept; the flag is never put on the node argv, where it would beat theirs. Bun
 * accepts the flag and ignores it. Pure.
 *
 * @param {string | undefined} current NODE_OPTIONS in the launcher's environment, read from process.env
 * @returns {{ NODE_OPTIONS: string }}
 */
export function youngGenerationEnv(current) {
  const flag = "--max-semi-space-size=8";
  return { NODE_OPTIONS: current ? `${flag} ${current}` : flag };
}

/**
 * Platform/arch pairs the release workflow builds standalone payloads for
 * (must mirror the build jobs in .github/workflows/release-artifacts.yml).
 */
const SUPPORTED_TARGETS = {
  linux: ["x64", "arm64"],
  darwin: ["x64", "arm64"],
  win32: ["x64"],
};

/**
 * Archive extension per platform: POSIX targets ship .tar.gz; Windows ships
 * a .zip (issue #114) because winget's InstallerType is zip and Windows has
 * no gzip/tar toolchain guarantee outside the System32 bsdtar.
 */
const ARCHIVE_EXTENSION = { linux: ".tar.gz", darwin: ".tar.gz", win32: ".zip" };

/** Thrown for user-facing CLI mistakes; the entry prints the message plus usage. */
export class LauncherUsageError extends Error {}

/**
 * Release versions in this repo are plain semver without a "v" prefix.
 * The version read from package.json is used in download URLs and cache
 * paths, so anything else (path separators, dots-only traversal, URL
 * metacharacters) is rejected before it can steer a request or escape the
 * cache directory - a corrupted or tampered manifest must fail loudly.
 */
const RELEASE_VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][0-9A-Za-z][0-9A-Za-z.-]*)?$/;

/**
 * Validate a release version string and return it.
 *
 * @param {string} version
 * @returns {string}
 */
export function assertReleaseVersion(version) {
  if (typeof version !== "string" || !RELEASE_VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid release version ${JSON.stringify(version)} (expected plain semver, e.g. 0.9.42)`);
  }
  return version;
}

/**
 * Map a Node process.platform/process.arch pair to the release artifact name.
 * The naming must mirror scripts/build-standalone-payload.sh:
 * libredb-studio-standalone-<version>-<os>-<arch>.tar.gz (.zip on win32).
 * Throws for targets the release workflow does not build.
 *
 * @param {string} version
 * @param {string} platform value of process.platform
 * @param {string} arch value of process.arch
 * @returns {string}
 */
export function artifactName(version, platform, arch) {
  assertReleaseVersion(version);
  const archs = SUPPORTED_TARGETS[platform];
  if (!archs || !archs.includes(arch)) {
    throw new Error(
      `No standalone artifact is published for ${platform}-${arch}. ` +
        "Supported targets: linux-x64, linux-arm64, darwin-x64, darwin-arm64, win32-x64.",
    );
  }
  return `libredb-studio-standalone-${version}-${platform}-${arch}${ARCHIVE_EXTENSION[platform]}`;
}

/**
 * Download URL of a release asset. Release tags drop the "v" prefix
 * (tag == package.json version), so the path uses the bare version.
 *
 * @param {string} version
 * @param {string} fileName
 * @returns {string}
 */
export function releaseDownloadUrl(version, fileName) {
  return `https://github.com/libredb/libredb-studio/releases/download/${assertReleaseVersion(version)}/${encodeURIComponent(fileName)}`;
}

/**
 * Per-version cache directory: <home>/.libredb-studio/<version>
 *
 * @param {string} version
 * @param {string} homeDir
 * @returns {string}
 */
export function resolveCacheDir(version, homeDir) {
  return path.join(homeDir, ".libredb-studio", assertReleaseVersion(version));
}

/**
 * Per-user agent ledger directory: <home>/.libredb-studio/workflow-data
 *
 * The agent's run history (#331 T5). Two things this deliberately is not.
 *
 * It is not `cwd`-relative, which is what the workflow SDK defaults to
 * (".workflow-data"): the payload is spawned with `cwd` set to the extracted
 * payload directory, so the first `npx` run would create a ledger inside a cache
 * that a re-extraction replaces, and a run started from another folder would
 * silently look somewhere else for its history.
 *
 * It is not versioned either, unlike `resolveCacheDir`: run history belongs to
 * the user, not to the release they happened to start it with. A major version
 * of `@workflow/world-local` may still not read what an earlier one wrote: 5.x
 * does not read the runs 4.x stored (docs/AGENT.md, "The run ledger").
 *
 * Resolved, not joined, as `resolveDataDir` is: os.homedir() returns a relative
 * HOME as given on POSIX, and the server would resolve a relative ledger
 * directory inside the payload it runs from.
 *
 * @param {string} homeDir
 * @returns {string}
 */
export function resolveLedgerDir(homeDir) {
  return path.resolve(homeDir, ".libredb-studio", "workflow-data");
}

/** The variable that names the server's storage file, whose directory is its data directory (src/lib/data-dir.ts). */
export const STORAGE_PATH_VARIABLE = "STORAGE_SQLITE_PATH";

/**
 * The storage file's name in the data directory the launcher hands the server: the base name of the server's own
 * default, `DEFAULT_STORAGE_SQLITE_PATH` in src/lib/data-dir.ts, which tests/unit/launcher-utils.test.ts holds equal
 * to this one, since the launcher ships without src.
 */
export const STORAGE_FILE_NAME = "libredb-storage.db";

/**
 * Per-user data directory: <home>/.libredb-studio/data
 *
 * The directory of the storage file the launcher hands the server when the operator set none, so the server keeps
 * its generated credentials (auth-bootstrap.json), its SQLite store, the built-in samples and the state directories
 * engines declare there, in every storage mode. It is not versioned, unlike `resolveCacheDir`: the data belong to the
 * user, not to the release that wrote them, so a later version starts on them, and deleting a version's cache
 * deletes no data. `data` names no cache directory, since `assertReleaseVersion` accepts only names that start with a
 * digit. Resolved, not joined: os.homedir() returns a relative HOME as given on POSIX, and the server runs with its
 * working directory in the payload.
 *
 * @param {string} homeDir
 * @returns {string}
 */
export function resolveDataDir(homeDir) {
  return path.resolve(homeDir, ".libredb-studio", "data");
}

/**
 * The storage path the launcher hands the server: the storage file in `resolveDataDir`, when the operator set no
 * STORAGE_SQLITE_PATH or an empty one, the server's own reading of unset (src/lib/data-dir.ts); otherwise nothing, so
 * the operator's value reaches the server as `resolvePathVariables` left it. Every other launcher follows the same
 * rule with its own channel's directory: the deb and rpm wrapper, the Homebrew formula, the Windows launcher and the
 * snap. Pure.
 *
 * @param {string} homeDir
 * @param {string | undefined} current the operator's STORAGE_SQLITE_PATH, read from process.env
 * @returns {Record<string, string>}
 */
export function storagePathEnv(homeDir, current) {
  if (typeof current === "string" && current !== "") return {};
  return { [STORAGE_PATH_VARIABLE]: path.join(resolveDataDir(homeDir), STORAGE_FILE_NAME) };
}

/**
 * The storage the launcher has the server use: the file `storagePathEnv` names, when the operator set no
 * STORAGE_PROVIDER or an empty one, so an administrator can change the settings on Admin, Settings from the first
 * start; otherwise nothing, so the operator's value, `local` included, reaches the server as given. The server's own
 * default stays `local` (src/lib/storage/provider-type.ts). Every other launcher follows the same rule. Pure.
 *
 * @param {string | undefined} current the operator's STORAGE_PROVIDER, read from process.env
 * @returns {Record<string, string>}
 */
export function storageProviderEnv(current) {
  if (typeof current === "string" && current !== "") return {};
  return { STORAGE_PROVIDER: "sqlite" };
}

/**
 * The administrator file access the launcher starts the server with: `full` when the operator set no
 * LIBREDB_ADMIN_FILE_ACCESS or an empty one, since the person who runs npx on their machine owns the files a statement
 * would reach. The server's own default keeps an administrator to the connection's own database. Any value the
 * operator set reaches the server as it is.
 *
 * @param {string | undefined} current the operator's LIBREDB_ADMIN_FILE_ACCESS, read from process.env
 * @returns {{ LIBREDB_ADMIN_FILE_ACCESS?: string }}
 */
export function adminFileAccessEnv(current) {
  if (typeof current === "string" && current !== "") return {};
  return { LIBREDB_ADMIN_FILE_ACCESS: "full" };
}

/**
 * Parse `sha256sum` output (the SHA256SUMS release asset): one
 * "<hex>  <name>" line per file, with an optional "*" binary marker before
 * the name. Returns a Map of file name to lowercase hex digest; malformed
 * lines are skipped rather than failing the whole file.
 *
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseSha256Sums(text) {
  const sums = new Map();
  for (const line of text.split("\n")) {
    const match = /^([0-9a-fA-F]{64})[ \t]+\*?(.+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

/**
 * Stream a file through node:crypto sha256.
 *
 * @param {string} filePath
 * @returns {Promise<string>} lowercase hex digest
 */
export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Build the archive extraction command for extractArchive. Pure so the
 * per-format/per-platform branches are unit-testable on any host:
 * - .tar.gz: system `tar`, stripping the top-level libredb-studio-<version>/
 *   root the tarballs are packed under (issue #133,
 *   scripts/lib/pack-standalone-tarball.sh).
 * - .zip (the win32-x64 payload, issue #114): flat by design - winget's
 *   NestedInstallerFiles.RelativeFilePath must stay stable across versions,
 *   so there is no versioned root and nothing to strip. On Windows the
 *   command is the absolute System32 bsdtar (reads zip natively): a bare
 *   `tar` could resolve to Git Bash's GNU tar, which cannot read zip. On
 *   macOS the system tar IS bsdtar, so plain `tar -xf` handles zip there.
 *   On linux GNU tar cannot read zip at all, so a zip --archive is refused
 *   with a clear error instead of a cryptic tar failure (npx on linux only
 *   ever downloads the .tar.gz artifact).
 *
 * @param {string} archivePath
 * @param {string} destDir
 * @param {string} platform value of process.platform
 * @param {Record<string, string | undefined>} env process.env shape
 * @returns {{ command: string, args: string[] }}
 */
export function extractionCommand(archivePath, destDir, platform, env) {
  if (archivePath.toLowerCase().endsWith(".zip")) {
    if (platform !== "win32" && platform !== "darwin") {
      throw new Error(
        `zip archives cannot be extracted on ${platform} (GNU tar has no zip support) - ` +
          "use the .tar.gz artifact instead (the zip is the win32 artifact)",
      );
    }
    const command = platform === "win32" ? `${env.SystemRoot || "C:\\Windows"}\\System32\\tar.exe` : "tar";
    return { command, args: ["-xf", archivePath, "-C", destDir] };
  }
  return { command: "tar", args: ["-xzf", archivePath, "-C", destDir, "--strip-components=1"] };
}

/**
 * Extract a release archive (tarball or win32 zip) into destDir - the
 * payload (server.js, etc.) lands directly in destDir on every platform
 * (see extractionCommand for the per-format layout contract).
 *
 * @param {string} archivePath
 * @param {string} destDir
 * @returns {{ status: number | null, error: Error | null }}
 */
export function extractArchive(archivePath, destDir) {
  const { command, args } = extractionCommand(archivePath, destDir, process.platform, process.env);
  const result = spawnSync(command, args, { stdio: "inherit" });
  return { status: result.status, error: result.error ?? null };
}

/**
 * Runtime requirement for the payload (Next.js standalone server). Node 24 LTS
 * is the reference runtime - it is what release-artifacts.yml builds the
 * payload on (issue #326 raised the floor here from 20.9 to clear the runway
 * for the agent runtime, which needs a modern Node and ESM).
 *
 * There is a floor but deliberately no ceiling. The payload's native modules
 * are Studio's own storage addon better-sqlite3 (N-API since v13) and the
 * addons the bundled provider packages carry, each of which its manifest
 * declares with the Node-API version it is built for (`runtime.native[].nodeApi`),
 * so each is one prebuilt binary per platform, valid across Node majors. A native
 * module that is not N-API would reintroduce a ceiling; this reasoning does not
 * generalise past what is actually in the payload. So a payload built
 * on Node 24 runs unchanged on Node 26, and every runtime at or above the
 * floor is fully supported rather than degraded - which is what the node26 leg
 * of scripts/engine-smoke.sh asserts.
 */
const MINIMUM_NODE = { major: 24, minor: 0 };

/**
 * Assess a Node.js runtime version (process.versions.node shape, e.g.
 * "22.13.0") against the payload's requirements. Pure and injectable for
 * unit tests - never reads process state itself.
 *
 * @param {string} version
 * @returns {{ action: "fail" | "ok", message: string | null }}
 */
export function assessNodeRuntime(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) {
    return {
      action: "fail",
      message: `LibreDB Studio launcher could not parse the Node.js version ${JSON.stringify(version)}. Node.js ${MINIMUM_NODE.major}.${MINIMUM_NODE.minor}+ is required (Node 24 LTS recommended).`,
    };
  }
  const [major, minor] = [Number(match[1]), Number(match[2])];

  if (major < MINIMUM_NODE.major || (major === MINIMUM_NODE.major && minor < MINIMUM_NODE.minor)) {
    return {
      action: "fail",
      message: [
        `LibreDB Studio requires Node.js ${MINIMUM_NODE.major}.${MINIMUM_NODE.minor} or newer; this is Node ${version}.`,
        "Install Node 24 LTS (https://nodejs.org) or run Studio with Docker:",
        "  docker run -p 3000:3000 --memory 1g -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest",
      ].join("\n"),
    };
  }
  return { action: "ok", message: null };
}

/**
 * First release whose artifacts carry signed SLSA build provenance
 * (release-artifacts.yml attests them, issue #123). Anything older has no
 * attestation to find, so "not found" says nothing about that download.
 */
const FIRST_ATTESTED_VERSION = { major: 0, minor: 9, patch: 63 };

/** The repository whose attestations are trusted for release archives. */
export const PROVENANCE_REPO = "libredb/libredb-studio";

/**
 * The only workflow allowed to have signed a release archive - passed to
 * `gh attestation verify --signer-workflow`, so an attestation minted by any
 * other workflow in this repo (or a branch build) fails the policy instead of
 * passing a repo-level check.
 *
 * Renaming or moving that workflow would make every launcher refuse to start,
 * so tests/unit/release-provenance.test.ts asserts this path still exists and
 * still attests the standalone archives - a rename breaks CI, not users.
 */
export const PROVENANCE_SIGNER_WORKFLOW = `${PROVENANCE_REPO}/.github/workflows/release-artifacts.yml`;

/**
 * Whether GitHub should hold an attestation for this release's artifacts.
 * Numeric triple compare (0.10.0 > 0.9.63, which a string compare gets
 * wrong); a prerelease suffix is ignored because the same CI signs it.
 * An unparseable version answers "no" - a corrupted manifest must not
 * manufacture a refusal to start.
 *
 * @param {string} version
 * @returns {boolean}
 */
function attestationsExpected(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const first = FIRST_ATTESTED_VERSION;
  if (major !== first.major) return major > first.major;
  if (minor !== first.minor) return minor > first.minor;
  return patch >= first.patch;
}

/**
 * Turn a `gh attestation verify` run into a launcher decision (issue #123).
 *
 * gh exits non-zero for every failure, so the stderr text is the only thing
 * separating "this machine cannot verify" from "verification says no". The
 * policy is tri-state and fails OPEN on the first kind: the launcher's
 * contract is zero dependencies, so a missing or unauthenticated gh, or no
 * network, must never stop a server from starting.
 *
 * It fails CLOSED on the second kind, and the important case there is a
 * missing attestation for a release that should have one. An attacker who can
 * replace a release asset can replace its SHA256SUMS line too - the checksum
 * still matches - but they cannot forge an attestation. So for an
 * attested-era release, "GitHub has no attestation for this digest" is the
 * tampering signal itself, not an absence of information. Treating it as
 * merely unverifiable would leave the check decorative against the one attack
 * it exists to catch.
 *
 * Pure and injectable: never spawns anything, never reads process state.
 *
 * @param {{ spawnError: (Error & { code?: string }) | null, exitCode: number | null, stderr: string, version: string, artifactName: string }} run
 * @returns {{ action: "ok" | "warn" | "fail", message: string }}
 */
export function assessProvenance({ spawnError, exitCode, stderr, version, artifactName }) {
  if (exitCode === 0) {
    return { action: "ok", message: `Provenance verified for ${artifactName}` };
  }
  const text = stderr || "";
  /** @param {string} reason */
  const cannotVerify = (reason) => ({
    action: /** @type {const} */ ("warn"),
    message:
      `Provenance not verified (${reason}) - continuing on checksum verification alone. ` +
      "The archive matched its published SHA256, which detects corruption but not substitution.",
  });
  /** @param {string} reason */
  const refuse = (reason) => ({
    action: /** @type {const} */ ("fail"),
    message:
      `Provenance REJECTED for ${artifactName}: ${reason}.\n` +
      "Refusing to start - the archive matches its published checksum but its origin cannot be " +
      "established, which is what a replaced release asset looks like.\n" +
      `  - delete this version's cache and retry: rm -rf ~/.libredb-studio/${version} && npx @libredb/studio@latest\n` +
      "  - if it persists, please report it: https://github.com/libredb/libredb-studio/issues\n" +
      "  - to start anyway (accepting the risk): LIBREDB_STUDIO_SKIP_PROVENANCE=1",
  });

  if (spawnError) {
    if (spawnError.code === "ENOENT") return cannotVerify("the GitHub CLI (gh) is not installed");
    return cannotVerify(`gh could not be run: ${spawnError.message}`);
  }
  // Auth shows up three ways, all captured from the live CLI: an HTTP 401/403
  // when a token exists but is rejected, gh's own "please run: gh auth login"
  // hint when none exists at all, and exit code 4 - gh's documented auth
  // status, matched on its own so a reworded hint still reads as auth.
  if (exitCode === 4 || /HTTP 40[13]|Bad credentials|gh auth login|GH_TOKEN/.test(text)) {
    return cannotVerify("gh is not authenticated - run `gh auth login`");
  }
  if (/no such host|connection refused|network is unreachable|i\/o timeout|dial tcp|EAI_AGAIN/i.test(text)) {
    return cannotVerify("GitHub is unreachable from this machine");
  }
  if (/HTTP 429|rate limit/i.test(text)) {
    return cannotVerify("the GitHub API rate limit is exhausted - retry later");
  }
  if (/HTTP 404/.test(text)) {
    if (!attestationsExpected(version)) {
      return cannotVerify(`release ${version} predates signed provenance`);
    }
    return refuse("GitHub holds no attestation for this file's digest");
  }
  if (/verifying with issuer|signature|does not match|verification failed/i.test(text)) {
    return refuse("the attestation exists but does not satisfy the expected signer policy");
  }
  // Unknown failure: fail open. A gh version that changes its wording must
  // degrade to a warning, never to a launcher that refuses to start - but quote
  // gh's own first line, because an opaque "exited 1" is undiagnosable (it cost
  // a debugging round while this was being written).
  const firstLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return cannotVerify(
    firstLine ? `gh attestation verify exited ${exitCode}: ${firstLine}` : `gh attestation verify exited ${exitCode}`,
  );
}

/**
 * Parse launcher CLI arguments. Returns { help, port, host, archive,
 * verifyCache }; port/host stay null when not given (the server then falls
 * back to $PORT / 3000 and the launcher's loopback default). Throws
 * LauncherUsageError on unknown flags, missing values, or invalid ports.
 *
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{ help: boolean, port: number | null, host: string | null, archive: string | null, archiveSha256: string | null, verifyCache: boolean }}
 */
export function parseLauncherArgs(argv) {
  const args = {
    help: false,
    port: /** @type {number | null} */ (null),
    host: /** @type {string | null} */ (null),
    archive: /** @type {string | null} */ (null),
    archiveSha256: /** @type {string | null} */ (null),
    verifyCache: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inlineValue] = splitFlag(argv[i]);
    switch (flag) {
      case "--help":
      case "-h":
        args.help = true;
        break;
      case "--port": {
        const value = inlineValue ?? argv[++i];
        if (value === undefined) throw new LauncherUsageError("--port requires a value");
        const port = Number(value);
        if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new LauncherUsageError(`Invalid --port value "${value}" (expected an integer between 1 and 65535)`);
        }
        args.port = port;
        break;
      }
      case "--host": {
        const value = inlineValue ?? argv[++i];
        if (value === undefined || value === "") throw new LauncherUsageError("--host requires an address");
        args.host = value;
        break;
      }
      case "--archive": {
        const value = inlineValue ?? argv[++i];
        if (value === undefined || value === "") throw new LauncherUsageError("--archive requires a path");
        args.archive = value;
        break;
      }
      case "--archive-sha256": {
        const value = inlineValue ?? argv[++i];
        if (value === undefined || !/^[0-9a-fA-F]{64}$/.test(value)) {
          throw new LauncherUsageError("--archive-sha256 requires a 64-char hex sha256 digest");
        }
        args.archiveSha256 = value.toLowerCase();
        break;
      }
      case "--verify-cache":
        args.verifyCache = true;
        break;
      default:
        throw new LauncherUsageError(`Unknown argument: ${argv[i]}`);
    }
  }
  return args;
}

/**
 * Split "--flag=value" into ["--flag", "value"]; other shapes pass through
 * as [arg, undefined].
 *
 * @param {string} arg
 * @returns {[string, string | undefined]}
 */
function splitFlag(arg) {
  if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    if (eq !== -1) return [arg.slice(0, eq), arg.slice(eq + 1)];
  }
  return [arg, undefined];
}
