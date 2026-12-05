/**
 * The type of db2-node's CommonJS entry as the package's build places it beside the bundle
 * (`dist/db2-node/index.cjs`, build-steps.mjs), so the literal import in ../driver.ts type-checks from the source tree.
 * The driver's shape is ../driver.ts's own narrow types; this declares only that its
 * `module.exports` is a value, which an ES import answers as `default`.
 */
declare const api: unknown;
export = api;
