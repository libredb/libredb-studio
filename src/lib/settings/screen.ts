/**
 * What GET /api/admin/settings answers: each setting of the server as this process holds it, and the stored settings as
 * a whole, and whether the AI model, the agent and MCP work with them.
 *
 * It reads the environment, the constants the settings' own readers fall back to, what the boot recorded and, where this
 * server stores settings, the service that holds them (./stored.ts). For the agent it also asks whether the directory of
 * its ledger can be written, which touches that directory at most once in a few seconds. A value leaves the server only
 * where the setting is not a secret and, for one of the environment, mayBeShown finds no sign of a password or a key in
 * it, or, for a stored one, a save would take it. So what the page may show is decided here and nowhere in the browser.
 */
import {
  type AgentAvailability,
  agentHold,
  availabilityWhileLedgerIsSilent,
  resolveAgentAvailability,
  agentModelTurnTimeoutMs,
} from "@/lib/agent/config";
import { windowRange, windowRangeSentence } from "@/lib/agent/context/window/ranges";
import { AGENT_MODEL_TURN_TIMEOUT_MS } from "@/lib/agent/execution-policy";
import { OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-download";
import { OBJECT_UPLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-upload-limits";
import { BUCKETS, limitFor, type RateLimitBucket } from "@/lib/api/rate-limit";
import { signedInRecently } from "@/lib/api/recent-sign-in";
import type { UserPayload } from "@/lib/auth";
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { authProviderSetting, authProviderValue } from "@/lib/config/auth-provider";
import { getBasePath } from "@/lib/config/base-path";
import { notInUseEngines, servedEngines } from "@/lib/db/server-catalog";
import { DEFAULT_MODELS, DEFAULT_PROVIDER, ownAddress, PROVIDERS } from "@/lib/llm/model-defaults";
import type { LLMConfig, LLMConfigError } from "@/lib/llm/types";
import { providerInEffect, validateConfig, validContextWindow } from "@/lib/llm/utils/config";
import { MCP_TOKEN_TTL_DAYS_DEFAULT, mcpChannelStatus, mcpHold } from "@/lib/mcp/config";
import { samplePathVariable, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { SAMPLE_ORDER } from "@/lib/seed/samples";
import { getStorageProvider } from "@/lib/storage/factory";
import { storageProviderProblem } from "@/lib/storage/provider-type";
import type { SettingsStore } from "@/lib/storage/types";
import type {
  EnvironmentCopy,
  FeatureState,
  HistoryLine,
  SettingRow,
  SettingsAnswer,
  SettingsRecord,
  SettingsWarning,
  StoredValue,
} from "./answer";
import {
  decidesAboutASecret,
  type EditableSettingName,
  isEditableSetting,
  type ListedSetting,
  type SettingName,
  SETTINGS,
} from "./definitions";
import { byName, isSettingName } from "./document";
import { environmentCopies } from "./from-environment";
import { lockOf, usedOnce } from "./locks";
import { settingsReadOnly } from "./screen-guard";
import { refusedSentence, SETTINGS_READ_ONLY_SENTENCES, STORE_FAILING, STORE_UNREAD } from "./screen-sentences";
import { mayBeShown, shownSentence } from "./shown";
import {
  installedStoredSettings,
  type JudgedVersion,
  type SettingsSnapshot,
  type StoredSettingsService,
} from "./stored";
import { judgeStoredText } from "./stored-source";
import { unknownSettingSentence } from "./unknown";
import { modelConfig, type Problems, problemsOf } from "./validate";
import { environmentText, launcherMcpUrl, readSetting } from "./values";
import { WAIT_MS, within } from "./wait";
import { settingsWarnings } from "./warnings";

/** The settings whose value in force is not what the environment of this process holds under their name. */
const READERS: Partial<Record<SettingName, () => string | undefined>> = {
  // Read through its one reader, which trims it and answers `invalid` for a mode it does not know.
  NEXT_PUBLIC_AUTH_PROVIDER: () => (authProviderValue()?.trim() ? authProviderSetting() : undefined),
  // Both were written into Studio when it was built (next.config.ts), whatever the environment says now.
  BASE_PATH: getBasePath,
  NEXT_PUBLIC_MONACO_VS_PATH: () => process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH,
};

/** The settings whose default depends on the model provider, each with its default for every provider. */
const PROVIDER_DEFAULTS: Partial<Record<SettingName, Readonly<Record<string, string | null>>>> = {
  LLM_MODEL: DEFAULT_MODELS,
  LLM_API_URL: Object.fromEntries(PROVIDERS.map((provider) => [provider, ownAddress(provider)])),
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

/** The number in use now for a variable whose reader limits or replaces what it cannot use, asked of that reader. */
const NUMBERS_IN_USE: ReadonlyMap<string, () => number> = new Map<string, () => number>([
  ["AGENT_MODEL_TURN_TIMEOUT_MS", () => agentModelTurnTimeoutMs()],
  ...(Object.keys(BUCKETS) as RateLimitBucket[]).flatMap((bucket): [string, () => number][] => {
    const spec = BUCKETS[bucket];
    if ("max" in spec) return [];
    return [
      [spec.maxVar, () => limitFor(bucket).max],
      [spec.windowVar, () => limitFor(bucket).windowSeconds],
    ];
  }),
]);

/** Why the agent and MCP leave users' connections alone whatever their switch says, or null. */
function ownConnectionsHold(): string | null {
  const hold = agentHold();
  return hold && `Without effect while ${hold.variable} holds the agent off`;
}

/** Why a value has no effect here, asked of the code that holds the feature off or reads the value. */
const HOLDS: Partial<Record<SettingName, () => string | null>> = {
  LIBREDB_AGENT_ENABLED: () => agentHold()?.problem ?? null,
  LIBREDB_AI_ON_USER_CONNECTIONS: ownConnectionsHold,
  LIBREDB_MCP_ENABLED: () => mcpHold()?.problem ?? null,
  STORAGE_PROVIDER: storageProviderProblem,
};

/**
 * What the row of such a number says where its variable is not the one in use, or null. It is no problem of the stored
 * values (./validate.ts), so it holds up no save.
 */
function otherNumberSentence(name: SettingName): string | null {
  const text = environmentText(name);
  const inUse = NUMBERS_IN_USE.get(name)?.();
  if (text === undefined || inUse === undefined || Number(text) === inUse) return null;
  return shownSentence(`Studio uses ${inUse} instead of this value.`, name);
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

/** Whether Studio answers its readers from the stored value of `name`. */
function storedInForce(name: EditableSettingName): boolean {
  return readSetting(name).from === "store" && lockOf(name) === null;
}

/** The names and texts of the newest record in the store, in force or not. */
export function newestValues({ held, refused }: SettingsSnapshot): Readonly<Record<string, string>> {
  return (refused === null ? held?.values : refused.shown) ?? {};
}

/**
 * One side of a stored setting as the page gets it: the text as a save would store it, so that nobody approves another
 * one than they read, or why a save cannot take it over.
 */
function sideOf(name: EditableSettingName, text: string | undefined): readonly [string | null, string | null] {
  if (text === undefined) return [null, null];
  const judged = judgeStoredText(name, text);
  return judged.text === null
    ? [null, `its value cannot be used, and is not shown here. ${judged.problem}`]
    : [judged.text, null];
}

/** Whether a row shows the text that `name`, no secret, has with `values` in the store and the environment before them. */
export function isShownWith(name: EditableSettingName, values: Readonly<Record<string, string>>): boolean {
  const variable = environmentText(name);
  return variable === undefined ? sideOf(name, values[name])[1] === null : mayBeShown(variable);
}

function storedValue(name: EditableSettingName, snapshot: SettingsSnapshot): StoredValue | null {
  const newest = newestValues(snapshot)[name];
  const own = snapshot.held?.values[name];
  if (newest === undefined && own === undefined) return null;
  const [value, valueLeftOut] = sideOf(name, newest);
  const [held, heldLeftOut] = sideOf(name, own);
  return { value, valueLeftOut, held, heldLeftOut, inForce: storedInForce(name), usedOnce: usedOnce(name) };
}

/**
 * Whether the store has a secret of this name. A record Studio did not sign vouches for none, but over a refused one a
 * sealed row counts too: a decision that types no key can delete it, whoever named it.
 */
export function storesSecret(name: EditableSettingName, { held, refused, sealed }: SettingsSnapshot): boolean {
  const places = [held?.secrets, refused?.genuine?.secrets, refused === null ? undefined : sealed];
  return places.some((secrets) => secrets?.[name] !== undefined);
}

/** `storedValue` of a secret, whose name alone stands in a record. */
function storedSecret(name: EditableSettingName, snapshot: SettingsSnapshot): StoredValue | null {
  if (!storesSecret(name, snapshot)) return null;
  const unseen = { value: null, valueLeftOut: null, held: null, heldLeftOut: null };
  return { ...unseen, inForce: storedInForce(name), usedOnce: usedOnce(name) };
}

/** What the rows of one answer share. */
interface Facts {
  readonly generated: ReadonlySet<SettingName>;
  /** Null on a server that stores no settings. */
  readonly snapshot: SettingsSnapshot | null;
  /** What is wrong with the values in force. */
  readonly problems: Problems;
  readonly copies: ReadonlyMap<EditableSettingName, EnvironmentCopy>;
}

type EditedColumns = Pick<SettingRow, "source" | "value" | "isSet" | "lockedBy" | "stored" | "copy" | "problem">;

/** What the row of a setting the page edits says of its value, the default where neither side has one. */
function editedColumns(
  name: EditableSettingName,
  { secret, default: byDefault }: Pick<SettingRow, "secret" | "default">,
  facts: Facts,
): EditedColumns {
  const { snapshot } = facts;
  const refusal = facts.problems[name];
  const problem = refusal === undefined ? otherNumberSentence(name) : shownSentence(refusal);
  const stored = snapshot && (secret ? storedSecret : storedValue)(name, snapshot);
  const known = { lockedBy: lockOf(name), stored, copy: facts.copies.get(name) ?? null, problem };
  const reading = readSetting(name);
  if (reading.from === "default") {
    return { ...known, source: byDefault === null ? "unset" : "default", value: byDefault, isSet: false };
  }
  // A text that cannot be used has a problem of its own, with what to type; a secret has no text in the record.
  if (reading.from === "unknown" && (reading.reason !== "invalid" || problem === null)) {
    const unknown = unknownSettingSentence(name, reading.reason);
    return { ...known, source: "unknown", value: null, isSet: false, problem: unknown };
  }
  if (reading.from === "unknown" || reading.from === "store")
    return { ...known, source: "store", value: known.stored?.held ?? null, isSet: true };
  const value = !secret && mayBeShown(reading.text) ? reading.text : null;
  return { ...known, source: reading.from, value, isSet: true };
}

/** The default of `name` where it is no constant: the address the launcher gave, unless that may hold a password. */
function givenDefault(name: SettingName): string | null {
  const given = name === "LIBREDB_MCP_URL" ? launcherMcpUrl() : null;
  return given !== null && mayBeShown(given) ? given : null;
}

function listedRow(setting: ListedSetting, facts: Facts): SettingRow {
  const { name } = setting;
  const defaultsByProvider = PROVIDER_DEFAULTS[name] ?? null;
  const byDefault =
    defaultsByProvider?.[providerInEffect()] ?? DEFAULTS[name] ?? RATE_LIMIT_DEFAULTS.get(name) ?? givenDefault(name);
  const secret = setting.class === "secret";
  const hold = HOLDS[name]?.() ?? null;
  const held = hold === null ? null : { problem: shownSentence(`${hold}.`) };
  const row = {
    name,
    group: setting.group,
    label: setting.label,
    help: setting.help,
    secret,
    default: byDefault,
    defaultsByProvider,
    fixedAtBuild: setting.fixedAtBuild ?? false,
    control: setting.control ?? null,
    needsRecentSignIn: setting.control !== undefined && decidesAboutASecret(name),
  };
  if (isEditableSetting(name)) return { ...row, ...editedColumns(name, row, facts), ...held };
  const set = unlessBlank(READERS[name] === undefined ? process.env[name] : READERS[name]());
  const edited = { lockedBy: null, stored: null, copy: null, problem: otherNumberSentence(name), ...held };
  if (set === null) {
    return { ...row, ...edited, source: byDefault === null ? "unset" : "default", value: byDefault, isSet: false };
  }
  return {
    ...row,
    ...edited,
    source: facts.generated.has(name) ? "generated" : "environment",
    // The browser's scripts hold what the build wrote, so there is nothing to keep back.
    value: !secret && (row.fixedAtBuild || mayBeShown(set)) ? set : null,
    isSet: true,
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
    control: null,
    needsRecentSignIn: false,
    lockedBy: null,
    stored: null,
    copy: null,
    problem: null,
  };
}

/** The two variables of each sample the distribution ships, named after its engine as the catalog names it, in use or not. */
function sampleRows(): SettingRow[] {
  return SAMPLE_ORDER.flatMap((engine) => {
    const name = servedEngines().get(engine)?.displayName ?? notInUseEngines().get(engine)?.name ?? engine;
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

/**
 * The names this version does not edit in the values and the secrets of a record, and over a refused one of every sealed
 * row too, since starting over deletes those that no record names as well.
 */
function unknownNames({ held, refused, sealed }: SettingsSnapshot): string[] {
  const records = [held?.values, held?.secrets, refused?.genuine?.values, refused?.genuine?.secrets, refused?.shown];
  const rows = refused === null ? [] : Object.keys(sealed).filter(isSettingName);
  const names = new Set([...records.flatMap((record) => Object.keys(record ?? {})), ...rows]);
  return [...names].filter((name) => !isEditableSetting(name)).toSorted(byName);
}

function recordOf(snapshot: SettingsSnapshot): SettingsRecord {
  const { held, storeVersion: version, refused, failing } = snapshot;
  const known = {
    version,
    heldVersion: held?.version ?? null,
    at: null,
    by: null,
    reason: null,
    unknownNames: unknownNames(snapshot),
  };
  if (refused !== null) {
    const { reason, genuine } = refused;
    const refusal = refusedSentence(reason, held?.version ?? 0, version);
    const sentence = failing ? `${refusal} ${STORE_FAILING}` : refusal;
    return { ...known, state: "refused", at: genuine?.at ?? null, by: genuine?.by ?? null, reason, sentence };
  }
  if (held === null) return { ...known, state: "unread", sentence: STORE_UNREAD };
  const sentence = failing ? STORE_FAILING : null;
  return { ...known, state: held.version === 0 ? "empty" : "applied", at: held.at, by: held.by, sentence };
}

const NO_RECORD: SettingsRecord = {
  state: "none",
  version: 0,
  heldVersion: null,
  at: null,
  by: null,
  reason: null,
  sentence: null,
  unknownNames: [],
};

/** The service of a server that stores settings. The boot installs it wherever the page can save (./screen-guard.ts). */
export function storedSettings(): StoredSettingsService {
  const service = installedStoredSettings();
  if (service === null) throw new Error("The stored settings service is not installed.");
  return service;
}

/** The store as the warnings ask it. */
const STORE: Pick<SettingsStore, "storeRoleIsSuperuser"> = {
  storeRoleIsSuperuser: async () => ((await getStorageProvider()) as SettingsStore).storeRoleIsSuperuser(),
};

/** How many versions the page lists. */
const HISTORY_MAX = 20;

/** How often one answer asks for a list that ends in the version this Studio read. */
const HISTORY_TRIES = 3;

function historyLine(judged: JudgedVersion): HistoryLine {
  const { version, kind: state } = judged;
  if (judged.kind !== "genuine") {
    return { version, state, at: null, by: null, action: null, wentBackTo: null, changed: [] };
  }
  const { at, by, action, wentBackTo = null, changed } = judged.document;
  return { version, state, at, by, action, wentBackTo, changed };
}

/** The state of a feature that `sentence` keeps off, null for one that is on. */
function stateOf(sentence: string | null): FeatureState {
  return { on: sentence === null, sentence: sentence === null ? null : shownSentence(sentence) };
}

/**
 * The sentence a question with `config` is refused with before it is sent, or null. Of what is
 * settled on the page itself it says only what is wrong.
 */
function refusalOf(config: () => LLMConfig): string | null {
  try {
    validateConfig(config());
    return null;
  } catch (error) {
    return (error as LLMConfigError).missing ?? (error as Error).message;
  }
}

/**
 * What stops every question to the AI model, or null. A variable whose text its reader hands on, though no call can
 * succeed with it, has the sentence of its row.
 */
function modelProblem({ LLM_API_URL: address, LLM_API_KEY: key }: Problems): string | null {
  const refusal = refusalOf(modelConfig) ?? address ?? null;
  if (refusal !== null || key === undefined) return refusal;
  // The example text in place of a key matters only to a provider that is not asked without one.
  return refusalOf(() => ({ ...modelConfig(), apiKey: undefined })) === null ? null : key;
}

/** What stops the agent alone once the model can be asked, or null: a context window it does not start with. */
function windowProblem(): string | null {
  const total = validContextWindow(modelConfig());
  if (total === undefined || windowRange(total) !== "too-small") return null;
  return windowRangeSentence({ total, basis: "setting" });
}

/**
 * What GET /api/agent/config tells of the agent, with what stops every question once it is available; nothing where its
 * switch keeps it off, which the page has itself.
 */
function agentState(agent: AgentAvailability, ai: string | null): FeatureState {
  if (agent.available) return stateOf(ai ?? windowProblem());
  return agent.reason === "OPERATOR_DISABLED" ? { on: false, sentence: null } : stateOf(agent.detail);
}

/** What GET /api/mcp/token tells of MCP; nothing where all that keeps it off is its switch. */
function mcpState(): FeatureState {
  const { state, problems } = mcpChannelStatus();
  const switchedOff = state === "off" && mcpHold() === null && problems.length === 1;
  if (state === "ready" || switchedOff) return { on: state === "ready", sentence: null };
  const sentence = problems.map((problem) => problem.replace(/\.$/, "")).join("; ");
  return { on: false, sentence: shownSentence(`${sentence}.`) };
}

/** What an answer needs that is waited for. */
interface Awaited {
  readonly warnings: readonly SettingsWarning[];
  readonly agent: AgentAvailability;
  /** The newest in the store; null from one that did not answer. */
  readonly versions: readonly JudgedVersion[] | null;
}

/**
 * The answer from one snapshot; null for a server that stores no settings. It waits for nothing, because the rows and
 * the states ask the readers too and those read what the service holds at that moment.
 */
function answerFrom(
  snapshot: SettingsSnapshot | null,
  { warnings, agent, versions }: Awaited,
  session: UserPayload,
): SettingsAnswer {
  const reason = settingsReadOnly();
  const problems = problemsOf(snapshot?.held?.values ?? {});
  const copies = snapshot === null ? new Map() : environmentCopies(snapshot, problems);
  const facts: Facts = { generated: generatedSecrets(), snapshot, problems, copies };
  const ai = modelProblem(problems);
  const known = [...SETTINGS.map((setting) => listedRow(setting, facts)), ...sampleRows()];
  return {
    readOnly: reason && { reason, sentence: SETTINGS_READ_ONLY_SENTENCES[reason] },
    record: snapshot === null ? NO_RECORD : recordOf(snapshot),
    signedInRecently: signedInRecently(session),
    states: { ai: stateOf(ai), agent: agentState(agent, ai), mcp: mcpState() },
    warnings,
    history: versions && versions.map(historyLine),
    settings: [...known, ...packageRows(new Set(known.map(({ name }) => name)))],
  };
}

/** The agent's availability, or null where the directory of its ledger did not answer in time. */
function agentInTime(): Promise<AgentAvailability | null> {
  // It never fails by itself, so what is caught here is the limit.
  return within(resolveAgentAvailability(), WAIT_MS).catch(() => null);
}

/** Whether the readers answer from the same rows in both, so that what was asked with `a` still holds with `b`. */
function hasSameRows(a: SettingsSnapshot, b: SettingsSnapshot): boolean {
  return a.held === b.held && a.refused === b.refused && a.sealed === b.sealed;
}

/**
 * The answer from what the service holds once everything else is known, for a store that `answered` or did not. The
 * agent's availability waits for a directory and reads the settings before that, and the versions are a read of their
 * own, so both are asked again where another request read the store meanwhile. Where another replica saved meanwhile, the
 * store is read again first, and a list that never agrees is left out: one answer never holds two versions. A directory
 * that did not answer in time is not asked again, and what is known without it is read together with the rows.
 */
async function answerAsHeld(answered: boolean, session: UserPayload): Promise<SettingsAnswer> {
  const service = storedSettings();
  const warnings = await settingsWarnings(answered ? STORE : null);
  let answers = answered;
  let disagreed = 0;
  let isLedgerSilent = false;
  for (;;) {
    const before = service.snapshot();
    // oxlint-disable-next-line no-await-in-loop -- asked again only where the rows changed under the answer.
    const [agent, versions]: [AgentAvailability | null, readonly JudgedVersion[] | null] = await Promise.all([
      isLedgerSilent ? null : agentInTime(),
      answers && disagreed < HISTORY_TRIES ? service.versions(HISTORY_MAX) : null,
    ]);
    isLedgerSilent = agent === null;
    const snapshot = service.snapshot();
    if (!hasSameRows(before, snapshot)) continue;
    if (versions !== null && (versions[0]?.version ?? 0) !== snapshot.storeVersion) {
      disagreed += 1;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      answers = await service.readNow();
      continue;
    }
    const awaited = { warnings, agent: agent ?? availabilityWhileLedgerIsSilent(WAIT_MS), versions };
    return answerFrom({ ...snapshot, failing: snapshot.failing || !answers }, awaited, session);
  }
}

/** The answer after a save on a server that stores settings: the service has read the store again already. */
export function answerInMemory(session: UserPayload): Promise<SettingsAnswer> {
  return answerAsHeld(!storedSettings().snapshot().failing, session);
}

/**
 * The answer of GET. It reads the store afresh, since the page names the version it shows as the base of the next save;
 * from a store that is not answering it takes what was read last, at once.
 */
export async function settingsAnswer(session: UserPayload): Promise<SettingsAnswer> {
  if (settingsReadOnly() !== null) {
    const agent = (await agentInTime()) ?? availabilityWhileLedgerIsSilent(WAIT_MS);
    return answerFrom(null, { warnings: [], agent, versions: [] }, session);
  }
  const service = storedSettings();
  const answered = !service.snapshot().failing && (await service.readNow());
  return answerAsHeld(answered, session);
}
