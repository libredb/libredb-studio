/**
 * The refusal of a connection's `type` that names no engine the server serves (FND-1).
 *
 * A record read from storage or from a request may carry any value in `type`: a connection saved by a newer Studio that
 * shares the same server storage, a hand-edited record, one with no type at all, or one whose type is not text. The
 * server's engine catalog answers every type it serves a record of, and every engine only refused packages name, by
 * its own lookup (`serverEngine` in ./server-catalog); every other value reaches `typeIdRefusal`, which says why it is
 * refused and states the sentence, never normalising the value (no trimming, no lowercasing). Studio bundles no engine
 * of its own, so no value is a type id here: a type is served only by a provider package's record.
 *
 * The refusal sentences live in ./type-id-sentences, which this module re-exports, so the browser's engine catalog
 * store (src/lib/catalog/client-catalog.ts) states the same sentences against the catalog the server serves.
 */
import type { TypeIdRefusal } from "./errors";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "./type-id-sentences";

export type { TypeIdRefusal } from "./errors";
export {
  ABSENT_TYPE_SENTENCE,
  MALFORMED_TYPE_SENTENCE,
  quoteTypeId,
  UNTYPED_CAPABILITIES_SENTENCE,
  unknownTypeSentence,
} from "./type-id-sentences";

/**
 * Why `value`, a type the server's catalog serves no record of, is refused, and the sentence that says so: absent for
 * `undefined`, `null` and `""`, malformed for a value that is not text, and unknown, naming the value, for any other
 * text.
 */
export function typeIdRefusal(value: unknown): TypeIdRefusal {
  if (value === undefined || value === null || value === "")
    return { reason: "absent", sentence: ABSENT_TYPE_SENTENCE };
  if (typeof value !== "string") return { reason: "malformed", sentence: MALFORMED_TYPE_SENTENCE };
  return { reason: "unknown", typeId: value, sentence: unknownTypeSentence(value) };
}
