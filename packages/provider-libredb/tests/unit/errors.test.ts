/**
 * The package's failures and how the record throws them (../../src/errors): each class carries the contract kind of the
 * legacy error it replaces (Studio's `DatabaseConfigError`, `ConnectionError`, `QueryError` and the three read budget
 * refusals), `toThrown` turns one into the SDK's `providerError` of its kind and words with the failure as its cause,
 * and `kernelFailure` reads a kernel error by its code as the legacy provider did: `INVALID_ARGUMENT` is the statement's
 * own fault, every other code keeps the `database` kind.
 */
import { describe, expect, test } from "bun:test";
import { open, kv } from "@libredb/libredb";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import {
  kernelFailure,
  LibreDBBudgetRefusal,
  LibreDBConfigError,
  LibreDBConnectionError,
  LibreDBError,
  LibreDBQueryError,
  LibreDBRefusedBeforeSend,
  toThrown,
} from "../../src/errors";

/** The kind and words of what the record throws for `error`. */
function thrownAs(error: unknown): { kind: unknown; message: string; cause: unknown } {
  const thrown = toThrown(error) as Error & { [PROVIDER_ERROR_KEY]?: { kind: unknown } };
  return { kind: thrown[PROVIDER_ERROR_KEY]?.kind, message: thrown.message, cause: thrown.cause };
}

describe("toThrown", () => {
  test.each([
    [new LibreDBConfigError("LibreDB has no in-memory mode"), "config"],
    [new LibreDBConnectionError("The file is not a LibreDB database."), "connection"],
    [new LibreDBQueryError("Usage: get <key>"), "query"],
    [new LibreDBBudgetRefusal("past the rows", "row-budget-refusal"), "row-budget-refusal"],
    [new LibreDBBudgetRefusal("past the bytes", "byte-budget-refusal"), "byte-budget-refusal"],
    [new LibreDBBudgetRefusal("past the time", "time-budget-refusal"), "time-budget-refusal"],
    [new LibreDBError("the store failed", "database"), "database"],
  ] as const)("throws %p as the SDK's error of kind %p, its words kept and itself the cause", (error, kind) => {
    expect(thrownAs(error)).toEqual({ kind, message: error.message, cause: error });
  });

  test("throws a refusal before anything was sent as refused-before-send with outcome not-sent, and no other kind with an outcome", () => {
    const refusal = new LibreDBRefusedBeforeSend(
      "LibreDB has no query plan: there is no plan to estimate for a command",
    );
    const thrown = toThrown(refusal) as Error & { [PROVIDER_ERROR_KEY]?: { kind: unknown; outcome?: unknown } };
    expect(thrown[PROVIDER_ERROR_KEY]).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(thrown.message).toBe(refusal.message);
    const query = toThrown(new LibreDBQueryError("Usage: get <key>")) as Error & {
      [PROVIDER_ERROR_KEY]?: { outcome?: unknown };
    };
    expect(query[PROVIDER_ERROR_KEY]?.outcome).toBeUndefined();
  });

  test("passes anything that is not the package's own error as itself", () => {
    const defect = new TypeError("a defect of ours");
    expect(toThrown(defect)).toBe(defect);
    expect(toThrown("not an error")).toBe("not an error");
  });
});

describe("kernelFailure", () => {
  let dir: string;
  const withStore = <T>(body: (file: string) => T): T => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-errors-"));
    try {
      return body(path.join(dir, "store.libredb"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  /** What `body` raised on a live kernel. */
  const raised = (body: () => void): unknown => {
    try {
      body();
    } catch (error) {
      return error;
    }
    throw new Error("expected the kernel to raise");
  };

  test("a kernel INVALID_ARGUMENT is the statement's own fault, the kernel's words kept", () => {
    const error = withStore((file) => {
      const db = open({ path: file });
      try {
        return raised(() => kv(db).set("\ud800", "x"));
      } finally {
        db.close();
      }
    });
    expect(error).toMatchObject({ code: "INVALID_ARGUMENT" });
    const failure = kernelFailure(error);
    expect(failure).toBeInstanceOf(LibreDBQueryError);
    expect((failure as Error).message).toBe((error as Error).message);
  });

  test("any other kernel code keeps the database kind", () => {
    const error = withStore((file) => {
      const db = open({ path: file });
      db.close();
      return raised(() => kv(db).get("k"));
    });
    expect(error).toMatchObject({ code: "CLOSED" });
    const failure = kernelFailure(error);
    expect(failure).toBeInstanceOf(LibreDBError);
    expect(failure).toMatchObject({ kind: "database", message: (error as Error).message });
  });

  test("the package's own errors and values that are no Error pass as they are", () => {
    const own = new LibreDBQueryError("Usage: get <key>");
    expect(kernelFailure(own)).toBe(own);
    expect(kernelFailure(42)).toBe(42);
  });
});
