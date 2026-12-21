/**
 * Every language pack's reading refusal sentences (#1821).
 *
 * `tool-contracts.ts` merges them with the core's rows into the table a reading refusal reads. A language that adds a
 * sentence adds its record to the list here, and a code two languages both claim fails at load.
 */

import { mergeDisjoint } from "../disjoint-merge";

export const LANGUAGE_READING_REFUSAL_TEXT = mergeDisjoint([], "LANGUAGE_READING_REFUSAL_TEXT");
