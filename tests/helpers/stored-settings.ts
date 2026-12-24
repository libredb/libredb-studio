/**
 * A stand-in for the stored settings service, put where src/lib/settings/values.ts looks for the real one.
 *
 * It answers only what the test gave it: a text is a stored value, null is a setting the store holds nothing for,
 * `{ unknown: reason }` is one whose value is not known, and a name the test did not give is an error, so no reader is
 * served by accident. Only the rate limits, which every route reads before its own work, are then settings the store
 * holds nothing for. In place of values a reason makes every setting unknown for it. It counts the calls of
 * `upToDate()` (`settingsChecks`), and each of them runs `onCheck` a turn of the event loop later, before it resolves:
 * what a test changes there reaches only a caller that waited for the check.
 */
import type { EditableSettingName, McpSettingName } from "@/lib/settings/definitions";
import {
  lockedBy,
  type SettingReading,
  STORED_SETTINGS_KEY,
  type StoredSettingsReader,
  type UnknownReason,
} from "@/lib/settings/values";

export type StoredTexts = Readonly<
  Partial<Record<EditableSettingName, string | null | { readonly unknown: UnknownReason }>>
>;

/** A store that holds nothing for the AI model, for code that reads the model's settings on its way. */
export const NOTHING_FOR_THE_MODEL = {
  LLM_PROVIDER: null,
  LLM_API_KEY: null,
  LLM_MODEL: null,
  LLM_API_URL: null,
  LLM_MODEL_EFFORT: null,
  LLM_CONTEXT_WINDOW: null,
} as const satisfies StoredTexts;

/** The settings of the AI model. */
export type ModelSettingName = keyof typeof NOTHING_FOR_THE_MODEL;

/** A store that holds nothing for the agent, for code that asks whether it runs. */
export const NOTHING_FOR_THE_AGENT = {
  ...NOTHING_FOR_THE_MODEL,
  LIBREDB_AGENT_ENABLED: null,
  LIBREDB_AGENT_THREAD_CONTEXT: null,
  AGENT_MODEL_TURN_TIMEOUT_MS: null,
} as const;

/** A store that holds nothing for MCP, for code that reads the status of MCP on its way. */
export const NOTHING_FOR_MCP: Readonly<Record<McpSettingName, null>> = {
  LIBREDB_MCP_ENABLED: null,
  LIBREDB_MCP_URL: null,
  LIBREDB_MCP_TOKEN_LABEL: null,
  LIBREDB_MCP_TOKEN_TTL_DAYS: null,
};

const holder = globalThis as { [STORED_SETTINGS_KEY]?: StoredSettingsReader };

let checks = 0;

/** How often `upToDate()` was called since the last `useStoredSettings`. */
export function settingsChecks(): number {
  return checks;
}

/** Installs the stand-in and answers the function that takes it off again; a second one beside it is refused. */
export function useStoredSettings(
  stored: StoredTexts | UnknownReason,
  onCheck: () => void = () => undefined,
): () => void {
  if (holder[STORED_SETTINGS_KEY] !== undefined) throw new Error("Stored settings are installed already.");
  checks = 0;
  const standIn: StoredSettingsReader = {
    read: (name): SettingReading => {
      if (typeof stored === "string") return { from: "unknown", reason: stored };
      const text = stored[name];
      if (text === undefined && !name.startsWith("RATE_LIMIT_")) {
        throw new Error(`The test gave no stored value for ${name}.`);
      }
      if (text === undefined || text === null) return { from: "default" };
      return typeof text === "string" ? { from: "store", text } : { from: "unknown", reason: text.unknown };
    },
    variableBefore: lockedBy,
    upToDate: async () => {
      checks += 1;
      await new Promise<void>((resolve) => setImmediate(resolve));
      onCheck();
    },
  };
  holder[STORED_SETTINGS_KEY] = standIn;
  return () => {
    if (holder[STORED_SETTINGS_KEY] === standIn) delete holder[STORED_SETTINGS_KEY];
  };
}
