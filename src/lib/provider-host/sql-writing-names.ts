/**
 * The SQL writing names a package's engine may state (docs/providers/CONTRACT.md, clause S-16): at each function slot
 * of `sqlWriting`, only a name of Studio's shared SQL writing functions at that slot, the SDK's
 * `SHARED_SQL_WRITING_FUNCTIONS`, or null; but at the slots of the SDK's `PACKAGE_SQL_WRITING_SLOTS`, where any name that
 * is no shared one is the package's own function, which the function table's slots read (`readFunctionSlots`), the
 * package's table must export (`checkProviderModule`), Studio binds (./bound-function-slots) and calls on its server
 * (./server-sql-writing), and the manifest validator refuses where it is a shared function of another slot
 * (`function-name-shared`). The SDK's schema reads a name for its form only; Studio holds the vocabulary rule for a
 * package here, on its own side.
 *
 * `unsharedSqlWritingPointers` is pure and engine-neutral: it reads the SDK's vocabulary and no table of Studio's, so
 * admission's import closure stays free of every table keyed by engine id. Membership is `includes` over a frozen array,
 * so an inherited member of an object (`constructor`, `toString`) is never a shared name.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { EngineDeclaration, SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import { composeSqlSegments } from "@/lib/db/sql-segments-compose";
import {
  PACKAGE_SQL_WRITING_SLOTS,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SqlWritingSlot,
} from "@libredb/provider-sdk/sql";

/** The member of an engine declaration the check reads, left out where the engine has no SQL writing. */
export interface SqlWritingNaming {
  readonly sqlWriting?: EngineDeclaration["sqlWriting"];
}

/**
 * Each slot in the manifest's member order: its JSON Pointer relative to the engine and the name it states, or null.
 * Typed over `SqlWritingSlot`, so a slot the SDK adds does not compile until it has a pointer here.
 */
const SLOT_NAMES: { readonly [S in SqlWritingSlot]: readonly [string, (writing: SqlWritingFacts) => string | null] } = {
  escapeLiteral: ["/sqlWriting/escapeLiteral", (writing) => writing.escapeLiteral],
  unescapeLiteral: ["/sqlWriting/unescapeLiteral", (writing) => writing.unescapeLiteral],
  quoteIdentifier: ["/sqlWriting/quoteIdentifier", (writing) => writing.quoteIdentifier],
  placeholder: ["/sqlWriting/placeholder", (writing) => writing.placeholder],
  boundEdit: ["/sqlWriting/inlineEdit/boundEdit", (writing) => writing.inlineEdit.boundEdit],
  binaryLiteral: ["/sqlWriting/export/binaryLiteral", (writing) => writing.export.binaryLiteral],
  declareFromSample: [
    "/sqlWriting/export/declareFromSample",
    (writing) => writing.export.declareFromSample ?? absentReading("engines[].sqlWriting.export.declareFromSample"),
  ],
  typedLiteral: ["/sqlWriting/export/typedLiteral", (writing) => writing.export.typedLiteral],
  createTableKeyClause: [
    "/sqlWriting/export/createTableKey/clause",
    (writing) => {
      const key = writing.export.createTableKey ?? absentReading("engines[].sqlWriting.export.createTableKey");
      return key === null ? null : key.clause;
    },
  ],
};

/**
 * The JSON Pointer, relative to the engine, of every SQL writing name `engine` states that is none of Studio's shared
 * functions at its slot, in the manifest's member order; none for an engine that leaves its `sqlWriting` out or takes
 * Studio's standard SQL writing by name, which names no function, none for a slot stated as null or left out, and none at a slot a package's engine may name a function of its own at
 * (`PACKAGE_SQL_WRITING_SLOTS`). A temporal literal is stated as templates or null, never named, so it is no slot.
 */
export function unsharedSqlWritingPointers(engine: SqlWritingNaming): readonly string[] {
  const { sqlWriting: writing } = composeSqlSegments(engine);
  if (writing === null || writing === "standard") return [];
  const ownAdmitted: readonly string[] = PACKAGE_SQL_WRITING_SLOTS;
  return (Object.keys(SLOT_NAMES) as SqlWritingSlot[]).flatMap((slot) => {
    if (ownAdmitted.includes(slot)) return [];
    const [pointer, nameOf] = SLOT_NAMES[slot];
    const name = nameOf(writing);
    const shared: readonly string[] = SHARED_SQL_WRITING_FUNCTIONS[slot];
    return name === null || shared.includes(name) ? [] : [pointer];
  });
}
