/**
 * How much of a database ONE inventory read may take, wherever that read is issued from (#789).
 *
 * Three readers, one owner. `POST /api/db/objects/inventory` bounds the object browser's read
 * with these, and `readObjectInventoryForGrounding()` in `src/lib/agent/tools.ts` bounds a
 * run's grounding walk with them; both report a bound with the same sentence, so a reader who
 * meets "inventory limit reached" in the agent panel and in the object browser meets one fact.
 * `POST /api/db/objects/search` refuses, before any listing, a search whose container and kind
 * pairs exceed `INVENTORY_PAIR_LIMIT`, rather than cutting the scan.
 * They were declared twice, once in each module, with a comment in the agent copy saying why:
 * `src/lib/api/object-route.ts` imports `next/server` at its top level, and pulling the request
 * layer into the agent tree to read two integers is a dependency nobody wants. This file is the
 * shared home that removes the reason - it imports nothing - so neither reader owns the numbers
 * and they cannot drift apart.
 *
 * `docs/AGENT.md` states them, and the values are its to follow.
 */

/** The hard ceiling on the objects one inventory read returns. Never a caller parameter. */
export const INVENTORY_LIMIT = 5000;

/** The sentence the object bound is reported with, in both readers. */
export const INVENTORY_TRUNCATION_REASON = "inventory limit reached";

/**
 * The hard ceiling on the LISTINGS one inventory read issues, one per container and kind.
 *
 * `INVENTORY_LIMIT` bounds what comes back and does not bound the work done to get it: a body
 * naming fifty thousand container paths buys fifty thousand sequential round trips, each taking a
 * pool client, under a single rate-limit token, and every one of them may legitimately answer zero
 * objects so the object budget never advances. Nothing else in this app limits a request body, so
 * this is the only bound in that path.
 *
 * 1000, which is 142 containers at the seven kinds the richest shipped engine declares. It only ever bites on a
 * fan-out of near-empty containers: at any real object density `INVENTORY_LIMIT` is reached first,
 * because 142 containers holding an average of 36 objects already saturates it. That is the
 * amplification this bounds, rather than a claim about how many schemas a database may have.
 */
export const INVENTORY_PAIR_LIMIT = 1000;

/** The sentence the pair bound is reported with, in both readers. */
export const PAIR_TRUNCATION_REASON = "container and kind pair limit reached";

/**
 * The most rows ONE catalog read of a run's grounding answers: its tables with their columns, its foreign keys or its
 * indexes, each read by one statement (`captureContextSnapshot` in `src/lib/agent/context-snapshot.ts`).
 *
 * Its own number and not the 200 rows of a query result, because that one keeps an answer affordable in a prompt and
 * this answer goes to the server. A table is one row, and a foreign key and an index are one row a column, so a schema
 * of 1,173 tables with 1,911 foreign keys, the largest measured, answers under 2,000 rows a read: 50,000 leaves room
 * for one more than twenty times as large and still ends a catalog nobody sized.
 */
export const CATALOG_READ_MAX_ROWS = 50_000;

/**
 * The most bytes one such read answers, its rows as UTF-8 JSON: 16 MiB, half the 32 MiB one page of the provider host
 * holds, so the limit that refuses is this one, which names itself, and one read stays affordable in process memory.
 */
export const CATALOG_READ_MAX_BYTES = 16_777_216;
