/**
 * Studio's SQL writing is composed when its module loads (docs/providers/CONTRACT.md, clause M-79): each engine's row
 * from the SQL writing its declaration authors, projected into src/lib/db/engine-catalog/sql-writing.generated.ts, and
 * Studio's SQL writing function table, `SQL_WRITING_FUNCTIONS`, which binds each function name the declaration gives.
 *
 * The census (tests/unit/db/engine-declarations.test.ts) reads every row back to its declaration fact by fact, and the
 * golden files hold what every reader answers from the rows; this file holds the composition itself: a null hook left
 * out, each type name list a set, each type pattern compiled once, every record frozen, and each name bound at its own
 * slot or refused by name. A type name set is read-only by its `ReadonlySet` type: freezing a Set does not stop its `add`.
 */
import { describe, expect, test } from "bun:test";
import { BUNDLED_SQL_WRITING } from "@/lib/db/engine-catalog/sql-writing.generated";
import { committedPackageEngineDeclaration } from "../../../helpers/committed-package-catalog";
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { randomUUID } from "node:crypto";
import { SHARED_SQL_WRITING_FUNCTIONS, type SqlWritingSlot } from "@libredb/provider-sdk/sql";
import {
  composeSharedSqlWriting,
  composeSqlWriting,
  SQL_WRITING,
  SQL_WRITING_FUNCTIONS,
  SqlWrittenOnServerError,
  sqlWritingFor,
} from "@/lib/db/sql-writing";
import type { SqlWritingFunctions } from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import * as shared from "@/lib/db/sql-writing/shared";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { type LegacyRowOf, legacyRows } from "../../../helpers/legacy-rows";

const IDS = Object.keys(BUNDLED_SQL_WRITING) as BundledEngineId[];
/**
 * LibreDB's SQL writing as its provider package's committed manifest declares it, and its row composed by Studio's
 * composer: the subject of the cases below that read one engine's row. Its generated row stood here before LibreDB, the
 * last bundled engine, moved into its provider package (#3182).
 */
const LIBREDB_WRITING = committedPackageEngineDeclaration("provider-libredb", "libredb")
  .sqlWriting as unknown as LegacyRowOf<typeof BUNDLED_SQL_WRITING>;
const LIBREDB_ROW = composeSqlWriting("libredb", LIBREDB_WRITING, SQL_WRITING_FUNCTIONS);
/** Each committed declaration's id, entry and composed row, and LibreDB's package declaration's after them. */
const SUBJECTS: readonly (readonly [string, typeof LIBREDB_WRITING, typeof LIBREDB_ROW])[] = [
  ...IDS.map((id) => [id, legacyRows(BUNDLED_SQL_WRITING)[id], legacyRows(SQL_WRITING)[id]] as const),
  ["libredb", LIBREDB_WRITING, LIBREDB_ROW],
];

/**
 * Whether `value` is frozen with every object under it, a RegExp left as it is. A Set counts as its own object being
 * frozen, which does not stop its `add`; its members are held read-only by the `ReadonlySet` type, not here.
 */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null || value instanceof RegExp) return true;
  if (value instanceof Set) return Object.isFrozen(value);
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

/** A slot kind of the table that binds an engine's own functions, every member but `shared`. */
type OwnKind = Exclude<keyof SqlWritingFunctions, "shared">;

/** Each slot kind of the table, with the name an entry gives at that slot, or null where it fills none. */
const SLOT_NAMES: Readonly<Record<OwnKind, (entry: SqlWritingEntry) => string | null>> = {
  escapeLiterals: (entry) => entry.escapeLiteral,
  unescapeLiterals: (entry) => entry.unescapeLiteral,
  quoteIdentifiers: (entry) => entry.quoteIdentifier,
  placeholders: (entry) => entry.placeholder,
  // Templates stated as data name no function.
  temporalLiterals: (entry) => (typeof entry.temporalLiteral === "string" ? entry.temporalLiteral : null),
  insertDocuments: (entry) => entry.insertDocuments,
  boundEdits: (entry) => entry.inlineEdit.boundEdit,
  binaryLiterals: (entry) => entry.export.binaryLiteral,
  rewriteDeclareds: (entry) => entry.export.rewriteDeclared,
  declareFromSamples: (entry) => entry.export.declareFromSample,
  typedLiterals: (entry) => entry.export.typedLiteral,
  columnWriters: (entry) => entry.export.columnWriters,
  createTableKeyClauses: (entry) => entry.export.createTableKey?.clause ?? null,
};

