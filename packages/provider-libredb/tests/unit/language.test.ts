/**
 * libredbkv as data: the manifest's `statementLanguageData`, its text request form, the package's request reader and
 * confirmation reader at the function table, and its MCP tool; and LibreDB's editor grammar stated as data in
 * `editor.language.tokenizerData`.
 *
 * The grammar is held to tests/fixtures/editor-grammar.json: per text of a corpus, the runs the legacy Monarch grammar
 * (`registerLibreDBLanguage` in Studio's src/lib/db/providers/embedded/libredb-editor-syntax.ts at 1689df5c3) drew
 * through the real Monaco editor (`lineTokens` of Studio's tests/helpers/monaco-oracle.ts, Monarch's `source` and the
 * empty scope read as `plain`), written once by a tool run at that commit. The corpus is the texts of the legacy
 * grammar's own test (tests/unit/editor/libredb-language.test.ts), the legacy generators' tree clicks and cheatsheets
 * over keyspace, table and collection columns, and edge texts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ConfirmationReading, RequestReading } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type EditorTokenizer,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import type { LibreDBReadRefusalCode } from "../../src/command";
import { LIBREDB_CONFIRMATION } from "../../src/confirmation";
import { LIBREDB_FUNCTIONS } from "../../src/functions";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import { exhaustedLines, grammarLineRuns, type LineRuns } from "../helpers/grammar-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const GRAMMAR = engine?.editor.language.tokenizerData as EditorTokenizer;
const LEGACY = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/editor-grammar.json"), "utf8")) as {
  readonly text: string;
  readonly lines: LineRuns[];
}[];

/** What an agent command meets: the form's steps, then the package's reader at the function table. */
function admit(command: string): RequestReading {
  const refused = admitDeclaredRequest(form, command);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  return LIBREDB_FUNCTIONS.libredb.libredbAgentRequest(command);
}

/** Every refusal code the package's reader answers: `LibreDBReadRefusalCode`, listed so a new code fails here. */
const READER_CODES: readonly LibreDBReadRefusalCode[] = [
  "empty",
  "comment",
  "lines",
  "unmatched-quote",
  "write-command",
  "unknown-command",
  "arguments",
];

