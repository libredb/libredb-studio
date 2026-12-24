/** Answers of GET and POST /api/admin/settings as the page's tests make them up, typed by src/lib/settings/answer.ts. */
import type { SettingControl, SettingRow, SettingsAnswer, SettingsRecord, StoredValue } from "@/lib/settings/answer";

export const SETTINGS_PATH = "/api/admin/settings";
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

/** Both sides of a stored setting; a side can be saved again as it stands unless `stored` says why not. */
export function storedValue(stored: Partial<StoredValue>): StoredValue {
  return { value: null, valueLeftOut: null, held: null, heldLeftOut: null, inForce: true, ...stored };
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
  const stored = held === undefined ? null : storedValue({ value: held, held, inForce: variable === undefined });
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