/** Each slot kind of the table, with the function a composed row holds at that slot. */
const ROW_FUNCTIONS: Readonly<Record<OwnKind, (row: SqlWritingSpec) => unknown>> = {
  escapeLiterals: (row) => row.escapeLiteral,
  unescapeLiterals: (row) => row.unescapeLiteral,
  quoteIdentifiers: (row) => row.quoteIdentifier,
  placeholders: (row) => row.placeholder,
  temporalLiterals: (row) => row.temporalLiteral,
  insertDocuments: (row) => row.insertDocuments,
  boundEdits: (row) => row.inlineEdit.boundEdit,
  binaryLiterals: (row) => row.export.binaryLiteral,
  rewriteDeclareds: (row) => row.export.rewriteDeclared,
  declareFromSamples: (row) => row.export.declareFromSample,
  typedLiterals: (row) => row.export.typedLiteral,
  columnWriters: (row) => row.export.columnWriters,
  createTableKeyClauses: (row) => row.export.createTableKey?.clause,
};

/** Each slot kind of the table, with the slot of the shared vocabulary it binds, and the slot's path in a declaration. */
const KIND_SLOTS: Readonly<Record<OwnKind, { readonly slot: SqlWritingSlot; readonly path: string }>> = {
  escapeLiterals: { slot: "escapeLiteral", path: "sqlWriting.escapeLiteral" },
  unescapeLiterals: { slot: "unescapeLiteral", path: "sqlWriting.unescapeLiteral" },
  quoteIdentifiers: { slot: "quoteIdentifier", path: "sqlWriting.quoteIdentifier" },
  placeholders: { slot: "placeholder", path: "sqlWriting.placeholder" },
  temporalLiterals: { slot: "temporalLiteral", path: "sqlWriting.temporalLiteral" },
  insertDocuments: { slot: "insertDocuments", path: "sqlWriting.insertDocuments" },
  boundEdits: { slot: "boundEdit", path: "sqlWriting.inlineEdit.boundEdit" },
  binaryLiterals: { slot: "binaryLiteral", path: "sqlWriting.export.binaryLiteral" },
  rewriteDeclareds: { slot: "rewriteDeclared", path: "sqlWriting.export.rewriteDeclared" },
  declareFromSamples: { slot: "declareFromSample", path: "sqlWriting.export.declareFromSample" },
  typedLiterals: { slot: "typedLiteral", path: "sqlWriting.export.typedLiteral" },
  columnWriters: { slot: "columnWriters", path: "sqlWriting.export.columnWriters" },
  createTableKeyClauses: { slot: "createTableKeyClause", path: "sqlWriting.export.createTableKey.clause" },
};

/** `entry` naming `name` at the slot kind `kind`, every other member as it is. */
function naming(entry: SqlWritingEntry, kind: OwnKind, name: string): SqlWritingEntry {
  const exportFacts = (facts: Partial<SqlWritingEntry["export"]>) => ({
    ...entry,
    export: { ...entry.export, ...facts },
  });
  switch (kind) {
    case "escapeLiterals":
      return { ...entry, escapeLiteral: name };
    case "unescapeLiterals":
      return { ...entry, unescapeLiteral: name };
    case "quoteIdentifiers":
      return { ...entry, quoteIdentifier: name };
    case "placeholders":
      return { ...entry, placeholder: name };
    case "temporalLiterals":
      return { ...entry, temporalLiteral: name };
    case "insertDocuments":
      return { ...entry, insertDocuments: name };
    case "boundEdits":
      return { ...entry, inlineEdit: { ...entry.inlineEdit, boundEdit: name } };
    case "binaryLiterals":
      return exportFacts({ binaryLiteral: name });
    case "rewriteDeclareds":
      return exportFacts({ rewriteDeclared: name });
    case "declareFromSamples":
      return exportFacts({ declareFromSample: name });
    case "typedLiterals":
      return exportFacts({ typedLiteral: name });
    case "columnWriters":
      return exportFacts({ columnWriters: name });
    case "createTableKeyClauses":
      return exportFacts({ createTableKey: { note: "", clause: name } });
  }
}

/** The building blocks of ./shared.ts and ./export-shared.ts, by export name. */
const BUILDING_BLOCKS: Readonly<Record<string, unknown>> = { ...shared, ...exportShared };

