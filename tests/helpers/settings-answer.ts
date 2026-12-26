/** Answers of GET and POST /api/admin/settings as the page's tests make them up, typed by src/lib/settings/answer.ts. */
import type {
  EnvironmentCopy,
  HistoryLine,
  RevertChange,
  RevertPreview,
  SettingControl,
  SettingRow,
  SettingsAnswer,
  SettingsRecord,
  StoredValue,
} from "@/lib/settings/answer";
import { decidesAboutASecret } from "@/lib/settings/definitions";

export const SETTINGS_PATH = "/api/admin/settings";
export const REVERT_PATH = "/api/admin/settings/revert";
export const COPY_PATH = "/api/admin/settings/copy";
export const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
export const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";

export function settingRow(row: Partial<SettingRow> & Pick<SettingRow, "name" | "group" | "label">): SettingRow {
  return {
    help: `What ${row.label} does.`,
    secret: false,
    source: "unset",
    value: null,
    isSet: false,
    default: null,
    defaultsByProvider: null,
    fixedAtBuild: false,
    control: null,
    needsRecentSignIn: false,
    lockedBy: null,
    stored: null,
    copy: null,
    problem: null,
    ...row,
  };
}

/** A setting whose variable is set and which `copy` says how to copy: by default the store holds nothing of it. */
export function environmentRow({
  copy,
  ...row
}: Omit<Partial<SettingRow>, "copy"> &
  Pick<SettingRow, "name" | "group" | "label"> & { readonly copy?: Partial<EnvironmentCopy> }): SettingRow {
  return settingRow({
    source: "environment",
    isSet: true,
    lockedBy: row.name,
    control: { kind: "text" },
    needsRecentSignIn: decidesAboutASecret(row.name),
    copy: { stored: "none", problem: null, removable: false, ...copy },
    ...row,
  });
}

/** Both sides of a stored setting; a side can be saved again as it stands unless `stored` says why not. */
export function storedValue(stored: Partial<StoredValue>): StoredValue {
  return { value: null, valueLeftOut: null, held: null, heldLeftOut: null, inForce: true, usedOnce: null, ...stored };
}

/** What a server holds of the settings of a card, by name: a text saved on the page, or one in the environment. */
export interface Limits {
  readonly saved?: Readonly<Record<string, string>>;
  readonly environment?: Readonly<Record<string, string>>;
}

type EditedSetting = Pick<SettingRow, "name" | "group" | "label"> & {
  readonly default: string;
  readonly control: SettingControl;
};

function editedRow(setting: EditedSetting, { saved, environment }: Limits): SettingRow {
  const { name } = setting;
  const held = saved?.[name];
  const variable = environment?.[name];
  const usedOnce = variable === undefined ? null : `${name} is gone from the environment`;
  const stored =
    held === undefined ? null : storedValue({ value: held, held, inForce: variable === undefined, usedOnce });
  const value = variable ?? held ?? setting.default;
  let source: SettingRow["source"] = "default";
  if (held !== undefined) source = "store";
  if (variable !== undefined) source = "environment";
  return settingRow({
    ...setting,
    source,
    value,
    isSet: source !== "default",
    lockedBy: variable === undefined ? null : name,
    stored,
  });
}

function limitRow(name: string, label: string, off: string, limits: Limits): SettingRow {
  const control = { kind: "number", min: 1, max: null, zero: off, unit: "bytes" } as const;
  return editedRow({ name, group: "file-limits", label, default: "2147483648", control }, limits);
}

/** The limit of the AI requests and its window. */
export function rateLimitRows(limits: Limits = {}): SettingRow[] {
  const group = "rate-limits";
  const requests = { kind: "number", min: 1, max: 1_000_000, zero: "no limit", unit: "requests" } as const;
  const window = { kind: "number", min: 1, max: 86_400, zero: null, unit: "s" } as const;
  return [
    { name: "RATE_LIMIT_AI_MAX", group, label: "AI requests", default: "20", control: requests } as const,
    {
      name: "RATE_LIMIT_AI_WINDOW_SEC",
      group,
      label: "Window of AI requests",
      default: "60",
      control: window,
    } as const,
  ].map((setting) => editedRow(setting, limits));
}

/** The limit of the failed sign-ins of one address, which is counted in attempts. */
export function signInLimitRow(limits: Limits = {}): SettingRow {
  const control = { kind: "number", min: 3, max: 1_000_000, zero: "no limit", unit: "attempts" } as const;
  const setting = {
    name: "RATE_LIMIT_LOGIN_MAX",
    group: "rate-limits",
    label: "Failed sign-ins",
    default: "5",
  } as const;
  return editedRow({ ...setting, control }, limits);
}

