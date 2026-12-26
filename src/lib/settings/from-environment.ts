/**
 * What of the environment can be copied into the store, and which variables the server no longer needs.
 *
 * A copy is used only once its variable is gone, so it has to mean what the variable means today. A text the page would
 * store in another form that a reader takes for something else is a problem, and is never changed without a word. The
 * copying itself is in ./copy.ts.
 */
import { secretsMatch } from "@/lib/auth-compare";
import { switchValue } from "@/lib/config/switch-value";
import { withoutTrailingSlashes } from "@/lib/llm/model-defaults";
import { resolveGeminiChatBaseUrl, resolveGeminiSdkBaseUrl } from "@/lib/llm/utils/gemini-endpoint";
import { acceptedText } from "./accepted";
import type { EnvironmentCopy } from "./answer";
import { controlOf, EDITABLE_SETTINGS, type EditableSettingName } from "./definitions";
import { MODEL_KEY, readModelKey, type StoredRecord } from "./model-key";
import { mayBeShown, shownSentence } from "./shown";
import type { SettingsSnapshot } from "./stored";
import { guardHoldsAddresses, needsAddress } from "./stored-source";
import type { Problems } from "./validate";
import { environmentText } from "./values";

/** The text a copy stores, or why the setting stays in the environment. */
export type CopiedText = { readonly text: string } | { readonly problem: string };

/** The settings that say where the key goes. The key in the environment keeps a stored one of these out of force. */
export const KEY_GOES_TO = ["LLM_PROVIDER", "LLM_API_URL"] as const satisfies readonly EditableSettingName[];

const SPACE_IS_USED =
  "Studio uses the space around this value too. Write it without the space in the environment first.";

const ANOTHER_ADDRESS =
  "Once stored, this address would lead to another place than it does now. Write it in the environment first with nothing but one slash behind its path.";

const NOT_SHOWN = "Studio does not show this value, because it may hold a password or a key, so it is not copied.";

/** What each caller of the model puts its own path behind: the chat, the agent's client, and the two of Gemini. */
const ADDRESS_USES: readonly ((address: string) => string | undefined)[] = [
  withoutTrailingSlashes,
  (address) => address.replace(/\/$/, ""),
  resolveGeminiChatBaseUrl,
  resolveGeminiSdkBaseUrl,
];

function calledAt(address: string): string {
  return ADDRESS_USES.map((used) => {
    const call = `${used(address)}/call`;
    return URL.canParse(call) ? new URL(call).href : call;
  }).join("\n");
}

/** The spellings of a switch that each of its readers takes for the same; one of them knows more than these. */
const SWITCH_TEXTS: ReadonlyMap<string, string> = new Map([
  ...["true", "on", "1"].map((spelling) => [spelling, "true"] as const),
  ...["false", "off", "0"].map((spelling) => [spelling, "false"] as const),
]);

/** What a person would type on the page for `written`: only a switch has one text there for several spellings. */
function asTyped(name: EditableSettingName, written: string): string {
  if (controlOf(name).kind !== "switch") return written;
  return SWITCH_TEXTS.get(written.trim().toLowerCase()) ?? written;
}

/** Whether the readers take `written`, as the variable holds it, for the same as `text`, its accepted form. */
function readsTheSame(name: EditableSettingName, written: string, text: string): boolean {
  switch (controlOf(name).kind) {
    // The page's range of a number ends where its reader would use another one, and each reader leaves the space out.
    case "number":
    case "switch":
      return true;
    case "choice":
      // The reader of the effort leaves the space out, the one of the provider takes its default for such a name.
      return name === "LLM_MODEL_EFFORT" || written.toLowerCase() === text;
    case "address":
      // The address of MCP is stored as its reader writes it, which is the one the tokens are bound to.
      return name === "LIBREDB_MCP_URL" || calledAt(written) === calledAt(text);
    case "secret":
      // A header is sent without the space at its end, such as the line break of a file.
      return written.replace(/[ \t\r\n]+$/, "") === text;
    case "text":
      // The reader of the token label leaves the space out, the one of the model's name uses it.
      return name === "LIBREDB_MCP_TOKEN_LABEL" || written === text;
  }
}

/** Why the private network guard keeps the setting in the environment, or null. */
function keptByGuard(name: EditableSettingName, text: string): string | null {
  if (!guardHoldsAddresses()) return null;
  if (name === "LLM_API_URL") return "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so the address stays in the environment.";
  if (name !== "LLM_PROVIDER" || !needsAddress(text) || environmentText("LLM_API_URL") !== undefined) return null;
  return "DB_HTTP_BLOCK_PRIVATE_HOSTS is on, so this provider stays in the environment.";
}

