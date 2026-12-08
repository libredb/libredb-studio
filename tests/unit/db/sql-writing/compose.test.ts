/**
 * Studio's SQL writing is composed per engine (docs/providers/CONTRACT.md, clause M-79): each engine's row from the
 * `sqlWriting` segment its catalog entry serves from its package's manifest, and Studio's shared SQL writing functions,
 * `SQL_WRITING_FUNCTIONS`, which bind each function name the declaration gives by its vocabulary name, beside the
 * package's own functions Studio's server hands a composition at the slots a package may name one at.
 *
 * The golden files hold what every reader answers from the rows; this file holds the composition itself: a null hook left
 * out, each type name list a set, each type pattern compiled once, every record frozen, and each name bound at its own
 * slot or refused by name. A type name set is read-only by its `ReadonlySet` type: freezing a Set does not stop its `add`.
 */
import { describe, expect, test } from "bun:test";
import type { SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import { randomUUID } from "node:crypto";
import { SHARED_SQL_WRITING_FUNCTIONS, type SqlWritingSlot } from "@libredb/provider-sdk/sql";
import {
  composeSharedSqlWriting,
  composeSqlWriting,
  type PackageSqlWritingFunctions,
  SQL_WRITING_FUNCTIONS,
  SqlWrittenOnServerError,
  sqlWritingOf,
  sqlWrittenOnServer,
} from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import { NO_CONNECTION_SQL_WRITING } from "@/lib/db/sql-writing/no-connection";
import * as shared from "@/lib/db/sql-writing/shared";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import { sqlWritingFacts } from "../../../helpers/package-catalog";
import { writesAlike } from "./writes-alike";

/**
 * The SQL writing record LibreDB's provider package stated before it took Studio's standard SQL writing by name
 * (#3253), kept as the SDK's SQL writing facts fixture, and its row composed by Studio's composer under LibreDB's id:
 * the subject of the cases below that read one engine's row. Its generated row stood here before LibreDB, the last
 * bundled engine, moved into its provider package (#3182).
 */
const LIBREDB_WRITING: SqlWritingFacts = sqlWritingFacts();
const LIBREDB_ROW = composeSqlWriting("libredb", LIBREDB_WRITING, {});
/** Each subject's id, entry and composed row: the record LibreDB stated, the committed declarations' since its move. */
const SUBJECTS: readonly (readonly [string, typeof LIBREDB_WRITING, typeof LIBREDB_ROW])[] = [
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

/** A slot kind a declaration names a function at, one per slot of the shared vocabulary (`KIND_SLOTS`). */
type OwnKind =
  | "escapeLiterals"
  | "unescapeLiterals"
  | "quoteIdentifiers"
  | "placeholders"
  | "boundEdits"
  | "binaryLiterals"
  | "declareFromSamples"
  | "typedLiterals"
  | "createTableKeyClauses";

/** Each slot kind of the table, with the name an entry gives at that slot, or null where it fills none. */
const SLOT_NAMES: Readonly<Record<OwnKind, (entry: SqlWritingFacts) => string | null>> = {
  escapeLiterals: (entry) => entry.escapeLiteral,
  unescapeLiterals: (entry) => entry.unescapeLiteral,
  quoteIdentifiers: (entry) => entry.quoteIdentifier,
  placeholders: (entry) => entry.placeholder,
  boundEdits: (entry) => entry.inlineEdit.boundEdit,
  binaryLiterals: (entry) => entry.export.binaryLiteral,
  declareFromSamples: (entry) => entry.export.declareFromSample ?? null,
  typedLiterals: (entry) => entry.export.typedLiteral,
  createTableKeyClauses: (entry) => entry.export.createTableKey?.clause ?? null,
};

/** Each slot kind of the table, with the function a composed row holds at that slot. */
const ROW_FUNCTIONS: Readonly<Record<OwnKind, (row: SqlWritingSpec) => unknown>> = {
  escapeLiterals: (row) => row.escapeLiteral,
  unescapeLiterals: (row) => row.unescapeLiteral,
  quoteIdentifiers: (row) => row.quoteIdentifier,
  placeholders: (row) => row.placeholder,
  boundEdits: (row) => row.inlineEdit.boundEdit,
  binaryLiterals: (row) => row.export.binaryLiteral,
  declareFromSamples: (row) => row.export.declareFromSample,
  typedLiterals: (row) => row.export.typedLiteral,
  createTableKeyClauses: (row) => row.export.createTableKey?.clause,
};

/** Each slot kind of the table, with the slot of the shared vocabulary it binds, and the slot's path in a declaration. */
const KIND_SLOTS: Readonly<Record<OwnKind, { readonly slot: SqlWritingSlot; readonly path: string }>> = {
  escapeLiterals: { slot: "escapeLiteral", path: "sqlWriting.escapeLiteral" },
  unescapeLiterals: { slot: "unescapeLiteral", path: "sqlWriting.unescapeLiteral" },
  quoteIdentifiers: { slot: "quoteIdentifier", path: "sqlWriting.quoteIdentifier" },
  placeholders: { slot: "placeholder", path: "sqlWriting.placeholder" },
  boundEdits: { slot: "boundEdit", path: "sqlWriting.inlineEdit.boundEdit" },
  binaryLiterals: { slot: "binaryLiteral", path: "sqlWriting.export.binaryLiteral" },
  declareFromSamples: { slot: "declareFromSample", path: "sqlWriting.export.declareFromSample" },
  typedLiterals: { slot: "typedLiteral", path: "sqlWriting.export.typedLiteral" },
  createTableKeyClauses: { slot: "createTableKeyClause", path: "sqlWriting.export.createTableKey.clause" },
};

/** `entry` naming `name` at the slot kind `kind`, every other member as it is. */
function naming(entry: SqlWritingFacts, kind: OwnKind, name: string): SqlWritingFacts {
  const exportFacts = (facts: Partial<SqlWritingFacts["export"]>) => ({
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
    case "boundEdits":
      return { ...entry, inlineEdit: { ...entry.inlineEdit, boundEdit: name } };
    case "binaryLiterals":
      return exportFacts({ binaryLiteral: name });
    case "declareFromSamples":
      return exportFacts({ declareFromSample: name });
    case "typedLiterals":
      return exportFacts({ typedLiteral: name });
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

describe("Studio's SQL writing, composed from the declarations", () => {
  test("a hook the declaration states as null or leaves out is left out, and a placeholder or temporal literal stated as null is null", () => {
    const libredb = LIBREDB_ROW;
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
    expect(LIBREDB_ROW.temporalLiteral).toBeNull();
    // Every hook stated by name is there, bound. No committed declaration states the CREATE TABLE key, so the record
    // LibreDB stated states it here, bound to the package's own function Studio's server hands the composition.
    const createTableKeyClause = (quotedColumns: readonly string[]) => `PRIMARY KEY (${quotedColumns[0]})`;
    const libredbEntry = LIBREDB_WRITING;
    const hooked = composeSqlWriting(
      "libredb",
      {
        ...libredbEntry,
        export: {
          ...libredbEntry.export,
          createTableKey: { note: "-- keyed on the first column", clause: "createTableKeyClause" },
        },
      },
      { createTableKeyClause },
    );
    expect(Object.keys(hooked.export)).toEqual([
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
      "createTableKey",
    ]);
    expect(hooked.export.createTableKey).toEqual({
      note: "-- keyed on the first column",
      clause: createTableKeyClause,
    });
    // A composition of an entry stating every hook null or leaving it out leaves every hook out.
    const bareExport = structuredClone(LIBREDB_WRITING.export);
    Reflect.deleteProperty(bareExport, "declareFromSample");
    const bare = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        temporalLiteral: null,
        inlineEdit: { ...LIBREDB_WRITING.inlineEdit, boundEdit: null },
        export: { ...bareExport, typedLiteral: null },
      },
      {},
    );
    expect(bare.temporalLiteral).toBeNull();
    expect(Object.hasOwn(bare.inlineEdit, "boundEdit")).toBe(false);
    expect(Object.hasOwn(bare.export, "declareFromSample")).toBe(false);
    expect(Object.hasOwn(bare.export, "typedLiteral")).toBe(false);
  });

  test("a writing row without boolean type names or a CREATE TABLE key composes none of either", () => {
    // An engine with no bare boolean type name and none that needs a CREATE TABLE key leaves both members out
    // (#3247); the composition writes their none: no name read as a boolean, and no key hook.
    const exportFacts = structuredClone(LIBREDB_WRITING.export);
    Reflect.deleteProperty(exportFacts, "createTableKey");
    const { bareTypeFamily } = exportFacts.typeVocabulary;
    Reflect.deleteProperty(bareTypeFamily, "boolean");
    const row = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        export: { ...exportFacts, typeVocabulary: { ...exportFacts.typeVocabulary, bareTypeFamily } },
      },
      {},
    );
    expect(Object.values(row.export.typeVocabulary.bareTypeFamily)).not.toContain("boolean");
    expect(Object.hasOwn(row.export, "createTableKey")).toBe(false);
    // A stated boolean family is read: each of its names is a boolean.
    const named = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        export: {
          ...exportFacts,
          typeVocabulary: { ...exportFacts.typeVocabulary, bareTypeFamily: { ...bareTypeFamily, boolean: ["bit"] } },
        },
      },
      {},
    );
    expect(named.export.typeVocabulary.bareTypeFamily.bit).toBe("boolean");
  });

  test("a writing row without integer, timestamp or binary type names composes no name of that kind", () => {
    // An engine whose result carries the parameters of each such type, or has none, leaves the family out; the
    // composition writes its none, no name read as that kind, and still reads every family it states.
    const exportFacts = structuredClone(LIBREDB_WRITING.export);
    const { bareTypeFamily } = exportFacts.typeVocabulary;
    for (const kind of ["integer", "timestamp", "binary"] as const) Reflect.deleteProperty(bareTypeFamily, kind);
    const row = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        export: { ...exportFacts, typeVocabulary: { ...exportFacts.typeVocabulary, bareTypeFamily } },
      },
      {},
    );
    const kinds = new Set(Object.values(row.export.typeVocabulary.bareTypeFamily));
    for (const kind of ["integer", "timestamp", "binary"]) expect(kinds.has(kind as never)).toBe(false);
    expect(kinds.has("text")).toBe(true);
  });

  test("a type vocabulary that leaves its numeric wrapper out reads every declared type as it stands", () => {
    // An engine whose driver declares no type in a wrapper's spelling leaves the wrapper out (#3253); the composition
    // writes its none, the pattern that matches no type.
    const exportFacts = structuredClone(LIBREDB_WRITING.export);
    const { typeVocabulary } = exportFacts;
    Reflect.deleteProperty(typeVocabulary, "numericWrapper");
    const row = composeSqlWriting("libredb", { ...LIBREDB_WRITING, export: { ...exportFacts, typeVocabulary } }, {});
    const wrapper = row.export.typeVocabulary.numericWrapper;
    expect(wrapper.source).toBe(shared.NO_TYPE_WRAPPER.source);
    expect(wrapper.flags).toBe(shared.NO_TYPE_WRAPPER.flags);
    expect(exportShared.unwrappedNumericType("Nullable(Int64)", wrapper)).toBe("Nullable(Int64)");
    // A stated wrapper is read: its one group is the wrapped type.
    const wrapped = composeSqlWriting(
      "libredb",
      {
        ...LIBREDB_WRITING,
        export: {
          ...exportFacts,
          typeVocabulary: { ...typeVocabulary, numericWrapper: { source: "^Nullable\\((.*)\\)$", flags: "" } },
        },
      },
      {},
    );
    expect(exportShared.unwrappedNumericType("Nullable(Int64)", wrapped.export.typeVocabulary.numericWrapper)).toBe(
      "Int64",
    );
  });

  test("an export that states no sample declaration binds none and writes nothing on the server for it", () => {
    // An engine that reads no type from a value leaves the member out (#3252); the composition writes its none, so no
    // hook is bound, neither in the browser nor on the server, and the export is not written on the server for it.
    const exportFacts = structuredClone(LIBREDB_WRITING.export);
    Reflect.deleteProperty(exportFacts, "declareFromSample");
    const entry: SqlWritingFacts = { ...LIBREDB_WRITING, export: exportFacts };
    expect(Object.hasOwn(composeSqlWriting("libredb", entry, {}).export, "declareFromSample")).toBe(false);
    expect(Object.hasOwn(composeSharedSqlWriting(PACKAGE_ENGINE, entry).export, "declareFromSample")).toBe(false);
    expect(sqlWrittenOnServer({ id: PACKAGE_ENGINE, client: { sqlWriting: entry } })).toEqual({
      export: false,
      boundEdit: false,
    });
    // A package's own function stated there is written on the server.
    const own = `acme${randomUUID().replaceAll("-", "")}`;
    const named: SqlWritingFacts = { ...LIBREDB_WRITING, export: { ...exportFacts, declareFromSample: own } };
    expect(sqlWrittenOnServer({ id: PACKAGE_ENGINE, client: { sqlWriting: named } }).export).toBe(true);
  });

  test("a temporal literal stated as data writes a text of its kind's ISO shape through its template, and answers none for any other", () => {
    const entry: SqlWritingFacts = {
      ...LIBREDB_WRITING,
      temporalLiteral: { date: "D('{text}')", timestamp: null },
    };
    for (const row of [composeSharedSqlWriting("acme", entry), composeSqlWriting("libredb", entry, {})]) {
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
      const again = composeSqlWriting(id, entry, {}).export.typeVocabulary;
      for (const member of ["floatType", "exactNumericType", "numericWrapper"] as const) {
        expect(vocabulary[member]).toBeInstanceOf(RegExp);
        // A wrapper the declaration leaves out composes the pattern that matches no type.
        const stated = declared[member] ?? shared.NO_TYPE_WRAPPER;
        expect({ id, member, source: vocabulary[member].source, flags: vocabulary[member].flags }).toEqual({
          id,
          member,
          source: stated.source,
          flags: stated.flags,
        });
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
      {},
    );
    const families = composed.export.typeVocabulary.bareTypeFamily;
    expect(Object.hasOwn(families, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(families, "__proto__")?.value).toBe("text");
    expect(Object.getPrototypeOf(families)).toBe(Object.prototype);
  });

  test("the rows and their records are frozen", () => {
    // A type pattern is a RegExp, left unfrozen: its lastIndex is the engine's to write.
    expect(Object.isFrozen(LIBREDB_ROW.export.typeVocabulary.floatType)).toBe(false);
  });

  test("the standard word composes to the row a statement written for no connection takes", () => {
    // A package function handed at every slot a package may name one at binds nothing: the word names no function.
    const own: PackageSqlWritingFunctions = {
      typedLiteral: () => "typed",
      declareFromSample: () => "declared",
      boundEdit: () => "bound",
      createTableKeyClause: () => "key",
    };
    expect(composeSharedSqlWriting(PACKAGE_ENGINE, "standard")).toBe(NO_CONNECTION_SQL_WRITING);
    expect(composeSqlWriting(PACKAGE_ENGINE, "standard", {})).toBe(NO_CONNECTION_SQL_WRITING);
    expect(composeSqlWriting(PACKAGE_ENGINE, "standard", own)).toBe(NO_CONNECTION_SQL_WRITING);
    expect(sqlWritingOf({ id: PACKAGE_ENGINE, client: { sqlWriting: "standard" } })).toBe(NO_CONNECTION_SQL_WRITING);
    expect(sqlWritingOf({ id: "libredb", client: { sqlWriting: "standard" } })).toBe(NO_CONNECTION_SQL_WRITING);
  });

  test("the record fixture composes to a row equal to the standard row", () => {
    // The fixture is the record 23 shipped engines stated before they took the standard by name, so the word changes
    // what none of them writes.
    expect(writesAlike(composeSharedSqlWriting(PACKAGE_ENGINE, sqlWritingFacts()), NO_CONNECTION_SQL_WRITING)).toBe(
      true,
    );
  });

  test("the standard row and every record in it are frozen, a type pattern apart", () => {
    expect(frozenThrough(NO_CONNECTION_SQL_WRITING)).toBe(true);
    expect(Object.isFrozen(NO_CONNECTION_SQL_WRITING.export.typeVocabulary.floatType)).toBe(false);
  });

  test("an engine on the standard writing has nothing written on the server", () => {
    expect(sqlWrittenOnServer({ id: PACKAGE_ENGINE, client: { sqlWriting: "standard" } })).toEqual({
      export: false,
      boundEdit: false,
    });
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const libredb = LIBREDB_WRITING;
    // The browser's composition and the server's, which hands no package function at these slots, refuse alike.
    const composers: readonly ((entry: SqlWritingFacts) => unknown)[] = [
      (entry) => sqlWritingOf({ id: "libredb", client: { sqlWriting: entry } }),
      (entry) => composeSqlWriting("libredb", entry, {}),
    ];
    const refusal = (name: string, path: string) =>
      `libredb names the SQL writing function "${name}" at sqlWriting.${path}, which is none of Studio's shared SQL writing functions.`;
    for (const compose of composers) {
      expect(() => compose({ ...libredb, escapeLiteral: "binaryLiteral" })).toThrow(
        refusal("binaryLiteral", "escapeLiteral"),
      );
      // A shared function's vocabulary name at another slot than its own binds nothing there.
      expect(() => compose({ ...libredb, escapeLiteral: "binaryStandardHex" })).toThrow(
        refusal("binaryStandardHex", "escapeLiteral"),
      );
      // A slot's own name binds nothing at a slot no package may name its own function at.
      expect(() => compose({ ...libredb, escapeLiteral: "escapeLiteral" })).toThrow(
        refusal("escapeLiteral", "escapeLiteral"),
      );
      expect(() => compose({ ...libredb, quoteIdentifier: "toString" })).toThrow(
        refusal("toString", "quoteIdentifier"),
      );
      expect(() => compose({ ...libredb, placeholder: "typedLiteral" })).toThrow(
        refusal("typedLiteral", "placeholder"),
      );
    }
  });

  test("a shared function is bound by its vocabulary name, never by an engine", () => {
    // Studio's shared table holds exactly the SDK's vocabulary, slot by slot, each name the building block of that name.
    const sharedTable = SQL_WRITING_FUNCTIONS as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    expect(Object.keys(sharedTable).sort()).toEqual(Object.keys(SHARED_SQL_WRITING_FUNCTIONS).sort());
    for (const [slot, names] of Object.entries(SHARED_SQL_WRITING_FUNCTIONS) as [string, readonly string[]][]) {
      const functions = sharedTable[slot] ?? {};
      expect({ slot, names: Object.keys(functions).sort() }).toEqual({ slot, names: [...names].sort() });
      for (const name of names) {
        expect({ slot, name, block: functions[name] === BUILDING_BLOCKS[name] }).toEqual({ slot, name, block: true });
        expect(typeof functions[name]).toBe("function");
      }
    }
    expect(frozenThrough(SQL_WRITING_FUNCTIONS)).toBe(true);

    // An engine Studio does not ship gets every shared function by its vocabulary name, at every slot. The base is the
    // record LibreDB's package stated, which names only shared functions: a committed declaration that did stood here
    // until LibreDB, the last, moved into its provider package (#3182).
    const base = "libredb";
    const entry = LIBREDB_WRITING;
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
        // The server's composition binds the same name to the same function.
        expect({
          kind,
          name,
          server: ROW_FUNCTIONS[kind](composeSqlWriting(base, named, {})) === block,
        }).toEqual({ kind, name, server: true });
        bound += 1;
      }
    }
    expect(bound).toBe(23);
    // A package function handed at a slot the entry names none at binds nothing there, and a vocabulary name binds.
    const served = composeSqlWriting(
      "libredb",
      { ...LIBREDB_WRITING, export: { ...LIBREDB_WRITING.export, typedLiteral: null } },
      { typedLiteral: () => "never" },
    );
    expect(served.export.typedLiteral).toBeUndefined();
    expect(
      composeSqlWriting("libredb", { ...LIBREDB_WRITING, escapeLiteral: "literalUnicode" }, {}).escapeLiteral,
    ).toBe(shared.literalUnicode);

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
    ];
    for (const [kind, name] of cases) {
      expect(() => composeSharedSqlWriting(PACKAGE_ENGINE, naming(entry, kind, name))).toThrow(refused(kind, name));
    }
  });

  test("a package's own function at a slot it may name one at binds Studio's refusal in the browser, and the function Studio's server hands", () => {
    // The base is the record LibreDB's package stated, which names only shared functions: no committed declaration is
    // left since LibreDB, the last, moved into its provider package (#3182).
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
        // Both compositions handed no package function: the browser's, and the server's.
        for (const row of [
          composeSharedSqlWriting(PACKAGE_ENGINE, named),
          composeSqlWriting(PACKAGE_ENGINE, named, {}),
        ]) {
          expect(call(row)).toThrow(SqlWrittenOnServerError);
          expect(call(row)).toThrow(
            `${PACKAGE_ENGINE} names its provider package's own function at ${path}, which Studio calls on its server only, so this SQL is written there.`,
          );
        }
        // The server's composition handed the package's function binds it at its slot.
        const answer = `answer ${randomUUID()}`;
        const handed = composeSqlWriting(PACKAGE_ENGINE, named, { [KIND_SLOTS[kind].slot]: () => answer });
        expect({ kind, name, answer: call(handed)() }).toEqual({ kind, name, answer });
      }
    }
  });

  test("a package declaration names a shared block at each slot it fills", () => {
    const named: string[] = [];
    const unbound: string[] = [];
    for (const [id, entry, row] of SUBJECTS) {
      for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
        const name = SLOT_NAMES[kind](entry);
        if (name === null) continue;
        const held = ROW_FUNCTIONS[kind](row);
        // A shared block by its vocabulary name.
        if (isShared(kind, name) && held === BUILDING_BLOCKS[name]) named.push(`${id}:${kind}`);
        else unbound.push(`${id}:${kind}=${name}`);
      }
    }
    expect(unbound).toEqual([]);
    // Vacuity: the declarations bind shared blocks.
    expect(named.length).toBeGreaterThan(0);
  });

  test("Studio's SQL writing functions are the shared ones alone, one table per slot, keyed by no engine", () => {
    expect(Object.keys(SQL_WRITING_FUNCTIONS).sort()).toEqual(
      Object.values(KIND_SLOTS)
        .map(({ slot }) => slot)
        .sort(),
    );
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
