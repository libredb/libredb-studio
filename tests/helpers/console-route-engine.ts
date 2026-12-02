/**
 * A console stated as data whose route classes the confirmation gate reads, and the statement language that names the
 * `console-route` reader over it, as a planted package engine states them.
 *
 * The console is the Qdrant-shaped stand-in dialect (./console-stand-ins), its text bound the schema's maximum, over
 * the 17 read routes of the committed Qdrant v1 route fixture and three routes of the full fixture stated as the
 * classes that are not a read: a payload write as `write`, a point delete as `destructive` and a peer recovery as
 * `admin`, each a POST beside POST read routes of the same prefix. No legacy provider module is read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConsoleData, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { RouteClass, RouteSpec } from "@/lib/db/console/dialect";
import { consoleDataOf, QDRANT_STAND_IN, type RouteTableJson, standInRoutes } from "./console-stand-ins";

const ROUTE_FIXTURES = join(import.meta.dir, "..", "fixtures", "vector", "routes");
const readTable = (file: string): RouteTableJson =>
  JSON.parse(readFileSync(join(ROUTE_FIXTURES, file), "utf8")) as RouteTableJson;

/** The planted console's Monaco id, also its dialect's id. */
export const CONSOLE_ROUTE_MONACO_ID = "acme-request";

/** The planted console's text bound, the schema's maximum, which its confirmation part states too. */
export const CONSOLE_ROUTE_TEXT_BYTES = 1_048_576;

/** The planted dialect: the Qdrant-shaped stand-in under the planted Monaco id and text bound. */
export const CONSOLE_ROUTE_SPEC = Object.freeze({
  ...QDRANT_STAND_IN,
  id: CONSOLE_ROUTE_MONACO_ID,
  maxTextBytes: CONSOLE_ROUTE_TEXT_BYTES,
});

/** The three routes of the full fixture stated as a class that is not a read, by operation. */
const ASKING: Readonly<Record<string, RouteClass>> = Object.freeze({
  set_payload: "write",
  delete_points: "destructive",
  recover_current_peer: "admin",
});

/** The planted table: the v1 fixture's routes, each a read, then the three asking routes of the full fixture. */
export const CONSOLE_ROUTE_ROUTES: readonly RouteSpec[] = Object.freeze([
  ...standInRoutes(readTable("qdrant-v1.json"), () => "read"),
  ...standInRoutes(
    (({ routes, ...table }) => ({ ...table, routes: routes.filter(({ op }) => Object.hasOwn(ASKING, op)) }))(
      readTable("qdrant-full.json"),
    ),
    ({ op }) => ASKING[op] as RouteClass,
  ),
]);

/** The planted console as a manifest states it (`editor.language.consoleData`). */
export const CONSOLE_ROUTE_DATA: ConsoleData = consoleDataOf(CONSOLE_ROUTE_SPEC, CONSOLE_ROUTE_ROUTES);

/**
 * Statement language data named `name` that reads the planted console's route classes: the `console-route` reader,
 * asking about the three classes that are not a read, deciding alone, out of the safety analysis, its text bound the
 * dialect's, with no agent part.
 */
export function consoleRouteLanguageData(name = "acmerest"): NonNullable<StatementLanguageData> {
  return {
    name,
    confirmation: {
      operations: ["write", "destructive", "admin"],
      reader: "console-route",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: CONSOLE_ROUTE_TEXT_BYTES,
    },
    agent: null,
  };
}
