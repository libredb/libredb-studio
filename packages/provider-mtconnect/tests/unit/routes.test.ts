/**
 * The console data, which is DERIVED from the guard's route table: the dialect and the routes the editor draws and
 * completes, as the manifest states them in `editor.language.consoleData`.
 *
 * A derivation can still lose the part that matters (a key dropped, an order changed, a parameter renamed) and nothing
 * would fail: the editor would simply stop offering a key that works, or offer one that does not. So the two tables
 * are compared key by key here, and the data is held to the legacy `MTC_CONSOLE_DIALECT` and `MTC_CONSOLE_ROUTES`
 * Studio's tree held at the parent of the move (b2bb8d028), copied into `legacy-capabilities.json`. The legacy console
 * view's parse, completion and generator titles are Studio's own: the shared console reads this data.
 */
import { describe, expect, test } from "bun:test";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ConsoleRoute } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MTC_CONSOLE_DATA, MTC_ROUTES } from "../../src/routes";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

const ROUTES = MTC_CONSOLE_DATA.routes;

/** `route`'s path parameters, none where it leaves them out. */
function paramsOf(route: ConsoleRoute): NonNullable<ConsoleRoute["params"]> {
  return route.params ?? absentReading("engines[].editor.language.consoleData.routes[].params");
}

/** `route`'s query keys, none where it leaves them out. */
function queryOf(route: ConsoleRoute): NonNullable<ConsoleRoute["query"]> {
  return route.query ?? absentReading("engines[].editor.language.consoleData.routes[].query");
}

describe("the console data", () => {
  test("the console data equals the legacy dialect and routes", () => {
    const { id, shortForm, bodyComments, ...dialect } = legacyCapabilities.consoleDialect;
    expect([id, shortForm, bodyComments]).toEqual(["mtconnect", false, false]);
    // The legacy routes kept their parameters and keys as records; the data states them as lists, in the same order,
    // and leaves out a list a route has none of, as it leaves out the dialect's short form and body comments (#3253).
    const routes = legacyCapabilities.consoleRoutes.map((route) => {
      const params = Object.entries(route.params).map(([name, kind]) => ({ name, kind }));
      const query = Object.entries(route.query).map(([name, key]) => Object.assign({ name }, key));
      const stated: Record<string, unknown> = {
        method: route.method,
        template: route.template,
        op: route.op,
        class: route.class,
      };
      if (params.length > 0) stated.params = params;
      if (query.length > 0) stated.query = query;
      stated.body = route.body;
      return stated;
    });
    expect(JSON.stringify(MTC_CONSOLE_DATA)).toBe(JSON.stringify({ dialect, routes }));
    const [engine] = manifestJson.engines;
    expect(JSON.stringify(engine?.editor.language.consoleData)).toBe(JSON.stringify(MTC_CONSOLE_DATA));
  });
});

describe("the derived table is the guard's table", () => {
  test("same routes, same order, same templates", () => {
    expect(ROUTES.length).toBe(9);
    expect(ROUTES.map((route) => route.template)).toEqual(MTC_ROUTES.map((route) => route.template));
    expect(ROUTES.map((route) => route.op)).toEqual(MTC_ROUTES.map((route) => route.op));
  });

  test("same path parameters and same query keys, route by route", () => {
    for (const [index, route] of ROUTES.entries()) {
      const own = MTC_ROUTES[index];
      if (own === undefined) throw new Error(`The guard's table has no route ${index}.`);
      expect([route.template, paramsOf(route).map((param) => param.name)]).toEqual([
        own.template,
        Object.keys(own.params),
      ]);
      expect([route.template, queryOf(route).map((key) => key.name)]).toEqual([own.template, Object.keys(own.query)]);
    }
  });

  test("every route reads, takes no body, and is a GET", () => {
    expect(ROUTES.map((route) => route.class)).toEqual(Array(9).fill("read"));
    expect(ROUTES.map((route) => route.body)).toEqual(Array(9).fill("none"));
    expect(ROUTES.map((route) => route.method)).toEqual(Array(9).fill("GET"));
    expect(MTC_ROUTES.every((route) => route.method === "GET" && route.reads)).toBe(true);
  });

  test("every query key is the text kind and every path parameter the name kind", () => {
    const kinds = new Set(ROUTES.flatMap((route) => queryOf(route).map((key) => key.kind)));
    const params = new Set(ROUTES.flatMap((route) => paramsOf(route).map((param) => param.kind)));
    expect([...kinds]).toEqual(["text"]);
    expect([...params]).toEqual(["name"]);
    // Named rather than counted: a derivation that produced an empty query list for every route
    // would satisfy a set of one kind too, and this says the keys are there.
    const sample = ROUTES.find((route) => route.op === "sample");
    if (sample === undefined) throw new Error("The console data has no sample route.");
    expect(
      queryOf(sample)
        .map((key) => key.name)
        .sort(),
    ).toEqual(["count", "deviceType", "from", "path", "to"]);
  });
});
