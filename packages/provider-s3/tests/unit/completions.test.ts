/**
 * The S3 command line's completions stated as data: the s3 engine's `editor.language.completionData`, its
 * `commandLine` member read by the SDK's completion entry through the shell word reader, as Studio's browser runs it.
 *
 * tests/fixtures/editor/s3-legacy-completions.json is the legacy completion's answer (Studio's
 * `registerS3CompletionProvider` in its s3 editor-completions.ts, on Studio's tree at the branch's base) at every cursor
 * offset of 1,166 texts: the legacy completion and language tests' texts, edge texts, and every seed of the reader
 * corpus, over one synthetic schema of bucket rows. It was written once by the lane's ledger tool through the legacy
 * module, never typed; its SHA-256 is ba17323aeeac4d6427add8c7168549d8a2ac9113d9b3b0793e28ad4d822d7faa, which the first
 * title checks. The SDK's `checkDeclaredCompletions` holds the table to it item by item: every label, insert text,
 * kind, detail and filter text, in order, and the offset the replaced text starts at. A9, the one class of difference:
 * the legacy completion read the text through the package's lexer, which refuses a Windows `^` continuation word, so
 * it offered nothing after one; the SDK's shell word reader reads `^` as a plain word, so the table offers there what
 * it offers after any word. Nothing the legacy completion offered is lost, and the parser refuses the command with its
 * caret sentence when it runs.
 *
 * In the app no bucket reaches an S3 tab's schema context, since S3 declares no relation kind, so the bucket offers are
 * reached only by a schema a test hands, as the legacy completion's were. The legacy completion test's titles are
 * ported over the data, each reading the table's answer where the legacy title read the legacy function's.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkDeclaredCompletions, completionCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { S3_ACCEPTED_GLOBAL_OPTIONS, S3_COMMAND_TABLE, S3_GLOBAL_OPTION_VALUES } from "../../src/console/commands";
import { S3_PROMPTS, S3_VALUE_GLOBAL_OPTIONS } from "../../src/console/lexer";
import capture from "../fixtures/editor/s3-legacy-completions.json" with { type: "json" };

const CAPTURE_PATH = Bun.resolveSync("../fixtures/editor/s3-legacy-completions.json", import.meta.dir);
const CAPTURE_SHA256 = "ba17323aeeac4d6427add8c7168549d8a2ac9113d9b3b0793e28ad4d822d7faa";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const language = engine?.editor.language;
const DATA = language?.completionData as EditorCompletion;
const TOKENIZER = language?.tokenizerData as EditorTokenizer;
if (DATA === undefined || TOKENIZER === undefined) throw new Error("The s3 engine states no completion or tokenizer.");
const COMPILED = compileCompletions(DATA, TOKENIZER);

/** The capture's schema, as the editor hands objects. */
const SCHEMA = capture.schema as readonly CompletionSchemaObject[];

/** The legacy answer the capture holds at `offset` of `text`, in the SDK's form, an absent field left out. */
const CURSORS = new Map(capture.texts.map((entry) => [entry.text, entry.cursors]));
function legacy(text: string, offset: number): CompletionAnswer {
  const cursors = CURSORS.get(text);
  if (cursors === undefined) throw new Error(`the capture holds no text ${JSON.stringify(text)}`);
  const [start, answer] = cursors[offset] as [number, number];
  const items = (capture.answers[answer] as number[]).map((index): CompletionItem => {
    const [label, insertText, kind, detail, filterText] = capture.items[index] as (string | null)[];
    return {
      label: label as string,
      insertText: insertText as string,
      kind: kind as CompletionItem["kind"],
      ...(detail === null ? {} : { detail: detail as string }),
      ...(filterText === null ? {} : { filterText: filterText as string }),
    };
  });
  return { start, items };
}

/** What the table offers at the end of `before`, with `objects`. */
const at = (before: string, objects: readonly CompletionSchemaObject[] = []): CompletionAnswer =>
  completionItemsAt(COMPILED, before, before.length, objects);
const labels = (before: string, objects: readonly CompletionSchemaObject[] = []): string[] =>
  at(before, objects).items.map((item) => item.label);

/** A bucket row as the editor hands it. */
const bucket = (name: string): CompletionSchemaObject => ({ name, kind: "bucket", path: [name] });

