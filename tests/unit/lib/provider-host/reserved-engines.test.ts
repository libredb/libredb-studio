/**
 * The reserved engine ids as the server and the lock command read them (src/lib/provider-host/reserved-engines.ts).
 * Every package name and engine id of ours is taken from the generated file itself, which
 * tests/unit/reserved-engines.test.ts holds to the published catalog.
 */
import { describe, expect, test } from "bun:test";
import { ENGINE_ID_FORM, PACKAGE_NAME_FORM } from "@/lib/provider-host/providers-lock-format";
import { reservedFor, reservedWithoutLine } from "@/lib/provider-host/reserved-engines";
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

describe("the reserved engine ids a lock entry serves without the operator's line", () => {
  // Two packages of ours with an engine each, and an engine no package of ours has.
  const [first, second] = PACKAGES.map(([name, engines]) => ({ name, engine: engines[0] as string }));
  if (first === undefined || second === undefined) throw new Error("the file lists fewer than two packages");
  const entry = { name: "@acme/provider-db", engines: ["acmedb"], source: "local" as const };

  test("are each one of another package, in order, with the packages it is reserved for", () => {
    const engines = ["acmedb", second.engine, first.engine];
    expect(reservedWithoutLine({ ...entry, engines })).toEqual(
      [first, second]
        .map(({ name, engine }) => ({ engine, reservedFor: [name] }))
        .sort((a, b) => (a.engine < b.engine ? -1 : 1)),
    );
    // One of the two handed over leaves the other.
    expect(reservedWithoutLine({ ...entry, engines, reservedEngines: [first.engine] })).toEqual([
      { engine: second.engine, reservedFor: [second.name] },
    ]);
    expect(reservedWithoutLine({ ...entry, engines, reservedEngines: [first.engine, second.engine] })).toEqual([]);
  });

  test("are none for an id nobody reserved and for the package that has it, and not for another package of ours", () => {
    expect(reservedWithoutLine(entry)).toEqual([]);
    expect(reservedWithoutLine({ ...entry, name: first.name, engines: [first.engine] })).toEqual([]);
    expect(reservedWithoutLine({ ...entry, name: first.name, engines: [second.engine] })).toEqual([
      { engine: second.engine, reservedFor: [second.name] },
    ]);
    // A name that only begins as ours does is another package's.
    expect(reservedWithoutLine({ ...entry, name: `${first.name}-acme`, engines: [first.engine] })).toHaveLength(1);
  });

  test("are none for a package the installer fetched, which the published catalog names", () => {
    expect(reservedWithoutLine({ ...entry, engines: [first.engine], source: "registry" })).toEqual([]);
  });
});
