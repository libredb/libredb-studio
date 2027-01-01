/**
 * Boot-time governance preflight (docs/GOVERNANCE.md#boot-checks).
 *
 * Governance mode makes the identity provider the only way to sign in and the governance source the only catalog of
 * connections. An environment that also sets a password, a launch secret, a seed file, a sample (any variable of the
 * switch form `<ENGINE>_EMBEDDED_SAMPLE`, src/lib/seed/sample-names.ts, set to anything but false), custom connections,
 * MCP or the agent contradicts it, and so does a governance setting that is missing or invalid. Each would surface later, as a way around the grants or as a governance source that never loads while
 * the health check stays green. So with governance on, this check refuses to start instead, naming every variable to
 * fix in one banner and never quoting a secret.
 *
 * It reads each variable as written rather than asking the module that consumes it: under governance those modules
 * hold their feature off whatever the environment says, so asking them would hide the contradiction it reports.
 *
 * It also loads the keyring of `GOVERNANCE_PRIVATE_KEYS_FILE` (`keyring.ts`), which the process keeps, so the server
 * opens sealed credentials with exactly the keyring it checked here. A keyring that does not load is refused with
 * the file and the reason, and never with key material.
 *
 * Runs only on standalone boot, right after `verifyAuthEnvAtBoot()` in `src/instrumentation.ts`, and checks nothing
 * while governance is off, so a Studio without GOVERNANCE_SOURCE starts exactly as before. It runs before any provider
 * package is admitted, so it reads `GOVERNANCE_ALLOWED_ENGINES` for its form only and names no provider's variable.
 *
 * What the environment says about the admitted provider packages is checked by `verifyGovernanceCatalogAtBoot`, which
 * `src/instrumentation.ts` runs right after boot admission installed the server's engine catalog: an allowed engine
 * the catalog does not know, and a served package's metadata endpoint opt-in that would hand its sessions the server's
 * own identity in place of the credential a grant selects.
 */
import { authProviderSetting, authProviderValue } from "@/lib/config/auth-provider";
import { notInUseEngines, servedEngines, unavailableEngines } from "@/lib/db/server-catalog";
import { unknownTypeSentence } from "@/lib/db/type-id";
import {
  governanceAllowedEngines,
  governanceEnabled,
  governanceMaxStalenessMs,
  governancePostgresSchema,
  governanceRefreshMs,
  governanceSource,
} from "@/lib/governance/config";
import { governanceListenerConfig, governancePoolConfig } from "@/lib/governance/connection-config";
import { governanceInstanceId } from "@/lib/governance/instance";
import { governanceKeyring } from "@/lib/governance/keyring";
import { SAMPLE_SWITCH_VARIABLE_FORM } from "@/lib/seed/sample-names";

/** The spellings that switch custom connections off, as `src/lib/config/custom-connections.ts` reads them. */
const CUSTOM_CONNECTIONS_OFF = new Set(["false", "0", "off", "no"]);
/** The spellings that switch MCP (`src/lib/mcp/config.ts`) or the agent (`src/lib/agent/config.ts`) off. */
const SWITCH_OFF = new Set(["false", "off", "0"]);

/** Whether a variable holds a value; an empty one counts as unset, as it does for every reader of these variables. */
const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

/** A value as the banner shows it. Only a variable that never holds a secret is ever shown. */
const shown = (value: string | undefined): string => (value === undefined ? "unset" : JSON.stringify(value));

/** Trimmed, stripped of one pair of matching surrounding quotes and lowercased, as custom-connections.ts reads it. */
function unquoted(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(trimmed);
  return (quoted ? quoted[2] : trimmed).trim().toLowerCase();
}

