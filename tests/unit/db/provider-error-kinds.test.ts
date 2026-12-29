/**
 * The kinds a provider may raise, from Studio's side.
 *
 * `PROVIDER_ERROR_KINDS` and `CORE_ERROR_KINDS` in `@libredb/provider-sdk/errors` partition the record's kinds. Every
 * error class `src/lib/db/errors.ts` exports takes a kind of one of them, so a class of a core kind is one only core
 * constructs. One core kind reaches a caller through a provider, `read-allowance-exceeded`, raised by the read allowance
 * core hands a provider package.
 *
 * What a provider package's code constructs, where it charges the read allowance and that it assigns no `outcome` are
 * the plugins repository's to hold: a package cannot import Studio's error classes at all, by its package import rule.
 */
import { describe, expect, test } from "bun:test";
import { CORE_ERROR_KINDS, type ErrorKind, PROVIDER_ERROR_KINDS } from "@libredb/provider-sdk/errors";
import { errorKind } from "@/lib/db/error-record";
import * as errorClasses from "@/lib/db/errors";

/** Every class `src/lib/db/errors.ts` exports, by name, with the kind an instance of it takes. */
function declaredClasses(): { readonly name: string; readonly kind: ErrorKind }[] {
  const exported: Record<string, unknown> = errorClasses;
  return Object.entries(exported).flatMap(([name, value]) =>
    typeof value === "function" && value.prototype instanceof Error
      ? [{ name, kind: errorKind(Object.create(value.prototype as object)) }]
      : [],
  );
}

describe("the kinds a provider may raise", () => {
  const classes = declaredClasses();
  const coreKinds: readonly string[] = CORE_ERROR_KINDS;
  const providerKinds: readonly string[] = PROVIDER_ERROR_KINDS;

  test("every error class Studio declares has a kind the contract places", () => {
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((item) => !providerKinds.includes(item.kind) && !coreKinds.includes(item.kind))).toEqual([]);
    expect(classes.filter((item) => item.kind === "internal")).toEqual([]);
    const classKinds = new Set(classes.map((item) => item.kind));
    expect(PROVIDER_ERROR_KINDS.filter((kind) => !classKinds.has(kind))).toEqual([]);
  });
});

describe("the one core kind a provider passes on", () => {
  test("the read allowance's refusal is a class of a core kind, the one core kind a provider passes on", () => {
    const core: readonly string[] = CORE_ERROR_KINDS;
    expect(core).toContain("read-allowance-exceeded");
    expect(errorKind(new errorClasses.ReadAllowanceExceededError("spent", "postgres"))).toBe("read-allowance-exceeded");
  });
});
