/**
 * The object paths entry, `@libredb/provider-sdk/objects`: the order of object paths, also exported by the package
 * root.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as objects from "@libredb/provider-sdk/objects";

describe("the objects entry", () => {
  test("the objects entry exports exactly comparePaths, and the package root exports it by identity", () => {
    const names = Object.keys(objects).sort();
    expect(names).toEqual(["comparePaths"]);
    for (const name of names) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (objects as Record<string, unknown>)[name],
      }).toEqual({
        name,
        same: true,
      });
    }
  });
});