describe("the S3 command line's completions stated as data", () => {
  test("the capture is the legacy completion's frozen answer, by its digest", () => {
    expect(createHash("sha256").update(readFileSync(CAPTURE_PATH)).digest("hex")).toBe(CAPTURE_SHA256);
    expect(capture.texts).toHaveLength(1166);
  });

  test("the table answers every cursor of the capture item by item as the legacy completion did, but after a ^ word (A9)", () => {
    const corpus = completionCorpus(capture.texts.map((entry) => entry.text));
    expect(corpus).toHaveLength(46_080);
    const findings = checkDeclaredCompletions({
      completionData: DATA,
      tokenizerData: TOKENIZER,
      corpus,
      objects: SCHEMA,
      legacy,
    });
    // A9: each finding is a cursor after a Windows ^ continuation word, where the legacy completion offered nothing
    // and the table offers what it offers after any word.
    const caret = /(?:^|[ \t])\^(?:[ \t\r\n]|$)/;
    const a9 = findings.filter(
      ({ text, offset }) =>
        caret.test(text.slice(0, offset)) &&
        legacy(text, offset).items.length === 0 &&
        completionItemsAt(COMPILED, text, offset, SCHEMA).items.length > 0,
    );
    expect(a9).toEqual(findings);
    expect(findings).toHaveLength(13);
    expect(new Set(findings.map(({ text }) => text)).size).toBe(4);
    // The capture offers something at most of its cursors, so the check reads items, not only empty answers.
    const offered = corpus.filter(({ text, offset }) => legacy(text, offset).items.length > 0);
    expect(offered).toHaveLength(21_710);
  });

  test("the command line restates the console's command table, its global options and their closed values", () => {
    const line = DATA.commandLine;
    expect(DATA.positions).toBeUndefined();
    expect(DATA.triggerCharacters).toEqual(["-", "/"]);
    expect(line?.lead).toEqual({ prompts: [...S3_PROMPTS], word: "aws" });
    expect(DATA.wordLists).toEqual([{ name: "starts", kind: "keyword", words: ["aws s3 ls", "aws s3api", "preview"] }]);
    expect(line?.starts).toBe("starts");
    expect(line?.commands).toEqual(
      S3_COMMAND_TABLE.map((spec) => ({
        path: spec.service === "studio" ? [spec.operation] : [spec.service, spec.operation],
        flags: spec.flags.map((flag) => ({
          name: flag.name,
          takesValue: flag.takes === "value",
          ...(flag.values === undefined ? {} : { values: [...flag.values] }),
          ...(flag.name === "--bucket" ? { names: "buckets" } : {}),
        })),
        ...(spec.arguments === "" ? {} : { positional: "paths" }),
      })),
    );
    const values = S3_GLOBAL_OPTION_VALUES as Readonly<Record<string, readonly string[]>>;
    expect(line?.globalFlags).toEqual(
      [...new Set([...S3_ACCEPTED_GLOBAL_OPTIONS, ...S3_VALUE_GLOBAL_OPTIONS])].map((name) => ({
        name,
        takesValue: S3_VALUE_GLOBAL_OPTIONS.has(name),
        ...(values[name] === undefined ? {} : { values: [...(values[name] as readonly string[])] }),
        // A flag not offered among a command's flags leaves offered out (#3252).
        ...(S3_ACCEPTED_GLOBAL_OPTIONS.includes(name) ? { offered: true } : {}),
      })),
    );
    expect(DATA.nameLists).toEqual([
      {
        name: "paths",
        objectKinds: ["bucket"],
        segments: "first",
        prefix: "s3://",
        suffix: "/",
        quote: "shell-word",
        label: "plain",
        kind: "folder",
      },
      {
        name: "buckets",
        objectKinds: ["bucket"],
        segments: "first",
        quote: "shell-word",
        label: "plain",
        kind: "folder",
      },
    ]);
  });
});

describe("s3CompletionBucketsOf", () => {
  test("reads each object's first path segment, else its name, deduplicated in first-seen order", () => {
    // The table's name lists read the bucket rows the editor hands: a bucket's first path segment, else its name.
    expect(
      labels("aws s3api head-bucket --bucket ", [
        bucket("sales"),
        { name: "logs", kind: "bucket" },
        { name: "x", kind: "bucket", path: ["sales", "x"] },
        bucket("a b"),
      ]),
    ).toEqual(["sales", "logs", "a b"]);
  });

  test("offers no bucket from an S3 connection's schema, which holds no object", () => {
    // An S3 connection declares no relation kind, so the editor is handed the empty schema context.
    expect(at("aws s3api head-bucket --bucket ", [])).toEqual({ start: 31, items: [] });
    expect(at("aws s3 ls ", []).items).toEqual([]);
  });
});

/** The legacy context cases, each the offset the replaced text starts at and the labels the table offers there. */
const S3API = S3_COMMAND_TABLE.filter((spec) => spec.service === "s3api").map((spec) => spec.operation);
const flagsOf = (operation: string, given: readonly string[] = []): string[] =>
  [
    ...((S3_COMMAND_TABLE.find((spec) => spec.operation === operation)?.flags ?? []).map(
      (flag) => flag.name,
    ) as string[]),
    ...S3_ACCEPTED_GLOBAL_OPTIONS,
  ].filter((name) => !given.includes(name));
const COMMANDS = ["aws s3 ls", "aws s3api", "preview"];
const PATHS = ["s3://sales/"];

