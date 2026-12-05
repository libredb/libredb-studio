/**
 * The fleet census of object EDIT declarations (#789 Phase 3).
 *
 * WHY THIS FILE EXISTS. Phase 3 makes four (type-id, kind) pairs editable and leaves every other
 * type-id declaring nothing, and both halves are claims about the BUILD. The expectation they
 * are measured against is `tests/helpers/object-edit-expectation.ts`, committed in wave 1 before
 * any provider declared anything and transcribed from the design's day-one table. It was never
 * derived from a declaration, and that independence is the whole value of a census: one that
 * derived its expectation from the build would agree with any declaration whatsoever. When the
 * two disagree, exactly one of them is wrong, and the repair is to the DECLARATION or to the
 * design, never to the expectation.
 *
 * WHAT IT CANNOT SHARE A PROCESS WITH, which is the same thing the Phase 2 source census cannot
 * and is measured rather than inherited: it builds every provider through the REAL
 * `createDatabaseProvider`, and every file under `tests/api/` mocks `@/lib/db` with a
 * `createDatabaseProvider: mock()` answering undefined, which reaches `@/lib/db/factory` through
 * the index re-export. In a shared process this file would read `provider.getCapabilities` off
 * undefined. The runner gives every test file a bun process of its own, so that isolation is
 * already in force and this paragraph is where the requirement is written down.
 *
 * `CENSUS_CONNECTION` comes from `tests/helpers/census-connection.ts`, which both censuses
 * import. It used to be imported from the source census itself, which works and costs the run
 * that census twice: importing a TEST file registers its suite in this process too, so
 * `bun test ./tests/isolated/object-edit-declarations.test.ts` reported fifteen tests where this
 * file then declared six, each of the nine strays building every provider a second time.
 * Under one bun process per test file that double count is in every run. Copying the record
 * instead was the other option and it is the worse one: a second per-type-id
 * `Record<DatabaseType, DatabaseConnection>` goes stale the first time an engine's port moves in
 * only one of them, and the record exists so a new engine without a census module fails by name
 * (tests/unit/engine-census-modules.test.ts) rather than as a missing row, which two records defeat
 * exactly.
 */
import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import { declaredKinds } from "@/lib/db/object-kinds";
import type { DatabaseProvider, ObjectKindSpec } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import {
  EDIT_CENSUS_TYPES,
  EXPECTED_EDITABLE_KINDS,
  EXPECTED_EDIT_ABSTAINERS,
} from "../helpers/object-edit-expectation";
import { censusConnection } from "../helpers/census-connection";

/** `<type-id>/<kind id>`, the shape both halves of the expectation are compared in. */
const pair = (type: DatabaseType, kind: ObjectKindSpec): string => `${type}/${kind.id}`;

/** The committed expectation, flattened to the same shape the measurement produces. */
const EXPECTED_PAIRS: readonly string[] = EXPECTED_EDITABLE_KINDS.map(([type, kind]) => `${type}/${kind}`);

/**
 * Both edit methods, tested with `typeof` and never with `in`.
 *
 * An `in` test walks the prototype chain and would answer true for anything `BaseDatabaseProvider`
 * or `SQLBaseProvider` ever grows under either name, so the biconditional below would start
 * agreeing with a base class rather than with the provider that declared the kind.
 */
const implementsBothEditMethods = (provider: DatabaseProvider): boolean =>
  typeof provider.buildObjectEdit === "function" && typeof provider.applyObjectEdit === "function";

