/**
 * The tree click and Generate Command from the function table: the s3 engine's dialect row names two request functions,
 * `s3TableQuery` and `s3SelectQuery`, which are the console's generators (src/console/generators.ts), called as
 * Studio's host calls a request slot (`dialectRequestArguments`: the path, the columns it holds and the scope). Neither
 * reads the columns or the scope: a bucket's listing or an object's preview, with reads as comment lines for Generate
 * Command, and a note for a key no command line spells. The dialect row's offers restate what Studio's offer rules
 * answered the legacy engine: no column profiling, no code generation, no count query, no SQL export.
 *
 * tests/fixtures/legacy-generators.json holds the legacy generators' answers (`S3_GENERATORS`, the row Studio's
 * DIALECT_GENERATORS.s3 read) over a path corpus, written once by the lane's generator through the legacy module on
 * Studio's tree at the branch's base: each path's text, or the message it threw for a path of the wrong length and a
 * key no quoting spells.
 *
 * A stage 3 parity row: where a key holds a control character but the line feed, or a format or separator character,
 * the text the function writes, as legacy wrote it, is one Studio's host check refuses at the slot, so the click and
 * Generate Command on that object answer Studio's sentence where legacy wrote the text into the editor; no shipped
 * click reaches the functions in v1 (a bucket or object row opens its Source tab).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkFunctionAnswer, dialectRequestArguments, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { parseS3Command } from "../../src/console/commands";
import { s3SelectQuery, s3TableQuery } from "../../src/console/generators";
import record from "../../src/index";
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacy from "../fixtures/legacy-generators.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
if (engine === undefined) throw new Error("The manifest declares no engine.");
const TABLE = "/editor/dialect/requestFunctions/table";
const SELECT = "/editor/dialect/requestFunctions/select";

/** The fixture's SHA-256, as the lane's generator printed it when it wrote the file. */
const FIXTURE_SHA256 = "db66d2bf84de4349ad7c8576333f0ac6a88b3ab8572705ffccc7bcc5e5912263";

type Request = (...args: ReturnType<typeof dialectRequestArguments>) => string | null;
const table = () => record.functions?.s3?.s3TableQuery as Request;
const select = () => record.functions?.s3?.s3SelectQuery as Request;

/** One function's answer over `segments` as the host hands it, or the message it threw. */
function answer(write: Request, segments: readonly string[], scope = { namesKey: false, readOnly: false }) {
  try {
    return { text: write(...dialectRequestArguments(segments, [{ name: "c", type: "text" }], scope)) };
  } catch (error) {
    return { throws: (error as Error).message };
  }
}

