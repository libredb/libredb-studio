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
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { MONGODB_INSERT_DOCUMENTS } from "@/lib/db/providers/document/mongodb/sql-writing";
import { CASSANDRA_CREATE_TABLE_KEY_CLAUSE } from "@/lib/db/providers/sql/cassandra/sql-writing";
import { cassandraLiteral, cqlFrozenNested } from "@/lib/db/providers/sql/cassandra/typed-literals";
import { MSSQL_BOUND_EDIT, MSSQL_TYPED_LITERAL } from "@/lib/db/providers/sql/mssql-sql-writing";
import {
  ORACLE_BOUND_EDIT,
  ORACLE_COLUMN_WRITERS,
  ORACLE_TEMPORAL_LITERAL,
} from "@/lib/db/providers/sql/oracle-sql-writing";
import { SNOWFLAKE_DECLARE_FROM_SAMPLE } from "@/lib/db/providers/sql/snowflake/sql-writing";
import { randomUUID } from "node:crypto";
import { SHARED_SQL_WRITING_FUNCTIONS, type SqlWritingSlot } from "@libredb/provider-sdk/sql";
import {
  composeSharedSqlWriting,
  composeSqlWriting,
  SQL_WRITING,
  SQL_WRITING_FUNCTIONS,
  sqlWritingFor,
} from "@/lib/db/sql-writing";
import type { SqlWritingFunctions } from "@/lib/db/sql-writing";
import * as exportShared from "@/lib/db/sql-writing/export-shared";
import * as shared from "@/lib/db/sql-writing/shared";
import type { SqlWritingSpec } from "@/lib/db/sql-writing/types";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const IDS = Object.keys(BUNDLED_SQL_WRITING) as BundledEngineId[];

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
  temporalLiterals: (entry) => entry.temporalLiteral,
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
    const name = SLOT_NAMES[kind](BUNDLED_SQL_WRITING[id]);
    return name === null || isShared(kind, name);
  }),
);

