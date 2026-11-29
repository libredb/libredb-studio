/**
 * The package's failures as Studio reads them: each class is thrown to Studio as the SDK's `providerError` of its
 * contract kind, with its own words, and any other value as itself.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { MqttConfigError, MqttQueryError, toThrown } from "../../src/errors";
import { MqttSessionError } from "../../src/session";

describe("a failure thrown to Studio", () => {
  test("each failure class is thrown as the provider error of its contract kind, with its own words", () => {
    for (const [failure, kind] of [
      [new MqttConfigError(randomUUID()), "config"],
      [new MqttQueryError(randomUUID()), "query"],
      [new MqttSessionError(randomUUID(), "unreachable"), "query"],
    ] as const) {
      const thrown = toThrown(failure) as Error & { readonly [PROVIDER_ERROR_KEY]?: unknown };
      expect(thrown).not.toBe(failure);
      expect(thrown.message).toBe(failure.message);
      expect(thrown[PROVIDER_ERROR_KEY]).toEqual({ kind });
      expect(thrown.cause).toBe(failure);
    }
  });

  test("a value that is no failure of the package is thrown as itself", () => {
    const defect = new TypeError(randomUUID());
    expect(toThrown(defect)).toBe(defect);
  });
});