describe("the fleet census of object edit declarations", () => {
  test("exactly five (type-id, kind) pairs declare acceptsSourceEdits", async () => {
    const measured: string[] = [];
    for (const type of EDIT_CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      for (const kind of declaredKinds(provider.getCapabilities())) {
        if (kind.acceptsSourceEdits === true) measured.push(pair(type, kind));
      }
    }
    // The zero-iteration refusal, BY NAME and before any `expect` runs. With no type-id censused,
    // `measured` is empty because nothing was read rather than because the fleet declares
    // nothing, and the comparison below would then fail on a diff that names neither the loop nor
    // the fact that the population was empty.
    if (EDIT_CENSUS_TYPES.length === 0) {
      throw new Error("the census read 0 type-ids, so it certifies nothing about the fleet");
    }
    // The expectation is COMMITTED, transcribed from the design's day-one table, and never derived
    // from the build: a census that derived its expectation from the build would agree with any
    // declaration whatsoever.
    expect(measured.sort()).toEqual([...EXPECTED_PAIRS].sort());
  });

  test("the ABSTAINERS are asserted as a population, not as whatever is left", async () => {
    const declaring: string[] = [];
    const abstaining: string[] = [];
    for (const type of EDIT_CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      const editable = declaredKinds(provider.getCapabilities()).filter((kind) => kind.acceptsSourceEdits === true);
      (editable.length > 0 ? declaring : abstaining).push(type);
    }
    if (declaring.length + abstaining.length === 0) {
      throw new Error("the abstainer census read 0 type-ids, so it certifies nothing about the fleet");
    }
    // A biconditional is satisfied by a population holding only one side of it, so the abstainers
    // are asserted as their own committed list and the three declaring ids are asserted beside
    // them. A run that reached no abstainer would certify nothing about the absence half.
    expect(abstaining.sort()).toEqual([...EXPECTED_EDIT_ABSTAINERS].map(String).sort());
    expect(declaring.sort()).toEqual([...new Set(EXPECTED_EDITABLE_KINDS.map(([type]) => String(type)))].sort());
    expect(declaring.length + abstaining.length).toBe(EDIT_CENSUS_TYPES.length);
  });

  test("a type-id declares an editable kind IF AND ONLY IF it implements BOTH methods", async () => {
    const implementers: string[] = [];
    const abstainers: string[] = [];
    const mismatches: string[] = [];
    for (const type of EDIT_CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      const editable = declaredKinds(provider.getCapabilities()).filter((kind) => kind.acceptsSourceEdits === true);
      // `typeof provider.buildObjectEdit === "function"` and never `"buildObjectEdit" in provider`:
      // an `in` test walks the prototype chain and would answer true for anything the base class
      // ever grows under that name.
      const implemented = implementsBothEditMethods(provider);
      (implemented ? implementers : abstainers).push(type);
      if (implemented !== editable.length > 0) {
        mismatches.push(
          `${type}: ${editable.length} editable kind(s), buildObjectEdit is ` +
            `${typeof provider.buildObjectEdit === "function" ? "implemented" : "absent"} and applyObjectEdit is ` +
            `${typeof provider.applyObjectEdit === "function" ? "implemented" : "absent"}`,
        );
      }
    }
    // The zero-iteration case certifies NOTHING: with no type-id censused, `mismatches` is empty
    // because nothing was compared. Refused by name before the comparison.
    if (implementers.length + abstainers.length === 0) {
      throw new Error("the edit pairing guard censused 0 type-ids, so it certifies nothing about the fleet");
    }
    expect(mismatches).toEqual([]);
    // Both populations, not just the mismatch list: a fleet where nothing implemented either
    // method would produce an empty `mismatches` and satisfy nothing.
    expect(implementers.sort()).toEqual([...new Set(EXPECTED_EDITABLE_KINDS.map(([type]) => String(type)))].sort());
    expect(abstainers.sort()).toEqual([...EXPECTED_EDIT_ABSTAINERS].map(String).sort());
    expect(implementers.length + abstainers.length).toBe(EDIT_CENSUS_TYPES.length);
  });

  test("no kind declares acceptsSourceEdits without hasSource, which every other gate is blind to", async () => {
    // A kind with an edit declaration and no source declaration would have no tab to edit in, and
    // nothing else in this repository can see it: the row menu never offers View Source, the route
    // refuses the kind, and no other gate goes red.
    const rows: { readonly type: DatabaseType; readonly kind: ObjectKindSpec }[] = [];
    for (const type of EDIT_CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      for (const kind of declaredKinds(provider.getCapabilities())) rows.push({ type, kind });
    }
    if (rows.length === 0) {
      throw new Error("the half-declaration guard inspected 0 kinds, so it certifies nothing about the fleet");
    }

    const halfDeclarations = rows
      .filter((row) => row.kind.acceptsSourceEdits === true && row.kind.hasSource !== true)
      .map((row) => pair(row.type, row.kind));
    expect(halfDeclarations).toEqual([]);
  });
});
