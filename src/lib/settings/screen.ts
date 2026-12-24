/**
 * What GET /api/admin/settings answers: each setting of the server, as this process holds it.
 *
 * It reads the environment, the constants the settings' own readers fall back to, and what the boot recorded; it opens
 * nothing and writes no log line. A value leaves the server only where the setting is not a secret and mayBeShown finds
 * no sign of a password or a key in it, so what the page may show is decided here and nowhere in the browser.
 */
import { agentHoldSentence } from "@/lib/agent/config";
import { AGENT_MODEL_TURN_TIMEOUT_MS } from "@/lib/agent/execution-policy";
import { OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-download";
import { OBJECT_UPLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-upload-limits";
import { BUCKETS } from "@/lib/api/rate-limit";
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { authProviderSetting, authProviderValue } from "@/lib/config/auth-provider";
import { getBasePath } from "@/lib/config/base-path";
import { servedEngines } from "@/lib/db/server-catalog";
import { DEFAULT_API_URLS, DEFAULT_MODELS, DEFAULT_PROVIDER, providerInEffect } from "@/lib/llm/utils/config";
import { GEMINI_DEFAULT_BASE_URL } from "@/lib/llm/utils/gemini-endpoint";
import { launcherMcpUrl, MCP_TOKEN_TTL_DAYS_DEFAULT, mcpHoldProblem } from "@/lib/mcp/config";
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { SAMPLE_ORDER } from "@/lib/seed/samples";
import { storageProviderProblem } from "@/lib/storage/provider-type";
import type { SettingRow, SettingsAnswer } from "./answer";
import { type ListedSetting, type SettingName, SETTINGS } from "./definitions";

/** The settings whose value in force is not what the environment of this process holds under their name. */
const READERS: Partial<Record<SettingName, () => string | undefined>> = {
  // Read through its one reader, which trims it and answers `invalid` for a mode it does not know.
  NEXT_PUBLIC_AUTH_PROVIDER: () => (authProviderValue()?.trim() ? authProviderSetting() : undefined),
  // Both were written into Studio when it was built (next.config.ts), whatever the environment says now.
  BASE_PATH: getBasePath,
  NEXT_PUBLIC_MONACO_VS_PATH: () => process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH,
};

/** The settings the launcher gives a value of its own, which is in force while the environment holds none. */
const LAUNCHER_VALUES: Partial<Record<SettingName, () => string | null>> = {
  LIBREDB_MCP_URL: launcherMcpUrl,
};

/** The settings whose default depends on the model provider, each with its default for every provider. */
const PROVIDER_DEFAULTS: Partial<Record<SettingName, Readonly<Record<string, string | null>>>> = {
  LLM_MODEL: DEFAULT_MODELS,
  LLM_API_URL: { gemini: GEMINI_DEFAULT_BASE_URL, ...DEFAULT_API_URLS, custom: null },
};

/** The other defaults, each the constant its reader falls back to; of a switch, what the feature does without it. */
const DEFAULTS: Partial<Record<SettingName, string>> = {
  LLM_PROVIDER: DEFAULT_PROVIDER,
  LIBREDB_AGENT_ENABLED: "true",
  LIBREDB_AGENT_THREAD_CONTEXT: "true",
  AGENT_MODEL_TURN_TIMEOUT_MS: String(AGENT_MODEL_TURN_TIMEOUT_MS),
  LIBREDB_AI_ON_USER_CONNECTIONS: "false",
  LIBREDB_MCP_ENABLED: "false",
  LIBREDB_MCP_TOKEN_TTL_DAYS: String(MCP_TOKEN_TTL_DAYS_DEFAULT),
  OBJECT_DOWNLOAD_MAX_BYTES: String(OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES),
  OBJECT_UPLOAD_MAX_BYTES: String(OBJECT_UPLOAD_DEFAULT_MAX_BYTES),
};

/** The defaults of the rate limits a person can meet; `anon` bounds log lines and refuses nobody, so it shows none. */
const RATE_LIMIT_DEFAULTS: ReadonlyMap<string, string> = new Map(
  Object.entries(BUCKETS).flatMap(([bucket, spec]): [string, string][] =>
    bucket === "anon" || "max" in spec
      ? []
      : [
          [spec.maxVar, String(spec.maxDefault)],
          [spec.windowVar, String(spec.windowDefault)],
        ],
  ),
);

/** Why a value has no effect here, asked of the code that holds the feature off or reads the value. */
const HOLDS: Partial<Record<SettingName, () => string | null>> = {
  LIBREDB_AGENT_ENABLED: agentHoldSentence,
  LIBREDB_MCP_ENABLED: mcpHoldProblem,
  STORAGE_PROVIDER: storageProviderProblem,
};

/** How a user name, a password or a key stands in an address, also in one no parser takes. */
const CREDENTIAL_SHAPES = [
  // Before an `@`: after a scheme or a colon, after `//`, or alone in front of a host with a port or a path.
  /:[^]*@/,
  /\/\/[^]*@/,
  /@[^/@\s,]+:\d/,
  /(?:^|[\s,;])[^/@\s,;]+@[^/@\s,;]+\//,
  // Behind a `?` or a `#`.
  /:\/\/[^]*[?#]/,
  /\S[?#]/,
];

/**
 * Whether the value of a setting that is no secret may leave the server. It errs towards hiding, and it cannot see a key
 * inside a path, a `key=value` text or a key before a bare host, which look like any other path, text or email address.
 */
function mayBeShown(value: string): boolean {
  return !CREDENTIAL_SHAPES.some((shape) => shape.test(value));
}

/** `value`, or null for none: a blank one counts as none. */
function unlessBlank(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/** The secrets the first start made and keeps in the bootstrap file. */
function generatedSecrets(): ReadonlySet<SettingName> {
  const origins = authSecretOrigins();
  const generated = new Set<SettingName>();
  if (origins?.jwtSecret === "bootstrap-file") generated.add("JWT_SECRET");
  if (origins?.adminPassword === "bootstrap-file") generated.add("ADMIN_PASSWORD");
  return generated;
}

function listedRow(setting: ListedSetting, generated: ReadonlySet<SettingName>): SettingRow {
  const { name } = setting;
  const own = unlessBlank(READERS[name] === undefined ? process.env[name] : READERS[name]());
  const set = own ?? LAUNCHER_VALUES[name]?.() ?? null;
  const defaultsByProvider = PROVIDER_DEFAULTS[name] ?? null;
  const byDefault = defaultsByProvider?.[providerInEffect()] ?? DEFAULTS[name] ?? RATE_LIMIT_DEFAULTS.get(name) ?? null;
  const secret = setting.class === "secret";
  const row = {
    name,
    group: setting.group,
    label: setting.label,
    help: setting.help,
    secret,
    isSet: set !== null,
    default: byDefault,
    defaultsByProvider,
    fixedAtBuild: setting.fixedAtBuild ?? false,
    problem: HOLDS[name]?.() ?? null,
  };
  if (set === null) return { ...row, source: byDefault === null ? "unset" : "default", value: byDefault };
  return {
    ...row,
    source: own === null ? "launcher" : generated.has(name) ? "generated" : "environment",
    // The browser's scripts hold what the build wrote, so there is nothing to keep back.
    value: !secret && (row.fixedAtBuild || mayBeShown(set)) ? set : null,
  };
}

/** The row of a setting another source declares, which has no default here and no reader of its own. */
function declaredRow(row: Pick<SettingRow, "name" | "group" | "label" | "help" | "secret">): SettingRow {
  const set = unlessBlank(process.env[row.name]);
  return {
    ...row,
    source: set === null ? "unset" : "environment",
    value: set !== null && !row.secret && mayBeShown(set) ? set : null,
    isSet: set !== null,
    default: null,
    defaultsByProvider: null,
    fixedAtBuild: false,
    problem: null,
  };
}

/** The two variables of each sample the distribution ships, named after its engine as the served catalog names it. */
function sampleRows(): SettingRow[] {
  return SAMPLE_ORDER.flatMap((engine) => {
    const name = servedEngines().get(engine)?.displayName ?? engine;
    return [
      declaredRow({
        name: sampleSwitchVariable(engine),
        group: "connections",
        label: `Sample database (${name})`,
        help: "Whether Studio offers this sample database as a connection; usually on when unset.",
        secret: false,
      }),
      declaredRow({
        name: samplePathVariable(engine),
        group: "connections",
        label: `Sample database file (${name})`,
        help: "Path of the copy of this sample database that Studio makes.",
        secret: false,
      }),
    ];
  });
}

/**
 * The variables the manifests of the admitted provider packages declare, one row for a name several of them read. They
 * say what a variable is for and not whether it holds a secret, so every one is treated as one.
 */
function packageRows(listed: ReadonlySet<string>): SettingRow[] {
  const declared = new Map<string, { packages: Set<string>; purposes: Set<string> }>();
  for (const { source } of servedEngines().values()) {
    for (const { name, purpose } of source.package.manifest.runtime.env ?? []) {
      if (listed.has(name)) continue;
      const found = declared.get(name) ?? { packages: new Set(), purposes: new Set() };
      found.packages.add(source.name);
      found.purposes.add(purpose);
      declared.set(name, found);
    }
  }
  return [...declared].map(([name, { packages, purposes }]) =>
    declaredRow({
      name,
      group: "providers",
      label: [...packages].join(", "),
      help: [...purposes].join(" "),
      secret: true,
    }),
  );
}

export function settingsAnswer(): SettingsAnswer {
  const generated = generatedSecrets();
  const known = [...SETTINGS.map((setting) => listedRow(setting, generated)), ...sampleRows()];
  return { settings: [...known, ...packageRows(new Set(known.map(({ name }) => name)))] };
}
