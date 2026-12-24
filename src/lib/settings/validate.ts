/**
 * What is wrong with a set of stored values, asked of the page's own rule for each text (./accepted.ts) and then of the
 * readers that would use them. So a save is judged by the code that reads it afterwards, the environment before the
 * stored value as always. The rate limiter refuses no text, so its settings have the page's rule alone.
 */
import { downloadMaxBytes } from "@/lib/api/object-download";
import { uploadMaxBytes } from "@/lib/api/object-upload-limits";
import { EDITABLE_SETTINGS, type EditableSettingName } from "./definitions";
import { judgeStoredText } from "./stored-source";
import { lockedBy, settingSource, type SettingSource } from "./values";

/** The names with a problem, each with its sentence. */
export type Problems = Readonly<Record<string, string>>;

interface ReaderCheck {
  /** The settings the reader asks for; each of them has the problem. */
  readonly names: readonly EditableSettingName[];
  /** Throws what the reader throws. */
  readonly check: (source: SettingSource) => void;
}

/**
 * The readers that throw for a text they cannot use. Those of the agent's settings never do: they fall back, with a line
 * in the log, and each text the page takes for them is one they use as it stands.
 */
const READER_CHECKS: readonly ReaderCheck[] = [
  { names: ["OBJECT_DOWNLOAD_MAX_BYTES"], check: downloadMaxBytes },
  { names: ["OBJECT_UPLOAD_MAX_BYTES"], check: uploadMaxBytes },
];

/**
 * The problems of `stored`, the text of each stored setting by name. A name this version does not edit has none, and
 * neither has a text behind a variable, which nothing reads. A variable its reader refuses is a problem here too, and
 * that sentence quotes the variable.
 */
export function problemsOf(stored: Readonly<Record<string, string>>): Problems {
  const problems = new Map<string, string>();
  for (const name of EDITABLE_SETTINGS.keys()) {
    if (stored[name] === undefined || lockedBy(name) !== null) continue;
    const { problem } = judgeStoredText(name, stored[name]);
    if (problem !== null) problems.set(name, problem);
  }
  const source = settingSource((name) =>
    stored[name] === undefined ? { from: "default" } : { from: "store", text: stored[name] },
  );
  for (const { names, check } of READER_CHECKS) {
    // A text the page refuses is not handed to a reader, which would quote it.
    if (names.some((name) => problems.has(name))) continue;
    try {
      check(source);
    } catch (error) {
      for (const name of names) problems.set(name, `${(error as Error).message}.`);
    }
  }
  return Object.fromEntries(problems);
}
