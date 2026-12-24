/** What is wrong with a set of stored values as this server would read them (src/lib/settings/validate.ts). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { agentModelTurnTimeoutMs, isAgentSwitchedOff, isThreadContextEnabled } from "@/lib/agent/config";
import { aiOnUserConnectionsEnabled } from "@/lib/config/user-connections-ai";
import { EDITABLE_SETTINGS, type EditableSettingName } from "@/lib/settings/definitions";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { problemsOf } from "@/lib/settings/validate";
import type { SettingSource } from "@/lib/settings/values";

const DOWNLOAD = "OBJECT_DOWNLOAD_MAX_BYTES";
const UPLOAD = "OBJECT_UPLOAD_MAX_BYTES";
const environment = { ...process.env };

beforeEach(() => {
  for (const name of EDITABLE_SETTINGS.keys()) delete process.env[name];
});
afterEach(() => {
  process.env = { ...environment };
});

describe("problemsOf", () => {
  test("nothing stored and accepted texts have no problem, and a name this version does not edit is left out", () => {
    expect(problemsOf({})).toEqual({});
    expect(problemsOf({ [DOWNLOAD]: "0", [UPLOAD]: "5", LATER_SETTING: "not looked at" })).toEqual({});
  });

  test("a text the page would not take has the sentence of the page, and the other setting none", () => {
    expect(problemsOf({ [DOWNLOAD]: "2 GiB", [UPLOAD]: "5" })).toEqual({
      [DOWNLOAD]: "Type a whole number of bytes, or 0: downloads are off.",
    });
  });

  test("a spelling a save would not have stored is a problem, and no reader is given it", () => {
    expect(problemsOf({ [DOWNLOAD]: "05", [UPLOAD]: "5" })).toEqual({
      [DOWNLOAD]: unknownSettingSentence(DOWNLOAD, "invalid"),
    });
  });

  test.each([DOWNLOAD, UPLOAD])("a variable nobody can read has the reader's own sentence: %s", (name) => {
    process.env[name] = "2 GiB";
    // The variable is what the reader is given, so a stored value beside it changes nothing.
    for (const stored of [{}, { [name]: "5" }]) {
      const problems = problemsOf(stored);
      expect(Object.keys(problems)).toEqual([name]);
      expect(problems[name]).toStartWith(`${name} must be a whole number of bytes`);
      expect(problems[name]).toEndWith('got "2 GiB".');
    }
  });

  test("a stored text behind a variable has none, because nothing reads it", () => {
    process.env[DOWNLOAD] = "7";
    expect(problemsOf({ [DOWNLOAD]: "2 GiB" })).toEqual({});
  });

  test("a stored text is never repeated", () => {
    const text = randomUUID();
    expect(JSON.stringify(problemsOf({ [DOWNLOAD]: text, [UPLOAD]: `${text}\n1` }))).not.toContain(text);
  });
});

/** The readers that refuse no text and fall back instead, so `problemsOf` asks none of them. */
describe("a reader that refuses nothing takes each accepted text for what it says", () => {
  test.each([
    ["LIBREDB_AGENT_ENABLED", isAgentSwitchedOff, { true: false, false: true }],
    ["LIBREDB_AGENT_THREAD_CONTEXT", isThreadContextEnabled, { true: true, false: false }],
    ["LIBREDB_AI_ON_USER_CONNECTIONS", aiOnUserConnectionsEnabled, { true: true, false: false }],
    ["AGENT_MODEL_TURN_TIMEOUT_MS", agentModelTurnTimeoutMs, { 1: 1, 90001: 90001, 179999: 179999 }],
  ] as [EditableSettingName, (source: SettingSource) => unknown, Record<string, unknown>][])(
    "%s",
    (name, read, texts) => {
      for (const [text, value] of Object.entries(texts)) {
        expect(problemsOf({ [name]: text })).toEqual({});
        expect(read((asked) => (asked === name ? { from: "store", text } : { from: "default" }))).toBe(value);
      }
    },
  );
});
