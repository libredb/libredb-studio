import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ConsoleDialectSpec, QueryKeySpec, RouteSpec } from "@libredb/provider-sdk/console";
import type { ConsoleData } from "@libredb/provider-sdk/manifest";

/** A console's dialect spec and route table as the shared console grammar reads them. */
export interface DeclaredConsoleTable {
  readonly spec: ConsoleDialectSpec;
  readonly routes: readonly RouteSpec[];
}

/**
 * The console language a declaration states as data, `editor.language.consoleData`, as the shared console reads it:
 * the dialect's spec under `monacoId`, the dialect's id being its Monaco id, and each route in `RouteSpec`'s member
 * order, its params and query keys as records built in the data's list order, so each name is an own member and keeps
 * its place. Each fact the data may leave out is read at its absent reading (`absentReading`): the short form and body
 * comments, false where the dialect states neither, and a route's params and query keys, none where it states none. A
 * query key keeps its words only where the data states them. Every object and list is frozen.
 *
 * Pure, and it imports types and the SDK's leaf table of absent readings only, so no editor module owns it: the browser composes a served package engine's
 * console with it from the page's
 * catalog (both through src/lib/db/editor-language/declared-console.ts), and the confirmation gate's `console-route`
 * reader reads the same table (./console-route-reader.ts), so what the editor draws and what the gate classifies are
 * one table.
 */
export function declaredConsoleLanguage(monacoId: string, data: ConsoleData): DeclaredConsoleTable {
  const { dialect } = data;
  const spec: ConsoleDialectSpec = Object.freeze({
    id: monacoId,
    methods: Object.freeze([...dialect.methods]),
    pathPrefix: dialect.pathPrefix,
    shortForm: dialect.shortForm ?? absentReading("engines[].editor.language.consoleData.dialect.shortForm"),
    commentMarkers: Object.freeze([...dialect.commentMarkers]),
    bodyComments: dialect.bodyComments ?? absentReading("engines[].editor.language.consoleData.dialect.bodyComments"),
    maxTextBytes: dialect.maxTextBytes,
    maxDepth: dialect.maxDepth,
    maxNodes: dialect.maxNodes,
    maxNumericLeaves: dialect.maxNumericLeaves,
    maxScalarLeaves: dialect.maxScalarLeaves,
  });
  const routes = data.routes.map(
    (route): RouteSpec =>
      Object.freeze({
        method: route.method,
        template: route.template,
        op: route.op,
        class: route.class,
        params: Object.freeze(
          Object.fromEntries(
            (route.params ?? absentReading("engines[].editor.language.consoleData.routes[].params")).map(
              ({ name, kind }) => [name, kind],
            ),
          ),
        ),
        query: Object.freeze(
          Object.fromEntries(
            (route.query ?? absentReading("engines[].editor.language.consoleData.routes[].query")).map((key) => [
              key.name,
              queryKeyOf(key),
            ]),
          ),
        ),
        body: route.body,
      }),
  );
  return Object.freeze({ spec, routes: Object.freeze(routes) });
}

/** One query key's spec: its kind, and its words, frozen, where the data states them. */
function queryKeyOf(key: NonNullable<ConsoleData["routes"][number]["query"]>[number]): QueryKeySpec {
  return Object.freeze(
    key.words === undefined ? { kind: key.kind } : { kind: key.kind, words: Object.freeze([...key.words]) },
  );
}