/** Whether `name` is a vocabulary name at the slot kind `kind`. */
function isShared(kind: OwnKind, name: string): boolean {
  return (SHARED_SQL_WRITING_FUNCTIONS[KIND_SLOTS[kind].slot] as readonly string[]).includes(name);
}

/** A fixture engine id generated at run time, never one Studio ships. */
const PACKAGE_ENGINE = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** The committed entries that name only shared functions, found at run time. */
const SHARED_ONLY = IDS.filter((id) =>
  (Object.keys(SLOT_NAMES) as OwnKind[]).every((kind) => {
    const name = SLOT_NAMES[kind](legacyRows(BUNDLED_SQL_WRITING)[id]);
    return name === null || isShared(kind, name);
  }),
);

describe("Studio's SQL writing, composed from the declarations", () => {
  test("each row is its declaration's SQL writing composed with Studio's SQL writing function table", () => {
    expect(Object.keys(SQL_WRITING)).toEqual(IDS);
    for (const id of IDS) {
      const entry = legacyRows(BUNDLED_SQL_WRITING)[id];
      const row = legacyRows(SQL_WRITING)[id];
      expect({ id, row }).toEqual({ id, row: composeSqlWriting(id, entry, SQL_WRITING_FUNCTIONS) });
      expect(sqlWritingFor(id)).toBe(row);
      // Each type name list a set in the declared order, `all` kept as itself.
      expect([...row.inlineEdit.instantTypeNames]).toEqual([...entry.inlineEdit.instantTypeNames]);
      expect([...row.inlineEdit.exactDecimalTypeNames]).toEqual([...entry.inlineEdit.exactDecimalTypeNames]);
      const float64 = row.inlineEdit.float64TypeNames;
      expect<unknown>(float64 === "all" ? "all" : [...float64]).toEqual(entry.inlineEdit.float64TypeNames);
      // The export's data as declared, the bare spellings and the bare type families as records.
      expect(row.export.ddlTypes).toEqual(entry.export.ddlTypes);
      expect(row.export.standsAlone).toEqual(entry.export.standsAlone);
      expect(row.export.nonFinite).toEqual(entry.export.nonFinite);
      expect(row.export.insertForm).toBe(entry.export.insertForm);
      expect(Object.entries(row.export.bareSpelling)).toEqual(
        entry.export.bareSpelling.map(({ name, spelling }) => [name, spelling]),
      );
      expect<unknown>(Object.entries(row.export.typeVocabulary.bareTypeFamily)).toEqual(
        Object.entries(entry.export.typeVocabulary.bareTypeFamily).flatMap(
          ([kind, names]: [string, readonly string[]]) => names.map((name) => [name, kind]),
        ),
      );
    }
  });

  test("a hook the declaration states as null is left out, and a placeholder or temporal literal stated as null is null", () => {
    const libredb = LIBREDB_ROW;
    expect(LIBREDB_WRITING.insertDocuments).toBeNull();
    expect(Object.keys(libredb)).toEqual([
      "escapeLiteral",
      "unescapeLiteral",
      "quoteIdentifier",
      "placeholder",
      "temporalLiteral",
      "inlineEdit",
      "export",
    ]);
    expect(Object.keys(libredb.inlineEdit)).toEqual(["instantTypeNames", "exactDecimalTypeNames", "float64TypeNames"]);
    expect(Object.keys(libredb.export)).toEqual([
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
    ]);
    // Every row whose declaration states no placeholder composes to a null placeholder. No committed declaration states
    // none since LibreDB's moved into its provider package (#3182), so DuckDB's entry states none here too.
    const unbound = IDS.filter((id) => legacyRows(BUNDLED_SQL_WRITING)[id].placeholder === null);
    for (const id of unbound) {
      expect({ id, placeholder: legacyRows(SQL_WRITING)[id].placeholder }).toEqual({ id, placeholder: null });
    }
    expect(LIBREDB_ROW.temporalLiteral).toBeNull();
    // Every hook stated by name is there, bound. No committed declaration states the declared type rewrite or the
    // CREATE TABLE key, so LibreDB's entry states both, each bound from a function table holding LibreDB's own: the one
    // legacy declaration left since PostgreSQL's and DuckDB's moves into their provider packages (#3177).
    const rewriteDeclared = (declared: string) => `frozen<${declared}>`;
    const createTableKeyClause = (quotedColumns: readonly string[]) => `PRIMARY KEY (${quotedColumns[0]})`;
    const libredbEntry = LIBREDB_WRITING;
    const hooked = composeSqlWriting(
      "libredb",
      {
        ...libredbEntry,
        export: {
          ...libredbEntry.export,
          rewriteDeclared: "rewriteDeclared",
          createTableKey: { note: "-- keyed on the first column", clause: "createTableKeyClause" },
        },
      },
      {
        ...SQL_WRITING_FUNCTIONS,
        rewriteDeclareds: { libredb: { rewriteDeclared } },
        createTableKeyClauses: { libredb: { createTableKeyClause } },
      },
    );
    expect(Object.keys(hooked.export)).toEqual([
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
      "rewriteDeclared",
      "createTableKey",
    ]);
    expect(hooked.export.rewriteDeclared).toBe(rewriteDeclared);
    expect(hooked.export.createTableKey).toEqual({
      note: "-- keyed on the first column",
      clause: createTableKeyClause,
    });
    // A composition of an entry stating every hook null leaves every hook out.
    const bare = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        temporalLiteral: null,
        inlineEdit: { ...LIBREDB_WRITING.inlineEdit, boundEdit: null },
        export: { ...LIBREDB_WRITING.export, columnWriters: null, typedLiteral: null },
      },
      SQL_WRITING_FUNCTIONS,
    );
    expect(bare.temporalLiteral).toBeNull();
    expect(Object.hasOwn(bare.inlineEdit, "boundEdit")).toBe(false);
    expect(Object.hasOwn(bare.export, "columnWriters")).toBe(false);
    expect(Object.hasOwn(bare.export, "typedLiteral")).toBe(false);
  });

  test("a temporal literal stated as data writes a text of its kind's ISO shape through its template, and answers none for any other", () => {
    const entry: SqlWritingEntry = {
      ...LIBREDB_WRITING,
      temporalLiteral: { date: "D('{text}')", timestamp: null },
    };
    for (const row of [
      composeSharedSqlWriting("acme", entry),
      composeSqlWriting("libredb", entry, SQL_WRITING_FUNCTIONS),
    ]) {
      const temporal = row.temporalLiteral;
      expect(temporal).not.toBeNull();
      expect(temporal?.("2026-09-01", "date")).toBe("D('2026-09-01')");
      // Text of another shape, and a kind the data states no template for, are left to the caller's quoting.
      for (const text of ["2026-9-01", "27-JAN-26", "2026-09-01'", "2026-09-01 10:30:00"]) {
        expect(temporal?.(text, "date")).toBeUndefined();
      }
      expect(temporal?.("2026-09-01 10:30:00", "timestamp")).toBeUndefined();
    }
    const timestamped = composeSharedSqlWriting("acme", {
      ...entry,
      temporalLiteral: { date: null, timestamp: "T('{text}')" },
    }).temporalLiteral;
    expect(timestamped?.("2026-09-01 10:30:00", "timestamp")).toBe("T('2026-09-01 10:30:00')");
    for (const text of ["2026-09-01T10:30:00", "2026-09-01 10:30:00.5", "2026-09-01 10:30"]) {
      expect(timestamped?.(text, "timestamp")).toBeUndefined();
    }
  });

  test("each type pattern is compiled once, when its row is composed", () => {
    expect(SUBJECTS.length).toBeGreaterThan(0);
    for (const [id, entry, row] of SUBJECTS) {
      const declared = entry.export.typeVocabulary;
      const vocabulary = row.export.typeVocabulary;
      // A composition of the same declaration compiles its own.
      const again = composeSqlWriting(id, entry, SQL_WRITING_FUNCTIONS).export.typeVocabulary;
      for (const member of ["floatType", "exactNumericType", "numericWrapper"] as const) {
        expect(vocabulary[member]).toBeInstanceOf(RegExp);
        expect({ id, member, source: vocabulary[member].source, flags: vocabulary[member].flags }).toEqual({
          id,
          member,
          ...declared[member],
        });
        // The same objects on every read of a committed row; a package record holds its own composed row, so the
        // registry reads no row of LibreDB's since its move into its provider package (#3182; backlog PP398).
        if (IDS.some((committed) => committed === id)) {
          expect(sqlWritingFor(id as BundledEngineId).export.typeVocabulary[member]).toBe(vocabulary[member]);
        }
        expect(again[member]).not.toBe(vocabulary[member]);
        expect(again[member]).toEqual(vocabulary[member]);
      }
    }
  });

  test("every declared bare type name is its own entry of the bare type families, `__proto__` included", () => {
    const declared = LIBREDB_WRITING;
    const vocabulary = declared.export.typeVocabulary;
    const composed = composeSqlWriting(
      "libredb",
      {
        ...declared,
        export: {
          ...declared.export,
          typeVocabulary: {
            ...vocabulary,
            bareTypeFamily: { ...vocabulary.bareTypeFamily, text: [...vocabulary.bareTypeFamily.text, "__proto__"] },
          },
        },
      },
      SQL_WRITING_FUNCTIONS,
    );
    const families = composed.export.typeVocabulary.bareTypeFamily;
    expect(Object.hasOwn(families, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(families, "__proto__")?.value).toBe("text");
    expect(Object.getPrototypeOf(families)).toBe(Object.prototype);
  });

  test("the rows and their records are frozen", () => {
    expect(Object.isFrozen(SQL_WRITING)).toBe(true);
    for (const id of IDS) {
      expect({ id, frozen: frozenThrough(legacyRows(SQL_WRITING)[id]) }).toEqual({ id, frozen: true });
    }
    // A type pattern is a RegExp, left unfrozen: its lastIndex is the engine's to write.
    expect(Object.isFrozen(LIBREDB_ROW.export.typeVocabulary.floatType)).toBe(false);
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const libredb = LIBREDB_WRITING;
    expect(() =>
      composeSqlWriting(
        "libredb",
        { ...libredb, export: { ...libredb.export, columnWriters: "columnWriters" } },
        SQL_WRITING_FUNCTIONS,
      ),
    ).toThrow('libredb names the function "columnWriters", which Studio holds no function for.');
    expect(() =>
      composeSqlWriting("libredb", { ...libredb, escapeLiteral: "binaryLiteral" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('libredb names the function "binaryLiteral", which Studio holds no function for.');
    // A shared function's vocabulary name at another slot than its own binds nothing there.
    expect(() =>
      composeSqlWriting("libredb", { ...libredb, escapeLiteral: "binaryStandardHex" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('libredb names the function "binaryStandardHex", which Studio holds no function for.');
    // A slot's own name binds only an engine's own function there, which libredb holds none of at escapeLiteral.
    expect(() =>
      composeSqlWriting("libredb", { ...libredb, escapeLiteral: "escapeLiteral" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('libredb names the function "escapeLiteral", which Studio holds no function for.');
    expect(() =>
      composeSqlWriting("libredb", { ...libredb, quoteIdentifier: "toString" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('libredb names the function "toString", which Studio holds no function for.');
    expect(() =>
      composeSqlWriting("libredb", { ...libredb, insertDocuments: "typedLiteral" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('libredb names the function "typedLiteral", which Studio holds no function for.');
  });

  test("a shared function is bound by its vocabulary name, never by an engine", () => {
    // Studio's shared table holds exactly the SDK's vocabulary, slot by slot, each name the building block of that name.
    const sharedTable = SQL_WRITING_FUNCTIONS.shared as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    expect(Object.keys(sharedTable).sort()).toEqual(Object.keys(SHARED_SQL_WRITING_FUNCTIONS).sort());
    for (const [slot, names] of Object.entries(SHARED_SQL_WRITING_FUNCTIONS) as [string, readonly string[]][]) {
      const functions = sharedTable[slot] ?? {};
      expect({ slot, names: Object.keys(functions).sort() }).toEqual({ slot, names: [...names].sort() });
      for (const name of names) {
        expect({ slot, name, block: functions[name] === BUILDING_BLOCKS[name] }).toEqual({ slot, name, block: true });
        expect(typeof functions[name]).toBe("function");
      }
      // No engine keys the shared table: its keys are names, never an id Studio ships.
      expect(Object.keys(functions).filter((name) => IDS.some((id) => id === name))).toEqual([]);
    }
    expect(Object.keys(sharedTable).filter((slot) => IDS.some((id) => id === slot))).toEqual([]);
    expect(frozenThrough(SQL_WRITING_FUNCTIONS.shared)).toBe(true);

    // An engine Studio does not ship gets every shared function by its vocabulary name, at every slot. The base is
    // LibreDB's package declaration, which names only shared functions: a committed declaration that did stood here
    // until LibreDB, the last, moved into its provider package (#3182).
    const base = "libredb";
    const entry = LIBREDB_WRITING;
    expect(SHARED_ONLY).toEqual([]);
    expect(
      (Object.keys(SLOT_NAMES) as OwnKind[]).every((kind) => {
        const name = SLOT_NAMES[kind](entry);
        return name === null || isShared(kind, name);
      }),
    ).toBe(true);
    const composed = composeSharedSqlWriting(PACKAGE_ENGINE, entry);
    expect(composed).toEqual(LIBREDB_ROW);
    expect(frozenThrough(composed)).toBe(true);
    let bound = 0;
    for (const kind of Object.keys(KIND_SLOTS) as OwnKind[]) {
      for (const name of SHARED_SQL_WRITING_FUNCTIONS[KIND_SLOTS[kind].slot] as readonly string[]) {
        const named = naming(entry, kind, name);
        const block = BUILDING_BLOCKS[name];
        expect({
          kind,
          name,
          bound: ROW_FUNCTIONS[kind](composeSharedSqlWriting(PACKAGE_ENGINE, named)) === block,
        }).toEqual({ kind, name, bound: true });
        // A legacy engine binds the same name to the same function, whatever its own table holds.
        expect({
          kind,
          name,
          legacy: ROW_FUNCTIONS[kind](composeSqlWriting(base, named, SQL_WRITING_FUNCTIONS)) === block,
        }).toEqual({ kind, name, legacy: true });
        bound += 1;
      }
    }
    expect(bound).toBe(23);
    // A legacy engine binds a vocabulary name too.
    const legacy = composeSqlWriting(
      "libredb",
      { ...LIBREDB_WRITING, escapeLiteral: "literalUnicode" },
      SQL_WRITING_FUNCTIONS,
    );
    expect(legacy.escapeLiteral).toBe(shared.literalUnicode);

    // Any other name is refused naming the engine, the name and the slot: a slot's own name, another slot's vocabulary
    // name, a name no table holds and an inherited member of an object.
    const refused = (kind: OwnKind, name: string) =>
      `${PACKAGE_ENGINE} names the SQL writing function ${JSON.stringify(name)} at ${KIND_SLOTS[kind].path}, which is none of Studio's shared SQL writing functions.`;
    const cases: [OwnKind, string][] = [
      ["escapeLiterals", "escapeLiteral"],
      ["escapeLiterals", "binaryStandardHex"],
      ["quoteIdentifiers", `acme${randomUUID().slice(0, 8)}`],
      ["quoteIdentifiers", "toString"],
      ["placeholders", "constructor"],
      ["insertDocuments", "insertDocuments"],
    ];
    for (const [kind, name] of cases) {
      expect(() => composeSharedSqlWriting(PACKAGE_ENGINE, naming(entry, kind, name))).toThrow(refused(kind, name));
    }
  });

  test("a package's own function at a slot it may name one at binds Studio's refusal, since Studio's server writes that SQL", () => {
    // The base is LibreDB's package declaration, which names only shared functions: no committed declaration is left
    // since LibreDB, the last, moved into its provider package (#3182).
    const entry = LIBREDB_WRITING;
    expect(
      (Object.keys(SLOT_NAMES) as OwnKind[]).every((kind) => {
        const name = SLOT_NAMES[kind](entry);
        return name === null || isShared(kind, name);
      }),
    ).toBe(true);
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    const cases: [OwnKind, string, (row: SqlWritingSpec) => () => unknown][] = [
      ["typedLiterals", "sqlWriting.export.typedLiteral", (row) => () => row.export.typedLiteral?.(1, "INT", String)],
      [
        "declareFromSamples",
        "sqlWriting.export.declareFromSample",
        (row) => () => row.export.declareFromSample?.("INT", 1),
      ],
      ["boundEdits", "sqlWriting.inlineEdit.boundEdit", (row) => () => row.inlineEdit.boundEdit?.("a", "INT", String)],
      [
        "createTableKeyClauses",
        "sqlWriting.export.createTableKey.clause",
        (row) => () => row.export.createTableKey?.clause(['"a"']),
      ],
    ];
    for (const [kind, path, call] of cases) {
      for (const name of [own, KIND_SLOTS[kind].slot]) {
        const named = naming(entry, kind, name);
        // Both compositions, a package's and one over Studio's table that holds no function of the engine's own.
        for (const row of [
          composeSharedSqlWriting(PACKAGE_ENGINE, named),
          composeSqlWriting(PACKAGE_ENGINE, named, SQL_WRITING_FUNCTIONS),
        ]) {
          expect(call(row)).toThrow(SqlWrittenOnServerError);
          expect(call(row)).toThrow(
            `${PACKAGE_ENGINE} names its provider package's own function at ${path}, which Studio calls on its server only, so this SQL is written there.`,
          );
        }
      }
    }
  });

  test("every committed declaration names a shared block or one of the engine-own functions", () => {
    const named: string[] = [];
    const unbound: string[] = [];
    // LibreDB's package declaration is read beside the committed ones, which hold none since its move (#3182).
    for (const [id, entry, row] of SUBJECTS) {
      for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
        const name = SLOT_NAMES[kind](entry);
        if (name === null) continue;
        const held = ROW_FUNCTIONS[kind](row);
        const own = (SQL_WRITING_FUNCTIONS[kind] as Readonly<Record<string, unknown>>)[id] as
          | Readonly<Record<string, unknown>>
          | undefined;
        // A shared block by its vocabulary name, or an engine's own function by its slot's own name under its engine.
        if (isShared(kind, name) && held === BUILDING_BLOCKS[name]) named.push(`shared ${id}:${kind}`);
        else if (
          name === KIND_SLOTS[kind].slot &&
          own !== undefined &&
          Object.hasOwn(own, name) &&
          own[name] === held
        ) {
          named.push(`own ${id}:${kind}`);
        } else unbound.push(`${id}:${kind}=${name}`);
      }
    }
    expect(unbound).toEqual([]);
    // Vacuity: the declarations bind shared blocks. No committed declaration names an engine-own function since
    // PostgreSQL's typed literal left with its move into its provider package (#3177), after DuckDB's (backlog PP398).
    expect(named.filter((binding) => binding.startsWith("shared ")).length).toBeGreaterThan(0);
    expect(named.filter((binding) => binding.startsWith("own "))).toEqual([]);
  });

  test("Studio's SQL writing function table holds exactly the functions the committed declarations name, each at its own slot", () => {
    const tableNames = (table: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>) =>
      Object.fromEntries(Object.entries(table).map(([id, slots]) => [id, Object.keys(slots ?? {})]));
    expect(Object.keys(SQL_WRITING_FUNCTIONS)).toEqual(["shared", ...Object.keys(SLOT_NAMES)]);
    for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
      // The engine-own table of a kind holds the names a declaration gives there that are no vocabulary name.
      const named = Object.fromEntries(
        IDS.flatMap((id) => {
          const name = SLOT_NAMES[kind](legacyRows(BUNDLED_SQL_WRITING)[id]);
          return name === null || isShared(kind, name) ? [] : [[id, [name]]];
        }),
      );
      expect({ kind, names: tableNames(SQL_WRITING_FUNCTIONS[kind]) }).toEqual({ kind, names: named });
      // Each row runs, at the slot, the very function the table binds there.
      for (const [id, slots] of Object.entries(SQL_WRITING_FUNCTIONS[kind]) as [BundledEngineId, object][]) {
        expect({
          kind,
          id,
          bound: ROW_FUNCTIONS[kind](legacyRows(SQL_WRITING)[id]) === Object.values(slots)[0],
        }).toEqual({
          kind,
          id,
          bound: true,
        });
      }
    }
    // The bindings, each an engine's own function and held to exactly the declared names above; the shared functions
    // are bound by name in `shared` alone.
    const bindings = (Object.keys(SLOT_NAMES) as OwnKind[]).flatMap((kind) => Object.keys(SQL_WRITING_FUNCTIONS[kind]));
    // None since PostgreSQL's typed literal, the last engine-own function, left with its move (#3177; backlog PP398).
    expect(bindings).toEqual([]);
    // No bundled engine binds a declaration from a sample since the last that did moved into its package.
    expect(SQL_WRITING_FUNCTIONS.declareFromSamples).toEqual({});
    // No vocabulary name is a slot's own name, so an engine's own name is never read as a shared one.
    const slotNames = Object.values(KIND_SLOTS).map(({ slot }) => slot);
    expect(
      Object.values(SHARED_SQL_WRITING_FUNCTIONS)
        .flat()
        .filter((name) => slotNames.includes(name as SqlWritingSlot)),
    ).toEqual([]);
    expect(frozenThrough(SQL_WRITING_FUNCTIONS)).toBe(true);
  });
});
