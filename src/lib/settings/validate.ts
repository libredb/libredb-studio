/**
 * What is wrong with a set of stored values, asked of the page's own rule for each text (./accepted.ts) and then of the
 * readers that would use them. So a save is judged by the code that reads it afterwards, the environment before the
 * stored value as always. The rate limiter refuses no text, so its settings have the page's rule alone.
 */
import { downloadMaxBytes } from "@/lib/api/object-download";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { DEFAULT_PROVIDER, httpAddress, providerOf, PROVIDERS } from "@/lib/llm/model-defaults";
import type { LLMConfig } from "@/lib/llm/types";
import { resolveConfig, validContextWindow, validModelEffort } from "@/lib/llm/utils/config";
import {
  MCP_ENABLED_INVALID_MESSAGE,
  type McpSetting,
  readMcpSwitch,
  readMcpTokenTtlDays,
  readMcpUrl,
} from "@/lib/mcp/config";
import { EDITABLE_SETTINGS, type EditableSettingName } from "./definitions";
import { lockOf } from "./locks";
import { settingsReadOnly } from "./screen-guard";
import { judgeStoredText, storedSource } from "./stored-source";
import { environmentText, readSetting, settingSource, type SettingSource } from "./values";

/** The names with a problem, each with its sentence. */
export type Problems = Readonly<Record<string, string>>;

interface ReaderCheck {
  /** The setting that has the problem. */
  readonly name: EditableSettingName;
  /** The other settings the check depends on. */
  readonly needs?: readonly EditableSettingName[];
  /** Throws what the reader throws. */
  readonly check: (source: SettingSource) => void;
}

/**
 * The model's settings as a call would have them, for a page that asks and calls nothing. The provider is handed on by
 * the name that is used, because its reader writes an error line for one it does not know.
 */
export function modelConfig(source: SettingSource = readSetting): LLMConfig {
  return resolveConfig(undefined, (name) => {
    const reading = source(name);
    return name === "LLM_PROVIDER" && "text" in reading ? { ...reading, text: providerOf(reading.text) } : reading;
  });
}

/** `source` for a check of one or two settings: what is not known is told under its own name, and is no reason here. */
function knownOf(source: SettingSource): SettingSource {
  return (name) => {
    const reading = source(name);
    return reading.from === "unknown" ? { from: "default" } : reading;
  };
}

/** Its reader answers the default for a name it does not know, and says so only in the log. */
function checkProviderVariable(): void {
  const text = environmentText("LLM_PROVIDER");
  if (text === undefined || providerOf(text) === text.toLowerCase()) return;
  const known = new Intl.ListFormat("en-GB").format(PROVIDERS);
  throw new Error(`Studio does not know the provider "${text}", so it uses ${DEFAULT_PROVIDER}. It knows ${known}.`);
}

/** The text a file copied from `.env.example` can hold in place of a key. */
const EXAMPLE_KEY = "your_api_key_here";

function checkKeyVariable(): void {
  if (environmentText("LLM_API_KEY")?.trim() !== EXAMPLE_KEY) return;
  const instead =
    settingsReadOnly() === null
      ? "Delete the line LLM_API_KEY from the environment of the server to type the key here."
      : "Set LLM_API_KEY to your key in the environment of the server.";
  throw new Error(`This is the example text of .env.example and no key. ${instead}`);
}

/** Its reader hands any text to the call, which then fails. The sentence quotes nothing, since it can hold a password. */
function checkAddressVariable(): void {
  const text = environmentText("LLM_API_URL");
  if (text === undefined) return;
  const url = httpAddress(text);
  if (url !== null && url.username === "" && url.password === "") return;
  throw new Error(
    "LLM_API_URL has to be an address that begins with http:// or https:// and holds no user name and no password.",
  );
}

function checkMcpSwitch(source: SettingSource): void {
  if (readMcpSwitch(source).state === "invalid") throw new Error(MCP_ENABLED_INVALID_MESSAGE);
}

/** The check of a reader that says what is wrong in place of throwing. An address nobody gave is missing, not wrong. */
function checkOfMcp(name: EditableSettingName, read: (source: SettingSource) => McpSetting<unknown>): ReaderCheck {
  const check = (source: SettingSource) => {
    const setting = read(source);
    if (!setting.ok && "text" in source(name)) throw new Error(setting.problem);
  };
  return { name, check };
}

/**
 * The readers that throw for a text they cannot use. Those of the agent's settings never do: they fall back, with a line
 * in the log, and each text the page takes for them is one they use as it stands.
 */
const READER_CHECKS: readonly ReaderCheck[] = [
  { name: "LLM_PROVIDER", check: checkProviderVariable },
  { name: "LLM_API_KEY", check: checkKeyVariable },
  { name: "LLM_API_URL", check: checkAddressVariable },
  {
    name: "LLM_MODEL_EFFORT",
    needs: ["LLM_PROVIDER"],
    check: (source) => validModelEffort(modelConfig(knownOf(source))),
  },
  { name: "LLM_CONTEXT_WINDOW", check: (source) => validContextWindow(modelConfig(knownOf(source))) },
  { name: "LIBREDB_MCP_ENABLED", check: checkMcpSwitch },
  checkOfMcp("LIBREDB_MCP_URL", readMcpUrl),
  checkOfMcp("LIBREDB_MCP_TOKEN_TTL_DAYS", readMcpTokenTtlDays),
  { name: "OBJECT_DOWNLOAD_MAX_BYTES", check: downloadMaxBytes },
  { name: "OBJECT_UPLOAD_MAX_BYTES", check: uploadMaxBytes },
];

/** What is wrong with a stored text itself, or null. */
function problemOfText(name: EditableSettingName, text: string): string | null {
  const judged = judgeStoredText(name, text);
  return judged.text === null
    ? `Studio cannot use the stored value, and does not show it. ${judged.problem}`
    : judged.problem;
}

/**
 * The problems of `stored`, the text of each stored setting that is no secret, by name. A name this version does not
 * edit has none, and neither has a text behind a variable, which nothing reads. A variable its reader refuses is a
 * problem here too, and that sentence quotes the variable. `refused` names settings whose new text was refused before it
 * came into `stored`, so nothing that needs one of them is judged.
 */
export function problemsOf(stored: Readonly<Record<string, string>>, refused: readonly string[] = []): Problems {
  const ofTexts = new Map<string, string>();
  for (const name of EDITABLE_SETTINGS.keys()) {
    if (stored[name] === undefined || lockOf(name) !== null) continue;
    const problem = problemOfText(name, stored[name]);
    if (problem !== null) ofTexts.set(name, problem);
  }
  const problems = new Map(ofTexts);
  const source = settingSource(storedSource({ values: stored, secrets: {}, sealed: {} }));
  for (const { name, needs = [], check } of READER_CHECKS) {
    // A text the page refuses is not handed to a reader, which would quote it.
    if ([name, ...needs].some((asked) => ofTexts.has(asked) || refused.includes(asked))) continue;
    try {
      check(source);
    } catch (error) {
      problems.set(name, `${(error as Error).message.replace(/\.$/, "")}.`);
    }
  }
  return Object.fromEntries(problems);
}
