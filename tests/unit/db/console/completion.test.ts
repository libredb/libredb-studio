/** Route completions (vector-family spec 3.4), each checked against the SDK's console grammar. */
import { describe, expect, test } from "bun:test";
import { type ConsoleRefusal, parseConsole } from "@libredb/provider-sdk/console";
import { routeCompletions } from "@/lib/db/console/completion";
import {
  GET_POST_STAND_IN,
  GET_POST_STAND_IN_ROUTES,
  POST_STAND_IN,
  POST_STAND_IN_ROUTES,
} from "../../../helpers/console-stand-ins";

describe("routeCompletions", () => {
  test("offers every route of the method, in table order, its template inserted as plain text", () => {
    expect(
      routeCompletions(GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES, "GET").map((completion) => completion.insertText),
    ).toEqual([
      "/",
      "collections",
      "collections/aliases",
      "collections/{collection_name}",
      "collections/{collection_name}/points/{id}",
      "collections/{collection_name}/optimizations",
    ]);
    const search = routeCompletions(POST_STAND_IN, POST_STAND_IN_ROUTES, "POST")[1];
    expect(search).toEqual({ label: "entities/search", insertText: "entities/search", route: POST_STAND_IN_ROUTES[1] });
  });

  test("the root route is offered as the prefix, never as a blank item, and what it inserts parses", () => {
    const [root] = routeCompletions(GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES, "GET");
    expect(root).toEqual({ label: "/", insertText: "/", route: GET_POST_STAND_IN_ROUTES[0] });
    expect(parseConsole(GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES, `GET ${root.insertText}`).route.op).toBe("root");
  });

  test("a dialect without the short form gets every route with its prefix, so each completion parses", () => {
    const strict = { ...GET_POST_STAND_IN, id: "strict-stand-in", pathPrefix: "/api/", shortForm: false };
    const completions = routeCompletions(strict, GET_POST_STAND_IN_ROUTES, "GET");
    expect(completions.map((completion) => completion.insertText)).toEqual([
      "/api/",
      "/api/collections",
      "/api/collections/aliases",
      "/api/collections/{collection_name}",
      "/api/collections/{collection_name}/points/{id}",
      "/api/collections/{collection_name}/optimizations",
    ]);
    for (const completion of completions) {
      expect(completion.label).toBe(completion.insertText);
      const filled = completion.insertText.replace("{collection_name}", "docs").replace("{id}", "42");
      expect(parseConsole(strict, GET_POST_STAND_IN_ROUTES, `GET ${filled}`).route).toBe(completion.route);
    }
  });

  test("offers nothing after a method the dialect does not take", () => {
    expect(routeCompletions(POST_STAND_IN, POST_STAND_IN_ROUTES, "GET")).toEqual([]);
  });

  test("a completion accepted unedited meets the template refusal rather than running", () => {
    const [completion] = routeCompletions(GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES, "GET").filter((entry) =>
      entry.insertText.includes("{collection_name}"),
    );
    let refusal: unknown;
    try {
      parseConsole(GET_POST_STAND_IN, GET_POST_STAND_IN_ROUTES, `GET ${completion.insertText}`);
    } catch (error) {
      refusal = error;
    }
    expect((refusal as ConsoleRefusal).reason).toBe("path-template");
  });
});