describe("libredbkv stated as data", () => {
  test("the language keeps its name, its fence tag and the agent's statement language", () => {
    expect(data.name).toBe("libredbkv");
    expect(engine?.agent?.statementLanguage).toBe("libredbkv");
    expect(engine?.editor.fenceAliases).toEqual(["libredbkv"]);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementLanguage).toBe("libredbkv");
  });

  test("the confirmation names delete, read by the package's reader alone, and may reach the safety analysis as legacy LibreDB did", () => {
    expect(data.confirmation).toEqual({
      operations: [...LIBREDB_CONFIRMATION.operations],
      reader: "package-function",
      function: "libredbConfirmation",
      decidesAlone: LIBREDB_CONFIRMATION.decidesAlone,
      // Studio's gate posted every engine with no statement language row to the safety analysis, LibreDB included.
      safetyAnalysis: true,
      maxTextBytes: LIBREDB_CONFIRMATION.maxTextBytes,
    });
    const read: ConfirmationReading = LIBREDB_FUNCTIONS.libredb.libredbConfirmation("delete users:1");
    expect(read).toEqual({ kind: "operations", operations: ["delete"] });
  });

  test("the text form bounds a command at 4,096 characters in the legacy admission's words, and refuses a blank one", () => {
    expect(form.maxCharacters).toBe(4096);
    expect(form.refusals.tooLong).toEqual({
      code: "agent-too-large",
      sentence:
        "The statement is longer than 4096 characters, the most an agent read takes: shorten the key or the prefix. Nothing was sent.",
    });
    expect(admit(`get ${"k".repeat(4092)}`)).toMatchObject({ admitted: true });
    expect(admit(`get ${"k".repeat(4093)}`)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(admit("   ")).toEqual({ admitted: false, refusal: "empty" });
  });

  test("the reader's every refusal code has one declared sentence, and the failed reading a code of its own", () => {
    expect(form.reader).toBe("libredbAgentRequest");
    expect(form.readerRefusals.answered.map(({ code }) => code)).toEqual([...READER_CODES]);
    expect(READER_CODES).not.toContain(form.readerRefusals.failed.code as LibreDBReadRefusalCode);
    expect(form.refusals.empty).toEqual(form.readerRefusals.answered[0]);
    for (const { sentence } of [form.readerRefusals.failed, ...form.readerRefusals.answered]) {
      expect(sentence).toEndWith(" Nothing was sent.");
    }
  });

  test.each([
    ["get users:1", { admitted: true, identity: JSON.stringify({ verb: "get", key: "users:1" }) }],
    ['GET "users:1"', { admitted: true, identity: JSON.stringify({ verb: "get", key: "users:1" }) }],
    ["prefix users:", { admitted: true, identity: JSON.stringify({ verb: "prefix", prefix: "users:" }) }],
    ["range a b", { admitted: true, identity: JSON.stringify({ verb: "range", start: "a", end: "b" }) }],
    ["put users:1 x", { admitted: false, refusal: "write-command" }],
    ["delete users:1", { admitted: false, refusal: "write-command" }],
    ["get a\nget b", { admitted: false, refusal: "lines" }],
    ["# get a", { admitted: false, refusal: "comment" }],
    ["get 'a", { admitted: false, refusal: "unmatched-quote" }],
    ["scan users", { admitted: false, refusal: "unknown-command" }],
    ["range a", { admitted: false, refusal: "arguments" }],
  ])("an agent command %p meets the form and the reader as the legacy admission did", (command, reading) => {
    expect(admit(command)).toEqual(reading as RequestReading);
  });

  test("the MCP tool keeps its name, holds tables, and its description ends with the legacy tool's paging advice", () => {
    expect(agent.mcp?.tool).toBe("run_libredb_read");
    expect(agent.mcp?.holdsNoTables).toBe(false);
    const description = agent.mcp?.text.description as readonly (string | { fill: string })[];
    expect(description.filter((part) => typeof part !== "string")).toEqual([{ fill: "engines" }, { fill: "limits" }]);
    expect(description.at(-1)).toBe(
      "; this tool takes no offset, so narrow the read with a longer prefix or a closer range.",
    );
  });

  test("the language is written in the legacy provider's statement language sentence", () => {
    expect(agent.text.writtenIn).toBe(legacyCapabilities.labels.statementLanguage);
  });
});

describe("LibreDB's tokenizer stated as data", () => {
  test("LibreDB's tokenizer data draws the legacy grammar's tokens over the corpus", () => {
    expect(LEGACY).toHaveLength(84);
    expect(new Set(LEGACY.map(({ text }) => text)).size).toBe(LEGACY.length);
    const differing = LEGACY.flatMap(({ text, lines }) => {
      const declared = grammarLineRuns(GRAMMAR, text);
      return JSON.stringify(declared) === JSON.stringify(lines) ? [] : [{ text, declared, legacy: lines }];
    });
    expect(differing).toEqual([]);
  });

  test("no corpus line exhausts the step budget, and the corpus draws every token the grammar states", () => {
    const texts = LEGACY.map(({ text }) => text);
    expect(exhaustedLines(GRAMMAR, texts)).toEqual([]);
    const drawn = new Set(
      texts.flatMap((text) => grammarLineRuns(GRAMMAR, text).flatMap((line) => line.map(([, token]) => token))),
    );
    expect([...drawn].sort()).toEqual(["comment", "identifier", "keyword", "number", "plain", "string"]);
  });

  test("the grammar is the legacy registration's: case-insensitive verbs, single-line strings, # line comments and four closing pairs", () => {
    expect(engine?.editor.language.monacoId).toBe("libredb");
    expect(GRAMMAR.ignoreCase).toBe(true);
    expect(GRAMMAR.wordLists).toEqual([{ name: "keywords", words: ["get", "put", "delete", "prefix", "range"] }]);
    // One state: a quote never opens across a line, as the console reads one command line at a time.
    expect(GRAMMAR.states.map(({ name }) => name)).toEqual(["root"]);
    expect(GRAMMAR.lineComment).toBe("#");
    expect(GRAMMAR.autoClosingPairs).toEqual([
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: "{", close: "}" },
      { open: "[", close: "]" },
    ]);
  });
});
