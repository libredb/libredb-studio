/**
 * The SQL writing names a package's engine may state (src/lib/provider-host/sql-writing-names.ts;
 * docs/providers/CONTRACT.md, clause S-16): only the vocabulary of Studio's shared SQL writing functions, the SDK's
 * `SHARED_SQL_WRITING_FUNCTIONS`, each at its own slot, but at the slots a package's engine may name a function of
 * its own at (`PACKAGE_SQL_WRITING_SLOTS`), which this check leaves to the function table. The check is pure, so these cases hand it the SQL writing of
 * the SDK's minimal manifest with one slot changed at a time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { SHARED_SQL_WRITING_FUNCTIONS } from "@libredb/provider-sdk/sql";
import { type SqlWritingNaming, unsharedSqlWritingPointers } from "@/lib/provider-host/sql-writing-names";

type SqlWriting = NonNullable<EngineDeclaration["sqlWriting"]>;

/** A copy of an SQL writing segment a case edits, its members loosely typed and writable. */
type Draft = Record<string, unknown> & { inlineEdit: Record<string, unknown>; export: Record<string, unknown> };

const MINIMAL_MANIFEST = path.resolve(
  import.meta.dir,
  "../../../../packages/provider-sdk/tests/fixtures/minimal-manifest.json",
);

/** The minimal manifest's SQL writing, every slot a vocabulary name or null. */
function minimalSqlWriting(): SqlWriting {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST, "utf8")) as { engines: { sqlWriting: SqlWriting }[] };
  const [engine] = manifest.engines;
  if (engine === undefined) throw new Error("the minimal manifest states no engine");
  return engine.sqlWriting;
}

/** An engine stating the minimal manifest's SQL writing, with `change` applied to a copy of it. */
function engine(change: (writing: Draft) => void = () => {}): SqlWritingNaming {
  const writing = structuredClone(minimalSqlWriting()) as unknown as Draft;
  change(writing);
  return { sqlWriting: writing as unknown as SqlWriting };
}

/** Every slot of the SQL writing, its pointer relative to the engine, and how a case sets a name there. */
const SLOTS: readonly (readonly [string, (writing: Draft, name: string) => void])[] = [
  ["/sqlWriting/escapeLiteral", (w, name) => (w.escapeLiteral = name)],
  ["/sqlWriting/unescapeLiteral", (w, name) => (w.unescapeLiteral = name)],
  ["/sqlWriting/quoteIdentifier", (w, name) => (w.quoteIdentifier = name)],
  ["/sqlWriting/placeholder", (w, name) => (w.placeholder = name)],
  ["/sqlWriting/temporalLiteral", (w, name) => (w.temporalLiteral = name)],
  ["/sqlWriting/inlineEdit/boundEdit", (w, name) => (w.inlineEdit.boundEdit = name)],
  ["/sqlWriting/export/binaryLiteral", (w, name) => (w.export.binaryLiteral = name)],
  ["/sqlWriting/export/rewriteDeclared", (w, name) => (w.export.rewriteDeclared = name)],
  ["/sqlWriting/export/declareFromSample", (w, name) => (w.export.declareFromSample = name)],
  ["/sqlWriting/export/typedLiteral", (w, name) => (w.export.typedLiteral = name)],
  ["/sqlWriting/export/columnWriters", (w, name) => (w.export.columnWriters = name)],
  [
    "/sqlWriting/export/createTableKey/clause",
    (w, name) => (w.export.createTableKey = { note: "-- One key.\n", clause: name }),
  ],
  ["/sqlWriting/insertDocuments", (w, name) => (w.insertDocuments = name)],
];

/** The pointers of the slots a package's engine may name a function of its own at, the SDK's `PACKAGE_SQL_WRITING_SLOTS`. */
const PACKAGE_OWN: readonly string[] = [
  "/sqlWriting/inlineEdit/boundEdit",
  "/sqlWriting/export/declareFromSample",
  "/sqlWriting/export/typedLiteral",
  "/sqlWriting/export/createTableKey/clause",
];

describe("unsharedSqlWritingPointers", () => {
  test("an SQL writing name outside Studio's shared functions is answered by its slot's pointer, in member order, and a shared name or null by none", () => {
    // The minimal manifest names shared functions and null only, and an engine stating no SQL writing names nothing.
    expect(unsharedSqlWritingPointers(engine())).toEqual([]);
    expect(unsharedSqlWritingPointers({ sqlWriting: null })).toEqual([]);
    // Every vocabulary name at its own slot is admitted.
    let shared = 0;
    for (const [slot, names] of Object.entries(SHARED_SQL_WRITING_FUNCTIONS) as [string, readonly string[]][]) {
      // The vocabulary keys the create table key's clause as one word.
      const suffix = slot === "createTableKeyClause" ? "/createTableKey/clause" : `/${slot}`;
      const at = SLOTS.find(([pointer]) => pointer.endsWith(suffix))?.[1];
      if (at === undefined) throw new Error(`no case sets the slot ${slot}`);
      for (const name of names) {
        expect({ slot, name, pointers: unsharedSqlWritingPointers(engine((w) => at(w, name))) }).toEqual({
          slot,
          name,
          pointers: [],
        });
        shared += 1;
      }
    }
    expect(shared).toBe(23);
    // Each slot alone naming what no vocabulary list holds there is its one pointer: a slot's own name, another
    // slot's vocabulary name, a name of the package's own and an inherited member of an object; but at a slot a
    // package may name its own function at, whose name its function table holds (`checkProviderModule`) and whose
    // collision with another slot's shared name the manifest validator refuses (`function-name-shared`).
    const outside = [
      "escapeLiteral",
      "typedLiteral",
      "binaryStandardHex",
      `own${randomUUID().slice(0, 8)}`,
      "toString",
    ];
    for (const [pointer, at] of SLOTS) {
      for (const name of outside) {
        if (pointer.endsWith("/binaryLiteral") && name === "binaryStandardHex") continue;
        expect({ name, pointers: unsharedSqlWritingPointers(engine((w) => at(w, name))) }).toEqual({
          name,
          pointers: PACKAGE_OWN.includes(pointer) ? [] : [pointer],
        });
      }
    }
    expect(unsharedSqlWritingPointers(engine((w) => (w.placeholder = "constructor")))).toEqual([
      "/sqlWriting/placeholder",
    ]);
    // Every offending slot is one pointer, in the manifest's member order whatever order the case set them in.
    const all = engine((w) => {
      for (const [, at] of [...SLOTS].reverse()) at(w, "escapeLiteral");
    });
    expect(unsharedSqlWritingPointers(all)).toEqual(
      SLOTS.map(([pointer]) => pointer).filter((pointer) => !PACKAGE_OWN.includes(pointer)),
    );
  });

  test("a temporal literal stated as data names no function", () => {
    const templated = engine((w) => (w.temporalLiteral = { date: "D('{text}')", timestamp: null }));
    expect(unsharedSqlWritingPointers(templated)).toEqual([]);
  });
});
