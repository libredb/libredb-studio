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
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MTC_CONSOLE_DATA, MTC_ROUTES } from "../../src/routes";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };

const ROUTES = MTC_CONSOLE_DATA.routes;

describe("the console data", () => {
  test("the console data equals the legacy dialect and routes", () => {
    const { id, ...dialect } = legacyCapabilities.consoleDialect;
    expect(id).toBe("mtconnect");
    // The legacy routes kept their parameters and keys as records; the data states them as lists, in the same order.
    const routes = legacyCapabilities.consoleRoutes.map((route) => ({
      method: route.method,
      template: route.template,
      op: route.op,
      class: route.class,
      params: Object.entries(route.params).map(([name, kind]) => ({ name, kind })),
      query: Object.entries(route.query).map(([name, key]) => Object.assign({ name }, key)),
      body: route.body,
    }));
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
      expect([route.template, route.params.map((param) => param.name)]).toEqual([
        own.template,
        Object.keys(own.params),
      ]);
      expect([route.template, route.query.map((key) => key.name)]).toEqual([own.template, Object.keys(own.query)]);
    }
  });

  test("every route reads, takes no body, and is a GET", () => {
    expect(ROUTES.map((route) => route.class)).toEqual(Array(9).fill("read"));
    expect(ROUTES.map((route) => route.body)).toEqual(Array(9).fill("none"));
    expect(ROUTES.map((route) => route.method)).toEqual(Array(9).fill("GET"));
    expect(MTC_ROUTES.every((route) => route.method === "GET" && route.reads)).toBe(true);
  });

  test("every query key is the text kind and every path parameter the name kind", () => {
    const kinds = new Set(ROUTES.flatMap((route) => route.query.map((key) => key.kind)));
    const params = new Set(ROUTES.flatMap((route) => route.params.map((param) => param.kind)));
    expect([...kinds]).toEqual(["text"]);
    expect([...params]).toEqual(["name"]);
    // Named rather than counted: a derivation that produced an empty query list for every route
    // would satisfy a set of one kind too, and this says the keys are there.
    expect(
      ROUTES.find((route) => route.op === "sample")
        ?.query.map((key) => key.name)
        .sort(),
    ).toEqual(["count", "deviceType", "from", "path", "to"]);
  });
});