/** How long a new MCP token stays valid, which is counted in days. */
export function tokenLifetimeRow(limits: Limits = {}): SettingRow {
  const control = { kind: "number", min: 1, max: 365, zero: null, unit: "days" } as const;
  const setting = { name: "LIBREDB_MCP_TOKEN_TTL_DAYS", group: "mcp", label: "Token lifetime", default: "30" } as const;
  return editedRow({ ...setting, control }, limits);
}

export function limitRows(limits: Limits = {}): SettingRow[] {
  return [
    limitRow(DOWNLOAD, "Largest download", "downloads are off", limits),
    limitRow(UPLOAD, "Largest upload", "uploads are off", limits),
  ];
}

/** The four settings of the agent that the page edits, in another order than the card shows them. */
export function agentRows(limits: Limits = {}): SettingRow[] {
  const group = "agent";
  const time = { kind: "number", min: 1, max: 179_999, zero: null, unit: "ms" } as const;
  const control = { kind: "switch" } as const;
  const settings = [
    { name: "AGENT_MODEL_TURN_TIMEOUT_MS", group, label: "Model call timeout", default: "90000", control: time },
    { name: "LIBREDB_AGENT_THREAD_CONTEXT", group, label: "Conversation context", default: "true", control },
    { name: "LIBREDB_AI_ON_USER_CONNECTIONS", group, label: "AI on users' connections", default: "false", control },
    { name: "LIBREDB_AGENT_ENABLED", group, label: "Agent", default: "true", control },
  ] as const;
  return settings.map((setting) => editedRow(setting, limits));
}

/** What a server holds of MCP: texts saved on the page, the environment, the launcher's address and what holds MCP off. */
export interface Mcp extends Limits {
  readonly launcher?: string;
  readonly hold?: string;
}

export const MCP_ENABLED = "LIBREDB_MCP_ENABLED";
export const MCP_ADDRESS = "LIBREDB_MCP_URL";
export const MCP_LABEL = "LIBREDB_MCP_TOKEN_LABEL";
export const MCP_LIFETIME = "LIBREDB_MCP_TOKEN_TTL_DAYS";

/** The four rows of MCP in the order of the server. */
export function mcpRows({ launcher, hold, ...limits }: Mcp = {}): SettingRow[] {
  const row = (name: string, label: string, control: SettingControl, byDefault: string | null) => {
    const { default: _none, ...known } = editedRow({ name, group: "mcp", label, default: "", control }, limits);
    const isGiven = known.isSet;
    return {
      ...known,
      needsRecentSignIn: decidesAboutASecret(name),
      default: byDefault,
      value: isGiven ? known.value : byDefault,
      source: isGiven || byDefault !== null ? known.source : ("unset" as const),
    };
  };
  const enabled = row(MCP_ENABLED, "MCP server", { kind: "switch" }, "false");
  const address = row(MCP_ADDRESS, "MCP address", { kind: "address" }, launcher ?? null);
  return [
    hold === undefined
      ? enabled
      : {
          ...enabled,
          lockedBy: enabled.lockedBy ?? hold,
          stored: enabled.stored && { ...enabled.stored, inForce: false, usedOnce: `${hold} is off` },
          problem: `${hold} is on, so MCP stays off.`,
        },
    launcher === undefined || address.isSet ? address : { ...address, source: "launcher", isSet: true },
    row(MCP_LABEL, "Token label", { kind: "text" }, null),
    tokenLifetimeRow(limits),
  ];
}

/** What a server holds of the AI model: texts saved on the page, whether a key is saved, and the environment. */
export interface Model {
  readonly saved?: Readonly<Record<string, string>>;
  readonly key?: boolean;
  readonly environment?: Readonly<Record<string, string>>;
}

const MODELS = { gemini: "gemini-2.5-flash", openai: "gpt-4o", ollama: "llama3.2", custom: "gpt-3.5-turbo" };
const ADDRESSES = {
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openai: "https://api.openai.com/v1",
  ollama: "http://localhost:11434/v1",
  custom: null,
};

