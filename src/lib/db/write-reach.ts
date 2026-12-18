/**
 * What Studio can write on an engine, as one value.
 *
 * `none`: on every write path the provider has no code that can send a write, whatever the connection's `readOnly`
 * says. `guarded`: at least one path writes, and every one is refused by a named gate while read-only mode holds.
 * `open`: at least one path sends a write no Studio gate refuses. The value is a fact about Studio's code, not about
 * the engine, the role or the deployment: a database role holding only `SELECT` is still `open`.
 *
 * Pure and UI-free, and it names no engine: Studio's grant of `policy.writeReach` in `./claim-grants.ts` is the static
 * per-engine answer. It is not an MCP criterion, and no MCP code reads it.
 */
export type WriteReach = "none" | "guarded" | "open";
