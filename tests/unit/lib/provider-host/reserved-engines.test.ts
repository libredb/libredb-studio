/**
 * The reserved engine ids as the server and the lock command read them (src/lib/provider-host/reserved-engines.ts).
 * Every package name and engine id of ours is taken from the generated file itself, which
 * tests/unit/reserved-engines.test.ts holds to the published catalog.
 */
import { describe, expect, test } from "bun:test";
import { ENGINE_ID_FORM, PACKAGE_NAME_FORM } from "@/lib/provider-host/providers-lock-format";
import { reservedFor } from "@/lib/provider-host/reserved-engines";
import reservedFile from "../../../../distribution/reserved-engines.json";

const PACKAGES = Object.entries(reservedFile.packages as Record<string, string[]>);

describe("the packages an engine id is reserved for", () => {
  test("are each package the file lists it under, and no other", () => {
    expect(PACKAGES.length).toBeGreaterThan(0);
    for (const engine of new Set(PACKAGES.flatMap(([, engines]) => engines))) {
      const owners = PACKAGES.filter(([, engines]) => engines.includes(engine)).map(([name]) => name);
      expect([engine, reservedFor(engine)]).toEqual([engine, owners]);
    }
  });

  test("are none for an id the file does not list, a member name of an object among them", () => {
    for (const engine of ["acmedb", "constructor", "__proto__", "catalog", ""]) {
      expect([engine, reservedFor(engine)]).toEqual([engine, []]);
    }
  });

  test("have names and ids a lock can hold", () => {
    for (const [name, engines] of PACKAGES) {
      expect(name).toMatch(PACKAGE_NAME_FORM.pattern);
      for (const engine of engines) expect(engine).toMatch(ENGINE_ID_FORM.pattern);
    }
  });
});