/** The six rows of the AI model. A key in the environment locks the provider and the address, as on the server. */
export function modelRows({ saved = {}, key = false, environment = {} }: Model = {}): SettingRow[] {
  const provider = (environment.LLM_PROVIDER ?? saved.LLM_PROVIDER ?? "gemini") as keyof typeof MODELS;
  const row = (name: string, label: string, control: SettingRow["control"], byDefault: string | null) => {
    const variable = environment[name];
    const isDestination = name === "LLM_PROVIDER" || name === "LLM_API_URL";
    const lockedByKey = isDestination && environment.LLM_API_KEY !== undefined;
    const lockedBy = variable !== undefined ? name : lockedByKey ? "LLM_API_KEY" : null;
    const secret = control?.kind === "secret";
    const text = secret ? undefined : saved[name];
    const isStored = secret ? key : text !== undefined;
    const inForce = isStored && lockedBy === null;
    const gone = [...(lockedByKey ? ["LLM_API_KEY"] : []), ...(variable === undefined ? [] : [name])];
    const usedOnce =
      gone.length === 0 ? null : `${gone.join(" and ")} ${gone.length === 1 ? "is" : "are"} gone from the environment`;
    let source: SettingRow["source"] = byDefault === null ? "unset" : "default";
    if (inForce) source = "store";
    if (variable !== undefined) source = "environment";
    return settingRow({
      name,
      group: "ai",
      label,
      secret,
      source,
      value: secret ? null : (variable ?? (inForce ? text : byDefault) ?? null),
      isSet: inForce || variable !== undefined,
      default: byDefault,
      control,
      needsRecentSignIn: decidesAboutASecret(name),
      lockedBy,
      stored: isStored ? storedValue({ value: text ?? null, held: text ?? null, inForce, usedOnce }) : null,
    });
  };
  return [
    row("LLM_PROVIDER", "Model provider", { kind: "choice", values: Object.keys(MODELS) }, "gemini"),
    row("LLM_API_KEY", "API key", { kind: "secret" }, null),
    { ...row("LLM_MODEL", "Model", { kind: "text" }, MODELS[provider]), defaultsByProvider: MODELS },
    { ...row("LLM_API_URL", "API address", { kind: "address" }, ADDRESSES[provider]), defaultsByProvider: ADDRESSES },
    row("LLM_MODEL_EFFORT", "Reasoning effort", { kind: "choice", values: ["none", "low", "high"] }, null),
    row(
      "LLM_CONTEXT_WINDOW",
      "Context window",
      { kind: "number", min: 1, max: null, zero: null, unit: "tokens" },
      null,
    ),
  ];
}

export function settingsRecord(record: Partial<SettingsRecord> = {}): SettingsRecord {
  return {
    state: "applied",
    version: 3,
    heldVersion: record.version ?? 3,
    at: "2026-12-24T11:02:41.518Z",
    by: "admin@example.com",
    reason: null,
    sentence: null,
    unknownNames: [],
    ...record,
  };
}

export function settingsAnswer(answer: Partial<SettingsAnswer> = {}): SettingsAnswer {
  return {
    readOnly: null,
    record: settingsRecord(),
    signedInRecently: true,
    states: {
      ai: { on: true, sentence: null },
      agent: { on: true, sentence: null },
      mcp: { on: true, sentence: null },
    },
    warnings: [],
    history: [],
    settings: limitRows(),
    ...answer,
  };
}

/** A version as this Studio saved it, unless `line` says otherwise. */
export function historyLine(line: Partial<HistoryLine> & Pick<HistoryLine, "version">): HistoryLine {
  return {
    state: "genuine",
    at: "2026-12-24T11:02:41.518Z",
    by: "ada@example.com",
    action: "save",
    wentBackTo: null,
    changed: [UPLOAD],
    ...line,
  };
}

/** A version nobody vouches for. */
export function strangeLine(version: number, state: "changed" | "newer"): HistoryLine {
  return { version, state, at: null, by: null, action: null, wentBackTo: null, changed: [] };
}

export function revertChange(change: Partial<RevertChange> & Pick<RevertChange, "name">): RevertChange {
  return { label: null, now: null, after: null, shown: true, lockedBy: null, ...change };
}

/** What going back from version 3 to version 1 changes: the limit for uploads. */
export function revertPreview(preview: Partial<RevertPreview> = {}): RevertPreview {
  return {
    version: 1,
    at: "2026-12-24T09:00:00.000Z",
    by: "ada@example.com",
    base: 3,
    nowKnown: true,
    changes: [revertChange({ name: UPLOAD, label: "Largest upload", now: "7", after: "5" })],
    key: "none",
    mcpLabel: "none",
    problems: {},
    needsRecentSignIn: false,
    ...preview,
  };
}