/** The message a reader refuses the environment with, or null when it accepts it. */
function refusalOf(read: () => unknown): string | null {
  try {
    read();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Every reason this environment contradicts governance mode, each starting with the variable to fix. */
function governanceEnvProblems(): string[] {
  const problems: (string | null)[] = [];

  if (governanceSource() === "invalid") {
    problems.push(
      `GOVERNANCE_SOURCE is ${shown(process.env.GOVERNANCE_SOURCE)}: set it to postgres, or unset it to run without governance; any other value counts as on, so the server fails closed`,
    );
  }

  // Sign-in through the identity provider only, with the admin and user roles of its role claim.
  if (authProviderSetting() !== "oidc") {
    problems.push(
      `NEXT_PUBLIC_AUTH_PROVIDER is ${shown(authProviderValue())}: governance mode signs in through the identity provider only, so set it to oidc`,
    );
  }
  if (!process.env.OIDC_ROLE_CLAIM?.trim()) {
    problems.push(
      "OIDC_ROLE_CLAIM is empty: governance mode reads the admin and user roles from this ID token claim, such as libredb_roles",
    );
  }
  if (!(process.env.OIDC_USER_ROLES ?? "").split(",").some((role) => role.trim() !== "")) {
    problems.push(
      "OIDC_USER_ROLES is empty: governance mode refuses an account that holds neither role, so name the user role, such as user",
    );
  }
  for (const [name, value] of [
    ["ADMIN_PASSWORD", process.env.ADMIN_PASSWORD],
    ["USER_PASSWORD", process.env.USER_PASSWORD],
  ] as const) {
    if (isSet(value)) {
      problems.push(`${name} is set: governance mode signs in through the identity provider only, so unset it`);
    }
  }
  if (isSet(process.env.LAUNCH_TOKEN_SECRET)) {
    problems.push("LAUNCH_TOKEN_SECRET is set: governance mode has no launch sign-in, so unset it");
  }

  // Connections from the governance source only.
  const customConnections = unquoted(process.env.ALLOW_CUSTOM_CONNECTIONS ?? "");
  if (customConnections !== "" && !CUSTOM_CONNECTIONS_OFF.has(customConnections)) {
    problems.push(
      `ALLOW_CUSTOM_CONNECTIONS is ${shown(process.env.ALLOW_CUSTOM_CONNECTIONS)}: governance mode serves only the connections of the governance source, so set it to false or unset it`,
    );
  }
  // Every sample's switch, by the name form the sample naming rule yields (src/lib/seed/sample-names.ts): this check
  // runs before any provider package is admitted, so it cannot ask which samples are served.
  const sampleSwitches = Object.keys(process.env)
    .filter((name) => SAMPLE_SWITCH_VARIABLE_FORM.test(name))
    .sort((left, right) => Number(left > right) - Number(left < right));
  for (const name of sampleSwitches) {
    const value = process.env[name];
    if (isSet(value) && value !== "false") {
      problems.push(
        `${name} is ${shown(value)}: governance mode offers no sample connection, so set it to false or unset it`,
      );
    }
  }
  for (const [name, value] of [
    ["SEED_CONFIG_PATH", process.env.SEED_CONFIG_PATH],
    ["SEED_DISCOVERY_PATH", process.env.SEED_DISCOVERY_PATH],
    ["SEED_KUBERNETES_DISCOVERY_PATH", process.env.SEED_KUBERNETES_DISCOVERY_PATH],
    ["OIDC_ROLE_PREFIX", process.env.OIDC_ROLE_PREFIX],
  ] as const) {
    if (isSet(value)) {
      problems.push(`${name} is set: governance mode reads connections from the governance source only, so unset it`);
    }
  }
  // MCP and the agent do not run under governance in this version.
  for (const [name, value, feature] of [
    ["LIBREDB_MCP_ENABLED", process.env.LIBREDB_MCP_ENABLED, "MCP"],
    ["LIBREDB_AGENT_ENABLED", process.env.LIBREDB_AGENT_ENABLED, "the agent"],
  ] as const) {
    const switched = (value ?? "").trim().toLowerCase();
    if (switched !== "" && !SWITCH_OFF.has(switched)) {
      problems.push(
        `${name} is ${shown(value)}: this version does not run ${feature} under governance, so set it to false or unset it`,
      );
    }
  }

  // The governance settings: required ones present, and every one valid.
  problems.push(
    // The URL, its TLS setting and the options Studio sets beside it, as the pool and the listener build them; the set
    // below keeps a sentence both give once.
    refusalOf(governancePoolConfig),
    refusalOf(governanceListenerConfig),
    refusalOf(governanceInstanceId),
  );
  if (!isSet(process.env.STORAGE_POSTGRES_SCHEMA)) {
    problems.push(
      "STORAGE_POSTGRES_SCHEMA is not set: governance mode keeps Studio's storage tables in a schema of their own, such as studio",
    );
  }
  problems.push(
    refusalOf(governancePostgresSchema),
    refusalOf(governanceRefreshMs),
    // Reports an invalid GOVERNANCE_REFRESH_MS as well, which the set below keeps once.
    refusalOf(governanceMaxStalenessMs),
    // Its form only: the engines it names are read against the installed catalog after admission.
    refusalOf(governanceAllowedEngines),
    // Loads the keyring the server opens sealed credentials with, and keeps it for the life of the process.
    refusalOf(governanceKeyring),
  );

  return [...new Set(problems.filter((problem): problem is string => problem !== null))];
}

/**
 * Prints the banner refusing a governance boot with `headline` and `problems`, each starting with the variable to fix,
 * and calls `process.exit(1)`.
 */
function refuseGovernanceBoot(headline: string, problems: readonly string[]): void {
  console.error(
    [
      "",
      "============================================================",
      ` LibreDB Studio cannot start: ${headline}`,
      " GOVERNANCE_SOURCE switches governance on, and these variables have to change:",
      ...problems.map((problem) => `   - ${problem}`),
      " docs/GOVERNANCE.md lists every check under Studio configuration.",
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

/**
 * Check the environment against governance mode before the server starts serving.
 *
 * Returns `true` when boot may continue, which it always may with governance off. Otherwise it prints one banner that
 * names every variable to fix and calls `process.exit(1)`; it also returns `false`, so the caller stops its remaining
 * boot work where `process.exit` is stubbed (tests).
 */
export function verifyGovernanceEnvAtBoot(): boolean {
  if (!governanceEnabled()) return true;
  const problems = governanceEnvProblems();
  if (problems.length === 0) return true;
  refuseGovernanceBoot("the environment contradicts governance mode", problems);
  return false;
}

/**
 * An allowed engine the installed catalog neither serves nor knows as unavailable or not in use is a typo or another Studio's
 * engine, and every row of the engine it meant would be skipped: the problem names each in the sentence
 * `unknownTypeSentence` gives it, the one every Studio surface refuses such a type with. An engine only a refused
 * package names passes, as `LIBREDB_ENABLED_PROVIDERS` keeps such an id: its rows are skipped as PROVIDER_UNKNOWN
 * while the package stays refused, and the server's log names the package and why. An engine on this server that is not
 * in use passes too: the name is right, and each of its rows is refused saying the engine is not in use.
 */
function unknownEnginesProblem(): string | null {
  const served = servedEngines();
  const unavailable = unavailableEngines();
  const notInUse = notInUseEngines();
  const sentences = governanceAllowedEngines()
    .filter((engine) => !served.has(engine) && !unavailable.has(engine) && !notInUse.has(engine))
    .map((engine) => unknownTypeSentence(engine));
  if (sentences.length === 0) return null;
  return `GOVERNANCE_ALLOWED_ENGINES must name engines of the installed provider packages: ${sentences.join(" ")}`;
}

/**
 * Each served package's metadata endpoint opt-in (`runtime.metadataEndpoint.optInEnv` of its manifest) that reads
 * exactly `true`, the one value that opts in (`metadataEgressOf` in src/lib/provider-host/open-context.ts), in name
 * order, with the packages that declare it. A governed record is server-written, so with the opt-in on, an open of a
 * governed row would be handed the metadata egress, and the server's own identity would stand in for the credential
 * the grant selects.
 */
function metadataOptInProblems(): string[] {
  const packagesByOptIn = new Map<string, Set<string>>();
  for (const engine of servedEngines().values()) {
    const optIn = engine.source.package?.manifest.runtime.metadataEndpoint?.optInEnv;
    if (optIn === undefined || process.env[optIn] !== "true") continue;
    const packages = packagesByOptIn.get(optIn) ?? new Set<string>();
    packages.add(engine.source.name);
    packagesByOptIn.set(optIn, packages);
  }
  return [...packagesByOptIn.keys()]
    .sort((left, right) => Number(left > right) - Number(left < right))
    .map(
      (optIn) =>
        `${optIn} is "true": the provider package ${[...(packagesByOptIn.get(optIn) ?? [])].sort((left, right) => Number(left > right) - Number(left < right)).join(", ")} would hand its sessions the server's own identity from its metadata endpoint in place of the credential a grant selects, so unset it`,
    );
}

/**
 * Check the environment against the provider packages boot admission admitted, once the server's engine catalog is
 * installed: run by `src/instrumentation.ts` right after `admitProvidersAtBoot` and before the credential re-seal and
 * the governance snapshot. It reads `GOVERNANCE_ALLOWED_ENGINES`, whose form `verifyGovernanceEnvAtBoot` checked, and
 * each served package's metadata endpoint opt-in.
 *
 * Returns `true` when boot may continue, which it always may with governance off. Otherwise it prints one banner that
 * names every variable to fix and calls `process.exit(1)`; it also returns `false`, so the caller stops its remaining
 * boot work where `process.exit` is stubbed (tests).
 */
export function verifyGovernanceCatalogAtBoot(): boolean {
  if (!governanceEnabled()) return true;
  const problems = [unknownEnginesProblem(), ...metadataOptInProblems()].filter(
    (problem): problem is string => problem !== null,
  );
  if (problems.length === 0) return true;
  refuseGovernanceBoot("the environment contradicts governance mode for the provider packages it admitted", problems);
  return false;
}