describe("the dialect row and its request functions", () => {
  test("the dialect row is the legacy one with its two request functions, which the function table binds", () => {
    const { requestFunctions, ...offers } = engine.editor.dialect as NonNullable<typeof engine.editor.dialect>;
    // The legacy row states its column profile, code generation and count offers as false and its request templates and
    // history mask as null, which the manifest leaves out, each its only spelling of none (#3247, #3252, #3253), so the
    // comparison is with the legacy row less those members; its SQL export offer, false, the manifest states as the
    // withholding (#3253).
    const {
      offersColumnProfiling,
      offersCodeGeneration,
      offersCountQuery,
      generators,
      historyMask,
      offersSqlExport,
      ...legacyOffers
    } = legacyDeclaration.editor.dialect;
    expect([
      offersColumnProfiling,
      offersCodeGeneration,
      offersCountQuery,
      generators,
      historyMask,
      offersSqlExport,
    ]).toEqual([false, false, false, null, null, false]);
    expect(offers).toEqual({ ...legacyOffers, withholdsSqlExport: true } as never);
    expect(offers).toStrictEqual({
      name: "s3",
      withholdsSqlExport: true,
    });
    expect(requestFunctions).toEqual({ table: "s3TableQuery", select: "s3SelectQuery" });
    const names = readFunctionSlots(engine).names;
    expect(names).toContainEqual({ slot: TABLE, name: "s3TableQuery" });
    expect(names).toContainEqual({ slot: SELECT, name: "s3SelectQuery" });
    expect(table()).toBe(s3TableQuery);
    expect(select()).toBe(s3SelectQuery);
  });

  test("each function answers the legacy generator's text over the path corpus, and throws where it threw", () => {
    expect(
      createHash("sha256")
        .update(readFileSync(path.join(import.meta.dir, "../fixtures/legacy-generators.json")))
        .digest("hex"),
    ).toBe(FIXTURE_SHA256);
    expect(legacy.paths.length).toBeGreaterThan(200);
    const differing = legacy.paths.flatMap((segments, index) => {
      const expected = legacy.answers[index];
      const got = { table: answer(table(), segments), select: answer(select(), segments) };
      return JSON.stringify(got) === JSON.stringify(expected) ? [] : [{ segments, expected, got }];
    });
    expect(differing).toEqual([]);
    // Non-vacuous: buckets and objects, notes, and the paths of the wrong length that throw.
    const texts = legacy.answers.flatMap((row) => ("text" in row.table ? [row.table.text] : []));
    expect(texts).toContain("aws s3 ls s3://sales/");
    expect(texts.some((text) => text?.startsWith("preview "))).toBe(true);
    expect(texts.some((text) => text?.startsWith("# "))).toBe(true);
    expect(legacy.answers.filter((row) => "throws" in row.table).length).toBeGreaterThanOrEqual(2);
  });

  test("neither function reads the scope or the columns", () => {
    for (const segments of legacy.paths.slice(0, 60)) {
      for (const write of [table(), select()]) {
        const plain = answer(write, segments);
        expect(answer(write, segments, { namesKey: true, readOnly: true })).toEqual(plain);
        let bare: unknown;
        try {
          bare = { text: write(...dialectRequestArguments(segments, [])) };
        } catch (error) {
          bare = { throws: (error as Error).message };
        }
        expect(bare).toEqual(plain);
      }
    }
  });

  test("every text passes the slot's check, but a key holding a character Studio's request check refuses", () => {
    const refused = new Map<string, number>();
    legacy.paths.forEach((segments) => {
      for (const [slot, write] of [
        [TABLE, table()],
        [SELECT, select()],
      ] as const) {
        const got = answer(write, segments);
        if (!("text" in got)) continue;
        const held = checkFunctionAnswer(slot, got.text, dialectRequestArguments(segments, []));
        if (held.kind === "read") continue;
        // The stage 3 row: only a key holding a control character but the line feed, or a format or separator one.
        expect([
          segments,
          /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u.test(segments[0] ?? ""),
        ]).toEqual([segments, true]);
        refused.set(held.refusal, (refused.get(held.refusal) ?? 0) + 1);
      }
    });
    expect([...refused.keys()].sort()).toEqual(["control-character", "format-character"]);
  });

  test("the click on a bucket lists its top level, and Generate Command adds two reads as comments, each a command the console reads", () => {
    const click = table()(...dialectRequestArguments(["sales"], []));
    expect(click).toBe("aws s3 ls s3://sales/");
    const parsed = parseS3Command(click as string, {});
    expect(parsed.ok && parsed.parsed.command).toMatchObject({ kind: "ls", bucket: "sales", prefix: "" });
    const generated = select()(...dialectRequestArguments(["sales"], []));
    expect(generated?.split("\n").slice(1)).toEqual([
      "# aws s3api list-objects-v2 --bucket sales --delimiter / --max-items 50",
      "# aws s3api get-bucket-versioning --bucket sales",
    ]);
    expect(parseS3Command(generated as string, {}).ok).toBe(true);
  });

  test("no count statement is offered: the dialect row offers none", () => {
    expect(Object.hasOwn(engine.editor.dialect ?? {}, "offersCountQuery")).toBe(false);
    expect(Object.keys(engine.editor.dialect?.requestFunctions ?? {}).sort()).toEqual(["select", "table"]);
  });
});
