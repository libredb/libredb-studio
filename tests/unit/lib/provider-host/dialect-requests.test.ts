/**
 * A package engine's dialect requests (src/lib/provider-host/dialect-requests.ts): `writePackageRequest` calls the
 * function a package engine's dialect row names for a tree click or for Generate Query, through Studio's one entry into
 * the package's function table, with a frozen copy of the object's path and nothing else, and answers its text as the
 * request; a function that declines writes nothing and is refused in Studio's fixed sentence, and a refused answer or a
 * throw is Studio's `PackageFunctionError`, quoting nothing the function wrote.
 *
 * Engines are planted (./planted-editor-engine, no engine id of Studio's), each with its own two functions; every
 * marker is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { GeneratorRefusedError } from "@/lib/db/query-generators";
import { logger } from "@/lib/logger";
import { PACKAGE_REQUEST_DECLINED_SENTENCE, writePackageRequest } from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import { plantedEditorEngine } from "../../../helpers/planted-editor-engine";

/** A planted engine whose tree click and Generate Query requests are written by `table` and `select`. */
function engineWriting(table: ProviderFunction, select: ProviderFunction = table) {
  return plantedEditorEngine({ requests: { table, select } }).record;
}

/** What a call answered, or the error it threw. */
function outcomeOf(call: () => unknown): { readonly answer?: unknown; readonly error?: unknown } {
  try {
    return { answer: call() };
  } catch (error) {
    return { error };
  }
}

describe("writePackageRequest", () => {
  test("a package engine's tree click writes the request its package wrote for the object", () => {
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const json = engineWriting(
      (...args: never[]) => {
        handed.push(args);
        const path = args[0] as readonly string[];
        return JSON.stringify({ read: [path[path.length - 1]] }, null, 2);
      },
      (...args: never[]) => {
        handed.push(args);
        const path = args[0] as readonly string[];
        return JSON.stringify({ read: [path[path.length - 1]], count: 10 }, null, 2);
      },
    );
    const text = engineWriting((path: readonly string[]) => `walk ${path[path.length - 1]}`);
    const path = ["u1", marker];

    expect(writePackageRequest(json, "table", path)).toBe(`{\n  "read": [\n    "${marker}"\n  ]\n}`);
    expect(writePackageRequest(json, "select", path)).toBe(`{\n  "read": [\n    "${marker}"\n  ],\n  "count": 10\n}`);
    expect(writePackageRequest(text, "table", path)).toBe(`walk ${marker}`);
    expect(writePackageRequest(text, "select", path)).toBe(`walk ${marker}`);
    // Each function was handed the path alone, as a frozen copy, never the caller's own list.
    expect(handed).toHaveLength(2);
    for (const args of handed) {
      expect(args).toEqual([path]);
      expect(args[0]).not.toBe(path);
      expect(Object.isFrozen(args[0])).toBe(true);
    }
    expect(Object.isFrozen(path)).toBe(false);
  });

  test("a refused or declined request writes nothing and its sentence quotes nothing", () => {
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const declining = engineWriting(() => null);
      const declined = outcomeOf(() => writePackageRequest(declining, "table", ["u1", marker]));
      expect(declined.error).toBeInstanceOf(GeneratorRefusedError);
      expect((declined.error as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);
      expect(logged).not.toHaveBeenCalled();

      const cases: [string, ProviderFunction, PackageFunctionError["kind"]][] = [
        ["over its bound", () => `${marker}${"x".repeat(4_096)}`, "over-bound"],
        ["holding a tab", () => `walk\t${marker}`, "control-character"],
        ["holding a line separator", () => `walk\u2028${marker}`, "format-character"],
        ["a promise", () => Promise.resolve(`walk ${marker}`), "thenable"],
        [
          "a throw",
          () => {
            throw new Error(`no such object ${marker}`);
          },
          "threw",
        ],
      ];
      for (const [name, fn, kind] of cases) {
        logged.mockClear();
        const engine = engineWriting(fn);
        const { error } = outcomeOf(() => writePackageRequest(engine, "select", ["u1", marker]));
        expect({
          name,
          refused: error instanceof PackageFunctionError,
          kind: (error as PackageFunctionError).kind,
        }).toEqual({ name, refused: true, kind });
        const message = (error as Error).message;
        expect(message).not.toContain(marker);
        expect(message).not.toContain("walk");
        expect(message).toContain("its Generate Query request");
        expect(logged).toHaveBeenCalledTimes(1);
        const [line, named] = logged.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(line).not.toContain(marker);
        expect(named).toEqual({ engine: engine.id, slot: "/editor/dialect/requestFunctions/select", kind });
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("a path of no segments is refused before the package is called", () => {
    let calls = 0;
    const engine = engineWriting(() => {
      calls += 1;
      return "walk";
    });
    expect(() => writePackageRequest(engine, "table", [])).toThrow(
      "Cannot generate a query: the object address has no segments.",
    );
    expect(calls).toBe(0);
  });
});
