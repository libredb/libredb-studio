/**
 * The requests a provider package engine's own functions write for its query dialect: where an engine's dialect row
 * names request functions (`editor.dialect.requestFunctions` in its manifest) in place of request templates, a tree
 * click runs, and Generate Query writes into a tab, the text the function the row names answers for the object's path.
 *
 * The function is called on Studio's server only, through Studio's one entry into the package's function table
 * (`callPackageFunction`, ./package-functions), synchronously, with a frozen copy of the object's path and nothing else:
 * no connection, column or scope is handed, so the request is the package's composition from the path alone. Its answer
 * is held to the request form by the SDK's `checkFunctionAnswer`: a text of 1 to `DIALECT_REQUEST_MAX_BYTES` UTF-8 bytes
 * holding no control character but a line feed, no format character and no line or paragraph separator, or null where
 * the function writes no request for that object.
 *
 * The browser never calls a package's function: the standalone shell fetches the text from Studio's server
 * (`POST /api/db/objects/request`), the embedded workspace asks its host, whose server answers with the published
 * library's `writeObjectRequest` (./library-admission), and the VS Code extension's backend calls `writePackageRequest`
 * in its own process. Which engines are written here is
 * the engine's catalog entry, `requestWrittenOnServer` (src/lib/db/query-generators/index.ts), never a type.
 */
import { GeneratorRefusedError } from "@/lib/db/query-generators";
import { objectSegment } from "@/lib/db/query-generators/shared";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { callPackageFunction } from "./package-functions";

/** The request a dialect writes: a tree click's (`table`) or Generate Query's (`select`). */
export type DialectRequestForm = "table" | "select";

/** The two request forms, in the order a dialect row states them. */
export const DIALECT_REQUEST_FORMS: readonly DialectRequestForm[] = Object.freeze(["table", "select"]);

/** The function table slot of each request form. */
const REQUEST_SLOTS = Object.freeze({
  table: "/editor/dialect/requestFunctions/table",
  select: "/editor/dialect/requestFunctions/select",
} as const satisfies Record<DialectRequestForm, string>);

/**
 * The sentence a request is refused with where the package's function answered null for the object: a fixed sentence,
 * quoting nothing of the object or the package.
 */
export const PACKAGE_REQUEST_DECLINED_SENTENCE =
  "Studio writes no request for this object: its provider package writes none for it.";

/**
 * The sentence a request for an engine whose dialect row names no request functions is refused with, before any call:
 * Studio writes that engine's requests in the browser. The route and the library's writer both refuse with it.
 */
export const NOT_WRITTEN_ON_SERVER_SENTENCE =
  "Studio writes this engine's requests in the browser: its query dialect names no request functions.";

/**
 * The request the package serving `engine` writes for the object at `path`, in `form`: the text the function its
 * dialect row names for that form answered, called with a frozen copy of `path` alone.
 *
 * @throws {Error} `objectSegment`'s sentence, for a path of no segments, before the package is called.
 * @throws {GeneratorRefusedError} With `PACKAGE_REQUEST_DECLINED_SENTENCE`, where the function answered null.
 * @throws {PackageFunctionError} Where the function threw or its answer was refused, logged once by
 * `callPackageFunction`, its text quoting nothing the function wrote.
 * @throws {TypeError} A host defect, as `callPackageFunction`'s: `engine` is served by no package, or its row names no
 * function for `form`.
 */
export function writePackageRequest(engine: EngineRecord, form: DialectRequestForm, path: readonly string[]): string {
  objectSegment(path);
  const request = callPackageFunction(engine, REQUEST_SLOTS[form], [path]);
  if (request === null) throw new GeneratorRefusedError(PACKAGE_REQUEST_DECLINED_SENTENCE);
  return request;
}