/**
 * The text a copy of `name` stores, null where its variable is not set. `problems` are those of the values in force
 * (./validate.ts). A reader's own sentence, which can quote the value, comes last: what is left then is a text the page
 * takes.
 */
export function copyOf(name: EditableSettingName, problems: Problems): CopiedText | null {
  const written = environmentText(name);
  if (written === undefined) return null;
  // The store keeps a copy for good and the page shows it. A key is sealed and shown nowhere.
  if (name !== MODEL_KEY && !mayBeShown(written)) return { problem: NOT_SHOWN };
  const accepted = acceptedText(name, asTyped(name, written));
  const kept = keptByGuard(name, "text" in accepted ? accepted.text : "");
  if (kept !== null) return { problem: kept };
  if ("problem" in accepted) {
    // One of the readers knows more spellings than a copy takes, and uses those.
    const isUnknown = controlOf(name).kind === "switch" && switchValue(written) === "unrecognized";
    return isUnknown ? { problem: `Studio uses the default in its place. ${accepted.problem}` } : accepted;
  }
  if (!readsTheSame(name, written, accepted.text)) {
    return { problem: name === "LLM_API_URL" ? ANOTHER_ADDRESS : SPACE_IS_USED };
  }
  const problem = problems[name];
  return problem === undefined ? accepted : { problem: shownSentence(problem) };
}

/** Whether a copy of the key takes this one with it: not an address the guard keeps in the environment. */
export function goesWithTheKey(name: (typeof KEY_GOES_TO)[number]): boolean {
  const staysThere = name === "LLM_API_URL" && guardHoldsAddresses();
  return !(staysThere && environmentText(name) !== undefined);
}

/** Whether the record holds a provider or an address that comes into force only once the key's variable is gone. */
function holdsAnotherPlace({ values }: StoredRecord): boolean {
  return KEY_GOES_TO.some((name) => values[name] !== undefined && environmentText(name) === undefined);
}

function storedKey(record: StoredRecord, copy: CopiedText): EnvironmentCopy["stored"] {
  if (record.secrets[MODEL_KEY] === undefined) return "none";
  const key = readModelKey(record);
  const same =
    key.from === "store" && "text" in copy && secretsMatch(key.text, copy.text) && !holdsAnotherPlace(record);
  return same ? "same" : "other";
}

function storedText({ values }: StoredRecord, name: EditableSettingName, copy: CopiedText): EnvironmentCopy["stored"] {
  if (values[name] === undefined) return "none";
  return "text" in copy && values[name] === copy.text ? "same" : "other";
}

/** What a copy of the key does not get past: a provider or an address that goes with it and cannot be copied. */
function problemBesideTheKey(copies: ReadonlyMap<EditableSettingName, CopiedText>): string | null {
  const beside = KEY_GOES_TO.find((name) => goesWithTheKey(name) && "problem" in (copies.get(name) ?? {}));
  return beside === undefined ? null : `The key is copied together with ${beside}, which cannot be copied.`;
}

/** The copy of each setting whose variable is set; none while nobody can say what is stored. */
export function environmentCopies(
  { held, refused, sealed, failing }: SettingsSnapshot,
  problems: Problems,
): ReadonlyMap<EditableSettingName, EnvironmentCopy> {
  if (held === null || refused !== null || failing) return new Map();
  const record: StoredRecord = { values: held.values, secrets: held.secrets, sealed };
  const copies = new Map(
    [...EDITABLE_SETTINGS.keys()].flatMap((name) => {
      const copy = copyOf(name, problems);
      return copy === null ? [] : [[name, copy] as const];
    }),
  );
  const key = copies.get(MODEL_KEY);
  // While the key's variable stays, a stored provider or address is not used, and the key would go to the default one.
  const keyStored = key && storedKey(record, key);
  const keyCanGo = key === undefined || keyStored === "same";
  return new Map(
    [...copies].map(([name, copy]) => {
      const stored = (name === MODEL_KEY && keyStored) || storedText(record, name, copy);
      const waitsForTheKey = KEY_GOES_TO.some((place) => place === name) && !keyCanGo;
      const own = "problem" in copy ? copy.problem : null;
      const beside = name === MODEL_KEY && stored !== "same" ? problemBesideTheKey(copies) : null;
      return [name, { stored, problem: own ?? beside, removable: stored === "same" && !waitsForTheKey }];
    }),
  );
}
