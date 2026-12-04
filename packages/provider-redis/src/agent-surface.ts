/**
 * What a session opened under the agent read-only profile answers in place of an editor surface, ported from Studio's
 * legacy provider (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f). A module of its own, holding sentences
 * alone, so the record (`provider.ts`) and the object surface (`objects.ts`) read the same words, and the record's
 * entry loads nothing of the driver's side to reach them.
 */

/**
 * What the object surface answers on a session of the agent read-only profile, in place of a key grouping or a library
 * name: key names count as stored values, so the agent's grounding walk is told why it reads none.
 */
export const KEY_NAMES_WITHHELD =
  "Agent mode on Redis reads metadata only, and key names count as stored values, so no key, key grouping or library name is listed to it.";

/** The refusal of an editor surface on a session of the agent read-only profile, whose reads are its own. */
export const PROFILE_SURFACE_REFUSED =
  "A Redis handle opened under the agent read-only profile answers only the agent's metadata reads, through queryReadOnly.";
