import type { DatabaseType } from "@/lib/types";
import { censusOf } from "./engine-census";
import { legacyEngineIds } from "./shipped-engines";

/**
 * The Phase 3 census expectation, COMMITTED BEFORE ANY PROVIDER DECLARES ANYTHING (#789).
 *
 * This is the acceptance criterion written first, and it is written in each legacy engine's census module
 * (`editableKinds`, tests/helpers/engine-census/<type-id>.ts) rather than inside the census, so that a task which
 * cannot make the census pass has to change a file that has its own guard rather than quietly widening a literal next
 * to the assertion it is failing.
 *
 * Transcribed from the Phase 3 design's day-one table, one row per (type-id, kind id), and NEVER
 * derived from a build: a census that derived its expectation from the build would agree with any
 * declaration whatsoever. When the two disagree, exactly one of them is wrong, and the repair is
 * to the DECLARATION or to the design, never to the census module.
 *
 * The engine and version each pair was measured on: PostgreSQL 18.4 (Debian 18.4-1.pgdg13+1), Trino 476 and
 * Redis 8.10.0; a pair of an engine whose rows later moved into its package is measured there.
 */
export const EXPECTED_EDITABLE_KINDS: readonly (readonly [DatabaseType, string])[] = Object.freeze(
  legacyEngineIds().flatMap((type) => censusOf(type).editableKinds.map((kind) => [type, kind] as const)),
);

/**
 * Every type-id that declares NO editable kind on day one, committed as a population rather than
 * left as "the rest", because a biconditional is satisfied by a population holding only one side
 * of it: an empty `editableKinds` in the engine's census module is that commitment, and the module states why. Each one
 * owes a section in its own provider doc naming which absence it is.
 */
export const EXPECTED_EDIT_ABSTAINERS: readonly DatabaseType[] = Object.freeze(
  legacyEngineIds().filter((type) => censusOf(type).editableKinds.length === 0),
);

/**
 * The fleet: every legacy engine, the embedded store included, so a new engine is censused the day it lands rather than
 * being silently omitted.
 */
export const EDIT_CENSUS_TYPES: readonly DatabaseType[] = legacyEngineIds();