describe("Studio's SQL writing, composed from the declarations", () => {
  test("each row is its declaration's SQL writing composed with Studio's SQL writing function table", () => {
    expect(Object.keys(SQL_WRITING)).toEqual(IDS);
    for (const id of IDS) {
      const entry = BUNDLED_SQL_WRITING[id];
      const row = SQL_WRITING[id];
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
    const mysql = SQL_WRITING.mysql;
    expect(BUNDLED_SQL_WRITING.mysql.insertDocuments).toBeNull();
    expect(Object.keys(mysql)).toEqual([
      "escapeLiteral",
      "unescapeLiteral",
      "quoteIdentifier",
      "placeholder",
      "temporalLiteral",
      "inlineEdit",
      "export",
    ]);
    expect(Object.keys(mysql.inlineEdit)).toEqual(["instantTypeNames", "exactDecimalTypeNames", "float64TypeNames"]);
    expect(Object.keys(mysql.export)).toEqual([
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
    ]);
    // Every row whose declaration states no placeholder composes to a null placeholder, and some declarations do.
    const unbound = IDS.filter((id) => BUNDLED_SQL_WRITING[id].placeholder === null);
    expect(unbound.length).toBeGreaterThan(0);
    for (const id of unbound) {
      expect({ id, placeholder: SQL_WRITING[id].placeholder }).toEqual({ id, placeholder: null });
    }
    expect(SQL_WRITING.mysql.temporalLiteral).toBeNull();
    // Every hook stated by name is there, bound.
    expect(Object.keys(SQL_WRITING.cassandra.export)).toEqual([
      "ddlTypes",
      "standsAlone",
      "bareSpelling",
      "typeVocabulary",
      "binaryLiteral",
      "nonFinite",
      "insertForm",
      "rewriteDeclared",
      "typedLiteral",
      "createTableKey",
    ]);
    expect(SQL_WRITING.cassandra.export.createTableKey).toEqual({
      note: BUNDLED_SQL_WRITING.cassandra.export.createTableKey?.note ?? "",
      clause: CASSANDRA_CREATE_TABLE_KEY_CLAUSE,
    });
    expect(SQL_WRITING.mongodb.insertDocuments).toBe(MONGODB_INSERT_DOCUMENTS);
    expect(Object.keys(SQL_WRITING.oracle.inlineEdit)).toContain("boundEdit");
    // A composition of an entry stating every hook null leaves every hook out.
    const bare = composeSqlWriting(
      "oracle",
      {
        ...BUNDLED_SQL_WRITING.oracle,
        temporalLiteral: null,
        inlineEdit: { ...BUNDLED_SQL_WRITING.oracle.inlineEdit, boundEdit: null },
        export: { ...BUNDLED_SQL_WRITING.oracle.export, columnWriters: null, typedLiteral: null },
      },
      SQL_WRITING_FUNCTIONS,
    );
    expect(bare.temporalLiteral).toBeNull();
    expect(Object.hasOwn(bare.inlineEdit, "boundEdit")).toBe(false);
    expect(Object.hasOwn(bare.export, "columnWriters")).toBe(false);
    expect(Object.hasOwn(bare.export, "typedLiteral")).toBe(false);
  });

  test("each type pattern is compiled once, when its row is composed", () => {
    expect(IDS.length).toBeGreaterThan(0);
    for (const id of IDS) {
      const declared = BUNDLED_SQL_WRITING[id].export.typeVocabulary;
      const vocabulary = SQL_WRITING[id].export.typeVocabulary;
      // A composition of the same declaration compiles its own.
      const again = composeSqlWriting(id, BUNDLED_SQL_WRITING[id], SQL_WRITING_FUNCTIONS).export.typeVocabulary;
      for (const member of ["floatType", "exactNumericType", "numericWrapper"] as const) {
        expect(vocabulary[member]).toBeInstanceOf(RegExp);
        expect({ id, member, source: vocabulary[member].source, flags: vocabulary[member].flags }).toEqual({
          id,
          member,
          ...declared[member],
        });
        // The same objects on every read.
        expect(sqlWritingFor(id).export.typeVocabulary[member]).toBe(vocabulary[member]);
        expect(again[member]).not.toBe(vocabulary[member]);
        expect(again[member]).toEqual(vocabulary[member]);
      }
    }
  });

  test("every declared bare type name is its own entry of the bare type families, `__proto__` included", () => {
    const declared = BUNDLED_SQL_WRITING.postgres;
    const vocabulary = declared.export.typeVocabulary;
    const composed = composeSqlWriting(
      "postgres",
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
      expect({ id, frozen: frozenThrough(SQL_WRITING[id]) }).toEqual({ id, frozen: true });
    }
    // A type pattern is a RegExp, left unfrozen: its lastIndex is the engine's to write.
    expect(Object.isFrozen(SQL_WRITING.postgres.export.typeVocabulary.floatType)).toBe(false);
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const mysql = BUNDLED_SQL_WRITING.mysql;
    expect(() =>
      composeSqlWriting(
        "mysql",
        { ...mysql, export: { ...mysql.export, typedLiteral: "typedLiteral" } },
        SQL_WRITING_FUNCTIONS,
      ),
    ).toThrow('mysql names the function "typedLiteral", which Studio holds no function for.');
    const postgres = BUNDLED_SQL_WRITING.postgres;
    expect(() =>
      composeSqlWriting("postgres", { ...postgres, escapeLiteral: "binaryLiteral" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('postgres names the function "binaryLiteral", which Studio holds no function for.');
    // A shared function's vocabulary name at another slot than its own binds nothing there.
    expect(() =>
      composeSqlWriting("postgres", { ...postgres, escapeLiteral: "binaryStandardHex" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('postgres names the function "binaryStandardHex", which Studio holds no function for.');
    // A slot's own name binds only an engine's own function there, which postgres holds none of at escapeLiteral.
    expect(() =>
      composeSqlWriting("postgres", { ...postgres, escapeLiteral: "escapeLiteral" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('postgres names the function "escapeLiteral", which Studio holds no function for.');
    expect(() =>
      composeSqlWriting("postgres", { ...postgres, quoteIdentifier: "toString" }, SQL_WRITING_FUNCTIONS),
    ).toThrow('postgres names the function "toString", which Studio holds no function for.');
    const cassandra = BUNDLED_SQL_WRITING.cassandra;
    expect(() =>
      composeSqlWriting(
        "cassandra",
        { ...cassandra, export: { ...cassandra.export, createTableKey: { note: "", clause: "typedLiteral" } } },
        SQL_WRITING_FUNCTIONS,
      ),
    ).toThrow('cassandra names the function "typedLiteral", which Studio holds no function for.');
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

    // An engine Studio does not ship gets every shared function by its vocabulary name, at every slot.
    const [base] = SHARED_ONLY;
    if (base === undefined) throw new Error("no committed declaration names only shared functions");
    const entry = BUNDLED_SQL_WRITING[base];
    const composed = composeSharedSqlWriting(PACKAGE_ENGINE, entry);
    expect(composed).toEqual(SQL_WRITING[base]);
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
    // A legacy engine whose own table holds functions binds a vocabulary name too.
    const mysql = composeSqlWriting(
      "mysql",
      { ...BUNDLED_SQL_WRITING.mysql, escapeLiteral: "literalUnicode" },
      SQL_WRITING_FUNCTIONS,
    );
    expect(mysql.escapeLiteral).toBe(shared.literalUnicode);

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
      ["typedLiterals", "typedLiteral"],
      ["boundEdits", "boundEdit"],
      ["createTableKeyClauses", "createTableKeyClause"],
      ["insertDocuments", "insertDocuments"],
    ];
    for (const [kind, name] of cases) {
      expect(() => composeSharedSqlWriting(PACKAGE_ENGINE, naming(entry, kind, name))).toThrow(refused(kind, name));
    }
  });

  test("every committed declaration names a shared block or one of the engine-own functions", () => {
    const named: string[] = [];
    const unbound: string[] = [];
    for (const id of IDS) {
      for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
        const name = SLOT_NAMES[kind](BUNDLED_SQL_WRITING[id]);
        if (name === null) continue;
        const held = ROW_FUNCTIONS[kind](SQL_WRITING[id]);
        const own = SQL_WRITING_FUNCTIONS[kind][id] as Readonly<Record<string, unknown>> | undefined;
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
    // Vacuity: the declarations bind both shared blocks and engine-own functions.
    expect(named.filter((binding) => binding.startsWith("shared ")).length).toBeGreaterThan(0);
    expect(named.filter((binding) => binding.startsWith("own ")).length).toBeGreaterThan(0);
  });

  test("Studio's SQL writing function table holds exactly the functions the committed declarations name, each at its own slot", () => {
    const tableNames = (table: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>) =>
      Object.fromEntries(Object.entries(table).map(([id, slots]) => [id, Object.keys(slots ?? {})]));
    expect(Object.keys(SQL_WRITING_FUNCTIONS)).toEqual(["shared", ...Object.keys(SLOT_NAMES)]);
    for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
      // The engine-own table of a kind holds the names a declaration gives there that are no vocabulary name.
      const named = Object.fromEntries(
        IDS.flatMap((id) => {
          const name = SLOT_NAMES[kind](BUNDLED_SQL_WRITING[id]);
          return name === null || isShared(kind, name) ? [] : [[id, [name]]];
        }),
      );
      expect({ kind, names: tableNames(SQL_WRITING_FUNCTIONS[kind]) }).toEqual({ kind, names: named });
      // Each row runs, at the slot, the very function the table binds there.
      for (const [id, slots] of Object.entries(SQL_WRITING_FUNCTIONS[kind]) as [BundledEngineId, object][]) {
        expect({ kind, id, bound: ROW_FUNCTIONS[kind](SQL_WRITING[id]) === Object.values(slots)[0] }).toEqual({
          kind,
          id,
          bound: true,
        });
      }
    }
    // Some bindings, each an engine's own function and held to exactly the declared names above; the shared functions
    // are bound by name in `shared` alone.
    const bindings = (Object.keys(SLOT_NAMES) as OwnKind[]).flatMap((kind) => Object.keys(SQL_WRITING_FUNCTIONS[kind]));
    expect(bindings.length).toBeGreaterThan(0);
    expect(SQL_WRITING_FUNCTIONS.insertDocuments.mongodb?.insertDocuments).toBe(MONGODB_INSERT_DOCUMENTS);
    expect(SQL_WRITING_FUNCTIONS.createTableKeyClauses.cassandra?.createTableKeyClause).toBe(
      CASSANDRA_CREATE_TABLE_KEY_CLAUSE,
    );
    expect(SQL_WRITING_FUNCTIONS.rewriteDeclareds.cassandra?.rewriteDeclared).toBe(cqlFrozenNested);
    expect(SQL_WRITING_FUNCTIONS.typedLiterals.cassandra?.typedLiteral).toBe(cassandraLiteral);
    expect(SQL_WRITING_FUNCTIONS.boundEdits.mssql?.boundEdit).toBe(MSSQL_BOUND_EDIT);
    expect(SQL_WRITING_FUNCTIONS.typedLiterals.mssql?.typedLiteral).toBe(MSSQL_TYPED_LITERAL);
    expect(SQL_WRITING_FUNCTIONS.temporalLiterals.oracle?.temporalLiteral).toBe(ORACLE_TEMPORAL_LITERAL);
    expect(SQL_WRITING_FUNCTIONS.boundEdits.oracle?.boundEdit).toBe(ORACLE_BOUND_EDIT);
    expect(SQL_WRITING_FUNCTIONS.columnWriters.oracle?.columnWriters).toBe(ORACLE_COLUMN_WRITERS);
    expect(SQL_WRITING_FUNCTIONS.declareFromSamples.snowflake?.declareFromSample).toBe(SNOWFLAKE_DECLARE_FROM_SAMPLE);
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
