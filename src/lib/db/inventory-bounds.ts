/**
 * How much of a database ONE inventory read may take, wherever that read is issued from (#789).
 *
 * Three readers, one owner. `POST /api/db/objects/inventory` bounds the object browser's read with
 * `INVENTORY_LIMIT` and `INVENTORY_PAIR_LIMIT`, and the agent's grounding walk
 * (`src/lib/agent/inventory-walk.ts`) has numbers of its own below and shares the second.
 * `POST /api/db/objects/search` refuses, before any listing, a search whose container and kind
 * pairs exceed `INVENTORY_PAIR_LIMIT`, rather than cutting the scan.
 * The shared ones were declared twice, once in each module, with a comment in the agent copy saying why:
 * `src/lib/api/object-route.ts` imports `next/server` at its top level, and pulling the request
 * layer into the agent tree to read two integers is a dependency nobody wants. This file is the
 * shared home that removes the reason - it imports nothing - so neither reader owns the numbers
 * and they cannot drift apart.
 *
 * `docs/AGENT.md` states them, and the values are its to follow.
 */

/** The hard ceiling on the objects one inventory read returns. Never a caller parameter. */
export const INVENTORY_LIMIT = 5000;

/** The sentence the object browser reports the object bound with. */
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

/** The sentence the object browser reports the pair bound with. */
export const PAIR_TRUNCATION_REASON = "container and kind pair limit reached";

/**
 * The most objects the agent's walk puts into a run's inventory, and the most columns.
 *
 * Twice the object browser's bound, because a schema of 6,000 tables is one people work in and a run needs all of its
 * names. The columns are bounded because they are what costs memory: a table of 60 columns costs about sixty times one
 * of a single column. Measured on a server of 512 MiB with a heap of 384, on 10,000 tables of 60 columns and with two
 * people who asked at the same time: with 300,000 columns the second question ended the server, and with 200,000 it took
 * 482 MiB at the highest.
 */
export const AGENT_INVENTORY_LIMIT = 10_000;
export const AGENT_INVENTORY_COLUMN_LIMIT = 200_000;

/**
 * How many objects of a larger folder the walk describes first, to learn how wide they are. A folder of at most this
 * many is described at once.
 */
export const AGENT_INVENTORY_SAMPLE = 500;

/** How many of the containers it left out or read in part the walk names. Where it has so many, it looks for no more. */
export const AGENT_LEFT_OUT_NAMED_MAX = 30;

/** The most containers one question may be limited to, and the longest name of one. */
export const AGENT_CHOSEN_CONTAINERS_MAX = 100;
export const AGENT_CHOSEN_CONTAINER_NAME_MAX_CHARACTERS = 1_000;

/**
 * How many of the containers beside the chosen ones a run records by name, and how many one answer of the panel's lists
 * names. Further ones are counted.
 */
export const AGENT_LISTED_CONTAINERS_MAX = 10_000;

/**
 * How many containers one request of the panel's lists looks below, and how many it counts the objects of. Each is a
 * read of its own, one after the other, so the bound is what one request may cost.
 */
export const AGENT_CONTAINER_PARENTS_MAX = 20;
export const AGENT_COUNTED_CONTAINERS_MAX = 10;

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
