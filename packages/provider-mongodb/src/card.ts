/**
 * The check of mongo's recommendation card, the function the manifest names at `/statementLanguageData/agent/card/check`:
 * the collection index card, one index the run proposes on one collection, which recommend_change records in the plan
 * reading's workflow. Ported from the legacy mongo agent leg's document-index card (`mongoIndexRecommendationSchema` in
 * src/lib/agent/languages/mongo/definitions.ts at 99045ca7a).
 *
 * A card's fields are text leaves, so the index keys and options are written as their JSON text: `keys` the keys
 * document, as in {"status": 1, "created_at": -1}, each value a number or a string ("text", "hashed", "2dsphere"),
 * and `options`, where written, the options document, never holding `key`, since a `key` among the options would
 * replace the keys in the index the user creates. Studio reads the card's fields before the check (each stated leaf a
 * text of its length, every required one written), so the check is handed the card's values alone and refuses a keys
 * or an options text that is not such a document by the card's declared code at its field. Pure, as the slot requires:
 * called synchronously, with `this` undefined, it reads nothing but its argument.
 *
 * What the legacy card also refused, an index the run's captured inventory already lists, is not checked here: the
 * check is handed the card's values and no inventory.
 */
import type { AgentCardCheck, AgentCardCheckRefusal, AgentCardValues } from "@libredb/provider-sdk/calls";

/** The code the card declares for a keys text that is not an index keys document. */
const NOT_INDEX_KEYS = "not-index-keys";

/** The code the card declares for an options text that is not an index options document. */
const NOT_INDEX_OPTIONS = "not-index-options";

/** The JSON object `text` holds, or undefined where it holds no JSON text or a value that is no plain object. */
function jsonObject(text: string): Readonly<Record<string, unknown>> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Whether `text` is an index keys document: a JSON object of at least one key, each value a number or a string. */
function isIndexKeys(text: string): boolean {
  const keys = jsonObject(text);
  if (keys === undefined) return false;
  const values = Object.values(keys);
  return values.length > 0 && values.every((value) => typeof value === "number" || typeof value === "string");
}

/** Whether `text` is an index options document: a JSON object that holds no `key`. */
function isIndexOptions(text: string): boolean {
  const options = jsonObject(text);
  return options !== undefined && !Object.hasOwn(options, "key");
}

/** The collection index card's check: accepted where the keys and any options are their documents, refused at each. */
export function mongoIndexCardCheck(values: AgentCardValues): AgentCardCheck {
  const refusals: AgentCardCheckRefusal[] = [];
  const { keys, options } = values;
  if (typeof keys !== "string" || !isIndexKeys(keys)) refusals.push({ code: NOT_INDEX_KEYS, field: "keys" });
  if (options !== undefined && (typeof options !== "string" || !isIndexOptions(options))) {
    refusals.push({ code: NOT_INDEX_OPTIONS, field: "options" });
  }
  return refusals.length === 0 ? { accepted: true } : { accepted: false, refusals };
}
