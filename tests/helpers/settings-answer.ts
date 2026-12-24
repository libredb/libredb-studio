/** Answers of GET and POST /api/admin/settings as the page's tests make them up, typed by src/lib/settings/answer.ts. */
import type { SettingRow, SettingsAnswer, SettingsRecord, StoredValue } from "@/lib/settings/answer";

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
    lockedBy: null,
    stored: null,
    problem: null,
    ...row,
  };
}

/** Both sides of a stored setting; a side can be saved again as it stands unless `stored` says why not. */
export function storedValue(stored: Partial<StoredValue>): StoredValue {
  return { value: null, valueLeftOut: null, held: null, heldLeftOut: null, inForce: true, ...stored };
}

/** What a server holds of the two file limits, by name: a text saved on the page, or one in the environment. */
export interface Limits {
  readonly saved?: Readonly<Record<string, string>>;
  readonly environment?: Readonly<Record<string, string>>;
}

function limitRow(name: string, label: string, off: string, { saved, environment }: Limits): SettingRow {
  const held = saved?.[name];
  const variable = environment?.[name];
  const stored = held === undefined ? null : storedValue({ value: held, held, inForce: variable === undefined });
  const value = variable ?? held ?? "2147483648";
  let source: SettingRow["source"] = "default";
  if (held !== undefined) source = "store";
  if (variable !== undefined) source = "environment";
  return settingRow({
    name,
    group: "file-limits",
    label,
    source,
    value,
    isSet: source !== "default",
    default: "2147483648",
    control: { kind: "number", min: 1, max: null, zero: off, unit: "bytes" },
    lockedBy: variable === undefined ? null : name,
    stored,
  });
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
    warnings: [],
    settings: limitRows(),
    ...answer,
  };
}
