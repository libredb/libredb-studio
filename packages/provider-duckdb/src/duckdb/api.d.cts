/**
 * The type of the driver's bundle as the package's build places it beside the entry (`dist/duckdb/api.cjs`,
 * build-steps.mjs), so the literal import in ../driver.ts type-checks from the source tree: the bundle is
 * `@duckdb/node-api` itself, its bindings package replaced by the package's loader, and its `module.exports` is that
 * package's API, which an ES import answers as `default`.
 */
import type * as api from "@duckdb/node-api";

declare const driver: typeof api;
export = driver;
