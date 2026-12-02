/**
 * The one naming rule of a built-in sample: its seed id, the variable that switches it and the variable that overrides
 * its path all follow from its engine id, so no sample states them by hand and no package can make Studio read a
 * variable of its own choosing. For an engine id `<id>`, `<ID>` being it in upper case:
 * - the seed id is `<id>-embedded-sample`, the connection id `seed:<id>-embedded-sample`;
 * - the switch is `<ID>_EMBEDDED_SAMPLE`;
 * - the path override is `<ID>_EMBEDDED_SAMPLE_PATH`.
 * An engine id is a lower-case letter, then up to 31 lower-case letters or digits (the manifest schema's `engineId`), so
 * upper-casing it is one to one and no derived name is another engine's.
 *
 * `SAMPLE_SWITCH_VARIABLE_FORM` and `SAMPLE_PATH_VARIABLE_FORM` are exactly the rule's image over every engine id: the
 * governance preflight (src/lib/governance/preflight.ts) runs before any provider package is admitted, so it reads
 * every set variable of the switch form, and the launcher (bin/lib/launcher-utils.mjs), which runs before the server
 * and ships without src, holds its own copy of the path form, which tests/unit/launcher-utils.test.ts holds equal to
 * this one.
 *
 * Imports nothing, so the boot hook, the preflight and the launcher's test reach no other module through it.
 */

/** An engine id's form, the manifest schema's `engineId`. */
const ENGINE_ID = /^[a-z][a-z0-9]{0,31}$/;

/** Every name the switch rule yields, and no other. */
export const SAMPLE_SWITCH_VARIABLE_FORM = /^[A-Z][A-Z0-9]{0,31}_EMBEDDED_SAMPLE$/;

/** Every name the path override rule yields, and no other. */
export const SAMPLE_PATH_VARIABLE_FORM = /^[A-Z][A-Z0-9]{0,31}_EMBEDDED_SAMPLE_PATH$/;

/** `engine`, checked to be an engine id. */
function engineId(engine: string): string {
  if (!ENGINE_ID.test(engine)) throw new Error(`${JSON.stringify(engine)} is not an engine id`);
  return engine;
}

/**
 * The seed id of `engine`'s sample.
 *
 * @throws {Error} Naming the value, for one that is not an engine id.
 */
export function sampleSeedId(engine: string): string {
  return `${engineId(engine)}-embedded-sample`;
}

/**
 * The variable that switches `engine`'s sample.
 *
 * @throws {Error} Naming the value, for one that is not an engine id.
 */
export function sampleSwitchVariable(engine: string): string {
  return `${engineId(engine).toUpperCase()}_EMBEDDED_SAMPLE`;
}

/**
 * The variable that overrides the path of `engine`'s sample.
 *
 * @throws {Error} Naming the value, for one that is not an engine id.
 */
export function samplePathVariable(engine: string): string {
  return `${engineId(engine).toUpperCase()}_EMBEDDED_SAMPLE_PATH`;
}
