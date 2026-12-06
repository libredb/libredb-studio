/**
 * The SQL writing names a package's engine may state (docs/providers/CONTRACT.md, clause S-16): at each function slot
 * of `sqlWriting`, only a name of Studio's shared SQL writing functions at that slot, the SDK's
 * `SHARED_SQL_WRITING_FUNCTIONS`, or null; but at the slots of the SDK's `PACKAGE_SQL_WRITING_SLOTS`, where any name that
 * is no shared one is the package's own function, which the function table's slots read (`readFunctionSlots`), the
 * package's table must export (`checkProviderModule`), Studio binds (./bound-function-slots) and calls on its server
 * (./server-sql-writing), and the manifest validator refuses where it is a shared function of another slot
 * (`function-name-shared`). The SDK's schema reads a name for its form only, since the same schema admits Studio's
 * legacy declarations, which may name an engine's own function; Studio holds the vocabulary rule for a package here, on
 * its own side.
 *
 * `unsharedSqlWritingPointers` is pure and engine-neutral: it reads the SDK's vocabulary and no table of Studio's, so
 * admission's import closure stays free of every table keyed by engine id. Membership is `includes` over a frozen array,
 * so an inherited member of an object (`constructor`, `toString`) is never a shared name.
 */
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";
import {
  PACKAGE_SQL_WRITING_SLOTS,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SqlWritingSlot,
} from "@libredb/provider-sdk/sql";

type SqlWriting = NonNullable<EngineDeclaration["sqlWriting"]>;

/** The member of an engine declaration the check reads. */
export interface SqlWritingNaming {
  readonly sqlWriting: EngineDeclaration["sqlWriting"];
}

/**
 * Each slot in the manifest's member order: its JSON Pointer relative to the engine and the name it states, or null.
 * Typed over `SqlWritingSlot`, so a slot the SDK adds does not compile until it has a pointer here.
 */
const SLOT_NAMES: { readonly [S in SqlWritingSlot]: readonly [string, (writing: SqlWriting) => string | null] } = {
  escapeLiteral: ["/sqlWriting/escapeLiteral", (writing) => writing.escapeLiteral],
  unescapeLiteral: ["/sqlWriting/unescapeLiteral", (writing) => writing.unescapeLiteral],
  quoteIdentifier: ["/sqlWriting/quoteIdentifier", (writing) => writing.quoteIdentifier],
  placeholder: ["/sqlWriting/placeholder", (writing) => writing.placeholder],
  temporalLiteral: [
    "/sqlWriting/temporalLiteral",
    // Templates stated as data name no function.
    (writing) => (typeof writing.temporalLiteral === "string" ? writing.temporalLiteral : null),
  ],
  boundEdit: ["/sqlWriting/inlineEdit/boundEdit", (writing) => writing.inlineEdit.boundEdit],
  binaryLiteral: ["/sqlWriting/export/binaryLiteral", (writing) => writing.export.binaryLiteral],
  rewriteDeclared: ["/sqlWriting/export/rewriteDeclared", (writing) => writing.export.rewriteDeclared],
  declareFromSample: ["/sqlWriting/export/declareFromSample", (writing) => writing.export.declareFromSample],
  typedLiteral: ["/sqlWriting/export/typedLiteral", (writing) => writing.export.typedLiteral],
  columnWriters: ["/sqlWriting/export/columnWriters", (writing) => writing.export.columnWriters],
  createTableKeyClause: [
    "/sqlWriting/export/createTableKey/clause",
    (writing) => writing.export.createTableKey?.clause ?? null,
  ],
  insertDocuments: ["/sqlWriting/insertDocuments", (writing) => writing.insertDocuments],
};

/**
 * The JSON Pointer, relative to the engine, of every SQL writing name `engine` states that is none of Studio's shared
 * functions at its slot, in the manifest's member order; none for an engine whose `sqlWriting` is null, none for a slot
 * stated as null, a create table key stated as null included, none for a temporal literal stated as templates, and none
 * at a slot a package's engine may name a function of its own at (`PACKAGE_SQL_WRITING_SLOTS`).
 */
export function unsharedSqlWritingPointers(engine: SqlWritingNaming): readonly string[] {
  const writing = engine.sqlWriting;
  if (writing === null) return [];
  const ownAdmitted: readonly string[] = PACKAGE_SQL_WRITING_SLOTS;
  return (Object.keys(SLOT_NAMES) as SqlWritingSlot[]).flatMap((slot) => {
    if (ownAdmitted.includes(slot)) return [];
    const [pointer, nameOf] = SLOT_NAMES[slot];
    const name = nameOf(writing);
    const shared: readonly string[] = SHARED_SQL_WRITING_FUNCTIONS[slot];
    return name === null || shared.includes(name) ? [] : [pointer];
  });
}