describe("s3CompletionContext", () => {
  test.each([
    ["", 0, COMMANDS],
    ["pre", 0, COMMANDS],
    ["aws ", 0, COMMANDS],
    ["$ aws s3", 2, COMMANDS],
    ["aws s3 ", 7, ["ls"]],
    ["aws s3api he", 10, S3API],
    ["aws s3api head-object --", 22, flagsOf("head-object")],
    ["aws s3api head-object --bucket b --", 33, flagsOf("head-object", ["--bucket"])],
    ["preview s3://b/k --", 17, flagsOf("preview")],
    ["aws s3api list-objects-v2 --delimiter ", 38, ["/"]],
    ["aws s3api list-objects-v2 --encoding-type ", 42, ["url"]],
    ["preview s3://b/k --format ", 26, ["text", "json", "ndjson", "csv", "tsv", "parquet", "hex"]],
    ["aws --output ", 13, ["json", "text", "table", "yaml", "yaml-stream", "off"]],
    ["aws s3 ls --color ", 18, ["on", "off", "auto"]],
    ["aws s3api head-object --bucket ", 31, ["sales"]],
    ["aws s3 ls ", 10, PATHS],
    ["aws s3 ls s3://sa", 10, PATHS],
    ["preview ", 8, PATHS],
    ["aws s3 ls --recursive ", 22, PATHS],
    ["# list\naws s3", 7, COMMANDS],
  ] as const)("%j", (before, start, offered) => {
    const answer = at(before, [bucket("sales")]);
    expect({ start: answer.start, labels: answer.items.map((item) => item.label) }).toEqual({
      start,
      labels: [...offered],
    });
  });

  test.each([
    ["aws s3 ls s3://sales/"],
    ["aws ec2 s3://"],
    ["aws --region s3://"],
    ["aws s3api head-object --key s3://"],
    ["aws s3api head-object --bucket s3://"],
    ["aws s3api head-object s3://"],
    ["aws s3api head-object --key "],
    ["aws s3api head-object "],
    ["aws --region "],
    ["aws ec2 "],
    ["aws s3api frob --"],
    ["aws s3 ls 'a"],
    ["aws s3 ls ; "],
    ["-"],
  ])("offers nothing at %j", (before) => {
    expect(at(before, [bucket("sales")]).items).toEqual([]);
  });
});

describe("registerS3CompletionProvider", () => {
  test("registers for the s3 language with - and / as trigger characters", () => {
    // Studio registers the table under the engine's Monaco id.
    expect(language?.monacoId).toBe("s3");
    expect(DATA.triggerCharacters).toEqual(["-", "/"]);
  });

  test("offers the commands, then the operations, then the operation's flags and the accepted globals", () => {
    expect(labels("")).toEqual(["aws s3 ls", "aws s3api", "preview"]);
    expect(labels("aws s3 ")).toEqual(["ls"]);
    expect(labels("aws s3api ")).toEqual([
      "list-buckets",
      "list-objects-v2",
      "list-object-versions",
      "head-bucket",
      "head-object",
      "get-object-tagging",
      "get-bucket-location",
      "get-bucket-versioning",
    ]);
    expect(labels("aws s3api head-object --bucket b --")).toEqual([
      "--key",
      "--endpoint-url",
      "--region",
      "--output",
      "--color",
      "--no-cli-pager",
      "--no-cli-auto-prompt",
    ]);
  });

  test("offers a closed value set after its flag, as enum members", () => {
    expect(at("aws s3 ls --color ").items.map((item) => [item.label, item.kind])).toEqual([
      ["on", "value"],
      ["off", "value"],
      ["auto", "value"],
    ]);
  });

  test("never offers a refused option", () => {
    const offered = labels("aws s3api list-objects-v2 --");
    for (const refused of ["--profile", "--query", "--start-after", "--fetch-owner", "--debug", "--no-sign-request"]) {
      expect(offered).not.toContain(refused);
    }
  });

  test("offers bucket names after --bucket and as s3:// paths, each insert quoted when it needs quotes", () => {
    // A name no command line spells (a carriage return) is not offered.
    const objects = [bucket("sales"), bucket("a b"), bucket("x\ry")];
    expect(at("aws s3api head-bucket --bucket ", objects).items.map((item) => [item.label, item.insertText])).toEqual([
      ["sales", "sales"],
      ["a b", "'a b'"],
    ]);
    expect(at("aws s3 ls s3://", objects).items.map((item) => [item.label, item.insertText])).toEqual([
      ["s3://sales/", "s3://sales/"],
      ["s3://a b/", "'s3://a b/'"],
    ]);
    expect(labels("preview s3://", objects)).toEqual(["s3://sales/", "s3://a b/"]);
  });

  test("a bucket name holding a NUL or a lone surrogate is not offered either", () => {
    expect(labels("aws s3api head-bucket --bucket ", [bucket("sales"), bucket("x\u0000y"), bucket("x\ud800")])).toEqual(
      ["sales"],
    );
  });

  test("a suggestion replaces the word typed so far, and after aws the whole lead", () => {
    expect(at("aws s3api head-object --bu").start).toBe(22);
    const command = at("aws s");
    expect(command.start).toBe(0);
    expect(command.items[0]?.kind).toBe("keyword");
  });

  test("offers nothing where the context is unknown, or across a line break", () => {
    const objects = [bucket("sales")];
    expect(at("aws ec2 ", objects).items).toEqual([]);
    expect(at("aws \\\ns3", objects).items).toEqual([]);
    expect(at("aws\n", objects).items).toEqual([]);
  });
});
