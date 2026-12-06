/**
 * A console stated as data whose route classes the confirmation gate reads, and the statement language that names the
 * `console-route` reader over it, as a planted package engine states them.
 *
 * The console is the GET and POST stand-in dialect (./console-stand-ins), its text bound the schema's maximum, over
 * the stand-in's eight read routes and three routes written here as the classes that are not a read: a payload write
 * as `write`, a point delete as `destructive` and a peer recovery as `admin`, each a POST beside POST read routes of
 * the same prefix. No provider module and no fixture file is read.
 */
import type { ConsoleData, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import type { RouteSpec } from "@/lib/db/console/dialect";
import { consoleDataOf, GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES } from "./console-stand-ins";

/** The planted console's Monaco id, also its dialect's id. */
export const CONSOLE_ROUTE_MONACO_ID = "acme-request";

/** The planted console's text bound, the schema's maximum, which its confirmation part states too. */
export const CONSOLE_ROUTE_TEXT_BYTES = 1_048_576;

/** The planted dialect: the GET and POST stand-in under the planted Monaco id and text bound. */
export const CONSOLE_ROUTE_SPEC = Object.freeze({
  ...GET_POST_STAND_IN,
  id: CONSOLE_ROUTE_MONACO_ID,
  maxTextBytes: CONSOLE_ROUTE_TEXT_BYTES,
});

/** The three routes stated as a class that is not a read, each a POST under the read routes' prefix. */
const ASKING_ROUTES: readonly RouteSpec[] = [
  {
    method: "POST",
    template: "collections/{collection_name}/points/payload",
    op: "set_payload",
    class: "write",
    params: { collection_name: "name" },
    query: {},
    body: "optional",
  },
  {
    method: "POST",
    template: "collections/{collection_name}/points/delete",
    op: "delete_points",
    class: "destructive",
    params: { collection_name: "name" },
    query: {},
    body: "optional",
  },
  {
    method: "POST",
    template: "cluster/recover",
    op: "recover_current_peer",
    class: "admin",
    params: {},
    query: {},
    body: "none",
  },
];

/** The planted table: the stand-in's routes, each a read, then the three asking routes. */
export const CONSOLE_ROUTE_ROUTES: readonly RouteSpec[] = Object.freeze([
  ...GET_POST_STAND_IN_ROUTES,
  ...ASKING_ROUTES,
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
