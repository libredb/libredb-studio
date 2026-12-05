/**
 * The fleet census of object source declarations (#789).
 *
 * WHY THIS FILE EXISTS, and it is a lesson rather than a convention. Phase 1 of the object
 * model wrote "all seventeen providers implement the method" into every task brief without
 * re-measuring it, and it was FALSE: two providers never got the method, and the conformance
 * guard's own early return hid the gap because a provider that answers `undefined` was simply
 * skipped. A number typed by a person is not a measurement. So the count of kinds across the
 * fleet that declare a readable definition is produced HERE, by building every provider through
 * `createDatabaseProvider` and reading what each one actually declares, and compared against
 * an expectation committed from the design's own table.
 *
 * The two halves must stay independent or the census certifies nothing. The expectation below
 * is transcribed from the Phase 2 design's kind-declaration table, one row per type-id; the
 * measurement comes from the build. A census that derived its expectation from the build would
 * agree with any declaration whatsoever. When the two disagree, exactly one of them is wrong,
 * and the repair is to the DECLARATION or to the design, never to this expectation.
 *
 * THREE PROPERTIES OF THE POPULATION, each of which has been got wrong at least once:
 *
 * 1. The type-id list is DRIVEN from `EXTERNAL_DATABASE_TYPES` plus the embedded store, never
 *    typed here, so a new engine is censused the day it lands rather than being silently
 *    omitted. Every legacy engine has exactly one census module stating every key
 *    (tests/unit/engine-census-modules.test.ts), so a new bundled engine without one fails by name
 *    rather than as a missing row.
 * 2. `createDatabaseProvider("mysql")` is UNCONNECTED, and mysql is the one provider whose
 *    `objectKinds` is not a constant: `objectKindsFor(undefined)` answers the MySQL six and
 *    structurally excludes MariaDB's `package` and `sequence`, which the design flags as the
 *    two riskiest declarations in the phase. A census that read only unconnected providers
 *    could not see them at all, so the MariaDB branch is driven separately below.
 * 3. `elasticsearch` and `opensearch` share ONE declaration constant (`SEARCH_OBJECT_KINDS` in
 *    `src/lib/db/providers/sql/search/index.ts`), so a mutation on one of their kinds fails two
 *    rows of the census at once. That is one kill, not two, and nobody should read it as two.
 *
 * AND ONE HOLE THIS FILE CLOSES, found while the last providers landed. `assertObjectSurface`
 * filters the fleet's source assertions on `hasSource === true`, so a kind carrying a
 * `sourceLanguage` with NO `hasSource` is invisible to every other gate in this repository:
 * the row menu never offers View Source, the route refuses the kind, and nothing goes red.
 *
 * MEASURED TWICE, and it is stronger than the first wording of this paragraph said. That wording
 * claimed a half declaration "fails only that provider's own local declaration assertion", which
 * is false: it fails NOTHING outside this file's guards. Two mutants, each run against the whole
 * of `tests/unit` and diffed against a baseline of the same run, when this file still lived there:
 *
 * - `sourceLanguage: "sql"` added to mssql's `table` with no `hasSource`: the failure set grew by
 *   exactly two lines, this file's `no kind declares a sourceLanguage without hasSource` and
 *   the membership guard in `monaco-language-ids.test.ts`, which moved beside this file. No
 *   mssql assertion fired.
 * - `sourceLanguage: "pgsql"` added to postgres's `table`: the same two lines and nothing else.
 *
 * The provider suites cannot see it by construction: each one's local pairing assertion maps
 * `hasSource === true` kinds to `[id, sourceLanguage]` and the OTHER direction to bare kind ids,
 * so a kind that gained only a language moves in neither list. This file is the only place that
 * sees every provider's declarations at once, so the half-declaration guard lives here, and it is
 * not a duplicate of anything: deleting it makes the class invisible again.
 *
 * WHAT THIS FILE CANNOT SHARE A PROCESS WITH (#789). It builds providers through the REAL
 * `createDatabaseProvider`, which is the whole point: a declaration census that read a double
 * would certify the double. Every file under `tests/api/` mocks `@/lib/db` with a
 * `createDatabaseProvider: mock()` answering undefined, and that mock reaches
 * `@/lib/db/factory` through the index re-export, so in a shared process this file reads
 * `provider.getCapabilities` off undefined. Measured 2026-09-13: alone it is green; beside
 * `tests/api/db-objects.test.ts` it is not. Nothing this file can do prevents it, because
 * mocking the factory is what the api layer is for. The runner gives every test file a bun
 * process of its own, so that isolation is already in force and this paragraph, rather than a
 * directory or an entry in a runner script, is where the requirement is written down.
 */
import { describe, expect, test } from "bun:test";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import type { TreeRowModel } from "@/components/object-tree/flatten";
import { rowActions, type TreeRowActionHandlers } from "@/components/object-tree/row-actions";
import { EXTERNAL_DATABASE_TYPES, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { declaredKinds, findKind, relationKindIds } from "@/lib/db/object-kinds";
import type { DatabaseObject, ObjectKindSpec, ProviderCapabilities } from "@/lib/db/types";
import { containerDepth } from "@/lib/db/object-kinds";
import { keyScanShape } from "@/lib/db/types";
import { mcpToolInputSchemas } from "@/lib/mcp/tools";
import { mcpStatementSurface } from "@/lib/mcp/tools/statement-arms";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION, censusConnection } from "../helpers/census-connection";
import { censusOf } from "../helpers/engine-census";
import { generatorEngine } from "../helpers/generator-engine";
import { legacyRegisterTable } from "../helpers/legacy-register";

const exposable = legacyRegisterTable("exposable");

/**
 * The committed expectation, transcribed from the design's kind-declaration table: each legacy engine's
 * `sourceDeclarations` in its census module (tests/helpers/engine-census/), each `<kind id>/<sourceLanguage>`.
 *
 * The empty arrays are DECLARATIONS and not omissions. Druid publishes no `CREATE` text for
 * a datasource or a system table at all, and its lookups live behind a Coordinator REST API this
 * provider's transport does not reach; the embedded store has no view, routine, trigger or index
 * anywhere in its export surface. Both were measured rather than assumed, and both provider docs
 * say so.
 *
 * `plsql`, `tsql` and `cql` are absent on purpose: they are not language ids the installed editor
 * registers, so Oracle, SQL Server and Cassandra render under `sql`. That fact is guarded, from
 * the installed bundle rather than from this comment, in `tests/isolated/monaco-language-ids.test.ts`.
 */
const sourceDeclarations = (type: BundledEngineId): readonly string[] => censusOf(type).sourceDeclarations;

/** The census population: every external engine plus the embedded store. */
const CENSUS_TYPES: readonly BundledEngineId[] = [...EXTERNAL_DATABASE_TYPES, "libredb"];

/** The committed expectation, flattened to the `<type-id>/<kind id>/<sourceLanguage>` triples. */
const UNCONNECTED_SOURCE_KINDS: readonly string[] = CENSUS_TYPES.flatMap((type) =>
  sourceDeclarations(type).map((entry) => `${type}/${entry}`),
).sort();

/**
 * The type-ids that implement no `readObjectSource` at all, committed rather than derived: each census module's
 * `implementsReadObjectSource`.
 *
 * Deriving it from the source declarations would make the population assertion below agree with any
 * declaration whatsoever, which is the same independence the census keeps between its two halves.
 */
const CENSUS_ABSTAINERS: readonly DatabaseType[] = CENSUS_TYPES.filter(
  (type) => !censusOf(type).implementsReadObjectSource,
);

/** How many kinds the unconnected fleet declares, source-bearing or not: the sum of the census modules' counts. */
const DECLARED_KIND_COUNT = CENSUS_TYPES.reduce((sum, type) => sum + censusOf(type).declaredKindCount, 0);

/** MariaDB's two extra kinds, which arrive only once the flavour has been measured. */
const MARIADB_EXTRA_SOURCE_KINDS: readonly string[] = ["mysql/package/mysql", "mysql/sequence/mysql"];

/**
 * The flavour a MariaDB server is measured as, which is the derived fact the provider stores
 * once it has read `SELECT VERSION()`.
 *
 * SECOND OWNER, DISCLOSED RATHER THAN HOISTED. `tests/isolated/monaco-language-ids.test.ts`
 * carries the same constant and the same private-field write, for the same structural reason: an
 * unconnected mysql provider answers the MySQL six and both files need the MariaDB two. Standing
 * ruling 5h says to report a helper about to be written again rather than hoist it while another
 * implementer holds the checkout, and a shared module would be a third file this task does not
 * own, so the two copies stay and this note is the pointer between them.
 *
 * Neither copy can drift in SILENCE, measured in fix round 1: a flavour the provider no longer
 * knows is a type error at the write, and a write that lands on nothing leaves the MySQL default
 * answering. Here that is the named throw in the half-declaration guard plus the MariaDB triple
 * set; there it is `toContain("mysql/package")`.
 */
const MARIADB_FLAVOUR = "mariadb";

/**
 * The whole fleet's declared kinds, in one pass, with the type-id each came from.
 *
 * Nothing is caught here. A provider whose constructor rejects this configuration fails the
 * census by name, which is the correct outcome: a type-id that cannot be built cannot be
 * censused, and pretending otherwise is how a provider goes missing from a count.
 */
type CensusRow = { readonly type: BundledEngineId; readonly kind: ObjectKindSpec };

async function censusKinds(): Promise<readonly CensusRow[]> {
  const rows: CensusRow[] = [];
  for (const type of CENSUS_TYPES) {
    const provider = await createDatabaseProvider(censusConnection(type));
    for (const kind of declaredKinds(provider.getCapabilities())) rows.push({ type, kind });
  }
  return rows;
}

/**
 * The mysql provider's kinds as a MariaDB server resolves them, which no unconnected read shows.
 *
 * `objectKindsFor` resolves the kind set from the flavour the server was measured as, and that
 * flavour is a PRIVATE field written by `connect()`. It is set here directly rather than through
 * a stub of `getCapabilities`, because a stub would return a kind list this test typed, and the
 * whole point of a census is that the code produces the list. Writing the field drives the real
 * `objectKindsFor` branch. If the field is ever renamed, this write lands on nothing, the MySQL
 * default answers, and every caller below fails by name rather than quietly censusing six kinds.
 */
async function mariadbKinds(): Promise<readonly CensusRow[]> {
  const provider = await createDatabaseProvider(censusConnection("mysql"));
  (provider as unknown as { measuredFlavour: "mysql" | "mariadb" }).measuredFlavour = MARIADB_FLAVOUR;
  return declaredKinds(provider.getCapabilities()).map((kind) => ({
    type: "mysql" as const,
    kind,
  }));
}

const triple = (type: DatabaseType, kind: ObjectKindSpec): string => `${type}/${kind.id}/${kind.sourceLanguage ?? "-"}`;

describe("the fleet census of object source declarations", () => {
  test("the census population is the whole shipped fleet, driven and not typed", () => {
    // The population every assertion below iterates. If this were empty or short, each of those
    // loops would certify only the engines it happened to reach, so it is asserted first.
    expect([...CENSUS_TYPES].sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
  });

  test("every declared source-bearing kind is exactly the committed set, both directions", async () => {
    const rows = await censusKinds();
    const visited = new Set(rows.map((row) => row.type));
    // A provider that declared no kind at all would contribute nothing and be invisible in the
    // triple list, so the visit is asserted separately from what was found.
    expect([...visited].sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());

    const seen = rows.filter((row) => row.kind.hasSource === true).map((row) => triple(row.type, row.kind));
    expect(seen.sort()).toEqual([...UNCONNECTED_SOURCE_KINDS].sort());

    // The design's own counting, committed as two halves and a total, each summed over the census modules. A kind that
    // loses `hasSource` moves between the two halves, so both halves must be pinned or the total alone would still be
    // satisfied. Neither half may be edited to match a build: if this fails, the DECLARATION is wrong or the census
    // module is, and the repair is one of those two.
    expect(rows.filter((row) => row.kind.hasSource === true)).toHaveLength(UNCONNECTED_SOURCE_KINDS.length);
    expect(rows.filter((row) => row.kind.hasSource !== true)).toHaveLength(
      DECLARED_KIND_COUNT - UNCONNECTED_SOURCE_KINDS.length,
    );
    expect(rows).toHaveLength(DECLARED_KIND_COUNT);
  });

  test("the MariaDB branch declares two more, which an unconnected provider cannot show", async () => {
    const provider = await createDatabaseProvider(censusConnection("mysql"));
    const unconnectedTriples = declaredKinds(provider.getCapabilities()).map((kind) => triple("mysql", kind));
    const mariadbRows = await mariadbKinds();
    const mariadbTriples = mariadbRows.map((row) => triple(row.type, row.kind));

    // The control: the two extra kinds are genuinely absent before the version is measured, so
    // the assertion below is a difference the branch made and not a value that was always there.
    for (const extra of MARIADB_EXTRA_SOURCE_KINDS) expect(unconnectedTriples).not.toContain(extra);
    expect(mariadbTriples.sort()).toEqual([...unconnectedTriples, ...MARIADB_EXTRA_SOURCE_KINDS].sort());

    // Both halves by NAME rather than by count. MEASURED: with only the count assertions below,
    // stripping `hasSource` from MariaDB's `sequence` while leaving its `sourceLanguage` in place
    // died as "Expected length: 8, Received length: 7", which names neither the kind nor the
    // defect. The two named sets kill the same mutant saying which kind moved and which way.
    expect(mariadbRows.filter((row) => row.kind.hasSource === true).map((row) => triple(row.type, row.kind))).toEqual([
      ...sourceDeclarations("mysql").map((entry) => `mysql/${entry}`),
      ...MARIADB_EXTRA_SOURCE_KINDS,
    ]);
    expect(mariadbRows.filter((row) => row.kind.hasSource !== true).map((row) => triple(row.type, row.kind))).toEqual(
      [],
    );
    expect(mariadbRows.filter((row) => row.kind.hasSource === true)).toHaveLength(8);
  });

  /*
    THE PAIRING, WHICH THE CENSUS PINNED NOWHERE UNTIL THE EXTERNAL REVIEW OF PR #820 (#789).

    Everything above this test reads DECLARATIONS. A kind can declare `hasSource` with no
    `readObjectSource` behind it, which is Phase 1's exact hole in its Phase 2 spelling: the row
    menu offers View Source, the route resolves the kind, and the read then lands on a method the
    provider never implemented. The only guard that saw it was `assertObjectSurface`, which needs
    a LIVE ENGINE, so on a machine with no containers the guard did not exist at all, and a CI
    job that skips the integration engines is that machine.

    The relation is a BICONDITIONAL, and both directions are real defects rather than one defect
    and one tidiness rule:

    - a method with no source-bearing kind is a reader nothing can reach, so the method is either
      dead or the declaration that fed it was deleted;
    - a source-bearing kind with no method is a Source tab that fails at the read.

    Both were mutated. With `hasSource` stripped from redis's `function`, the first arm fails by
    name; with `hasSource: true` added to a druid kind, the second does. The numbers are in the
    task report.
  */
  test("a type-id declares source-bearing kinds if and only if it implements readObjectSource", async () => {
    const implementers: string[] = [];
    const abstainers: string[] = [];
    const mismatches: string[] = [];
    for (const type of CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      const sourceKinds = declaredKinds(provider.getCapabilities()).filter((kind) => kind.hasSource === true);
      // `typeof` on the built provider and not `"readObjectSource" in provider`: the property is
      // optional on the interface, so an `in` test walks the prototype chain and would answer
      // true for anything the base class ever grows under that name.
      const implemented = typeof provider.readObjectSource === "function";
      (implemented ? implementers : abstainers).push(type);
      if (implemented !== sourceKinds.length > 0) {
        mismatches.push(
          `${type}: ${sourceKinds.length} source-bearing kind(s) and readObjectSource is ` +
            `${implemented ? "implemented" : "absent"}`,
        );
      }
    }
    // The zero-iteration case of the loop above certifies NOTHING: with no type-id censused,
    // `mismatches` is empty because nothing was compared rather than because the fleet agrees. The
    // population assertions below do fail on it, but they fail on an expect diff that names
    // neither the loop nor the fact that nothing was read, so the loop refuses it by name first.
    if (implementers.length + abstainers.length === 0) {
      throw new Error("the pairing guard censused 0 type-ids, so it certifies nothing about the fleet");
    }
    expect(mismatches).toEqual([]);

    // THE POPULATION, asserted rather than assumed, because a biconditional is satisfied by a
    // population that holds only one side of it. A run that reached no abstainer certifies
    // nothing about the "declares source with no method" direction, and a run that reached no
    // implementer certifies nothing about the other.
    expect([...implementers].sort()).toEqual(
      CENSUS_TYPES.filter((type) => sourceDeclarations(type).length > 0)
        .map((type) => String(type))
        .sort(),
    );
    // Each abstainer is deliberate: each provider doc records what its engine publishes instead of a definition text.
    // Both sides of the biconditional are populated.
    expect(CENSUS_ABSTAINERS.length).toBeGreaterThan(0);
    expect(CENSUS_ABSTAINERS.length).toBeLessThan(CENSUS_TYPES.length);
    expect([...abstainers].sort()).toEqual([...CENSUS_ABSTAINERS].map(String).sort());
    expect(implementers.length + abstainers.length).toBe(CENSUS_TYPES.length);
  });

  test("no kind declares a sourceLanguage without hasSource, which every other gate is blind to", async () => {
    // The population is the unconnected fleet PLUS the MariaDB branch, and the second half is
    // here because of a mutation this task ran rather than because of a worry. MEASURED: with the
    // guard reading `censusKinds()` alone, stripping `hasSource` from MariaDB's `sequence` while
    // leaving its `sourceLanguage` produced exactly the half declaration this guard exists to
    // catch, and the guard did not see it, because an unconnected mysql provider answers the
    // MySQL six. A guard that cannot reach a branch does not cover it.
    const rows = [...(await censusKinds()), ...(await mariadbKinds())];
    // The zero-iteration case of this loop certifies NOTHING, and the failure it would hide is
    // silent by construction, so it is refused by name rather than passing quietly. The same
    // applies to a population that lost the MariaDB half: it would still be non-empty.
    if (rows.length === 0) {
      throw new Error("the half-declaration guard inspected 0 kinds, so it certifies nothing about the fleet");
    }
    for (const extra of MARIADB_EXTRA_SOURCE_KINDS) {
      if (!rows.map((row) => triple(row.type, row.kind)).includes(extra)) {
        throw new Error(`the half-declaration guard never reached ${extra}, so it does not cover the MariaDB branch`);
      }
    }
    // The unconnected fleet's kinds plus every kind of the MariaDB branch: the MySQL kinds and MariaDB's two extra.
    expect(rows).toHaveLength(
      DECLARED_KIND_COUNT + censusOf("mysql").declaredKindCount + MARIADB_EXTRA_SOURCE_KINDS.length,
    );

    const halfDeclared = rows
      .filter((row) => row.kind.sourceLanguage !== undefined && row.kind.hasSource !== true)
      .map((row) => triple(row.type, row.kind));
    expect(halfDeclared).toEqual([]);

    // The other half of the pairing, which the triple list already fails on but which is worth
    // naming: a kind claiming a definition without saying what language to render it in would
    // reach the viewer with no language at all.
    const languageless = rows
      .filter((row) => row.kind.hasSource === true && row.kind.sourceLanguage === undefined)
      .map((row) => triple(row.type, row.kind));
    expect(languageless).toEqual([]);
  });
});

/**
 * THE KEY-BROWSER DECLARATION, held to its three conditions (#1089 3.4).
 *
 * `enumeratedBy: "key-browser"` takes a declared kind out of every walk over all kinds: the tree
 * draws no folder for it, the `inventory` and `search` routes and the agent's grounding walk never
 * list it, and only the Keys panel's activation reaches it, through `keyBrowserKind`. Three
 * declarations would leave that kind reachable from nowhere, and each is refused by name here, where
 * every provider's declaration is visible at once:
 *
 * - a second such kind, because a key opens ONE kind's Source tab, and `keyBrowserKind` would answer
 *   the first and hide the other;
 * - such a kind with no `hasSource`, because activating a key opens that kind's Source tab and there
 *   would be nothing to read;
 * - such a kind on capabilities with no `keyScan`, because then no Keys panel exists to enumerate it.
 *
 * `KEY_BROWSER_KINDS` is the committed expectation, one `<type-id>/<kind id>` per such kind, each census module's
 * `keyBrowserKind`, and the planted declarations are what show each rule refuses what it names.
 */
const KEY_BROWSER_KINDS: readonly string[] = CENSUS_TYPES.flatMap((type) => {
  const kind = censusOf(type).keyBrowserKind;
  return kind === null ? [] : [`${type}/${kind}`];
});

/**
 * A KIND THE KEYS PANEL ENUMERATES IS NOT A RELATION KIND EITHER, which is the other half of
 * `enumeratedBy` and the half that was missing. `relationKindIds` names the kinds every schema
 * surface LISTS - the inventory read on connect, the schema diff, MCP's `inspect_schema` - and a
 * key-browser kind is listed by the Keys panel alone. Measured in a browser on OPC UA before this
 * held: connecting asked the inventory for the `node` kind, the provider refused it by design, and
 * the reader's first screen carried a red "Schema Error" toast quoting that refusal.
 */
test("no key-browser kind is named as a relation kind", async () => {
  const named: string[] = [];
  for (const type of CENSUS_TYPES) {
    const capabilities = (await createDatabaseProvider(censusConnection(type))).getCapabilities();
    const browsed = declaredKinds(capabilities)
      .filter((kind) => kind.enumeratedBy !== undefined)
      .map((kind) => kind.id);
    if (browsed.length === 0) continue;
    named.push(
      ...relationKindIds(capabilities)
        .filter((id) => browsed.includes(id))
        .map((id) => `${type}/${id}`),
    );
  }
  expect(named).toEqual([]);
});

/** The breaches of the three conditions above in one declaration, one sentence each. */
function keyBrowserBreaches(type: string, capabilities: ProviderCapabilities): readonly string[] {
  const browsed = declaredKinds(capabilities).filter((kind) => kind.enumeratedBy !== undefined);
  const ids = browsed.map((kind) => kind.id).join(", ");
  const breaches: string[] = [];
  if (browsed.length > 1) {
    breaches.push(
      `${type} declares ${browsed.length} kinds enumeratedBy "key-browser" (${ids}), and the Keys panel opens one`,
    );
  }
  for (const kind of browsed) {
    if (kind.hasSource !== true) {
      breaches.push(
        `${type}/${kind.id} is enumeratedBy "key-browser" and declares no hasSource, so activating a key opens nothing`,
      );
    }
  }
  if (browsed.length > 0 && capabilities.keyScan === undefined) {
    breaches.push(`${type} declares ${ids} enumeratedBy "key-browser" and no keyScan, so no Keys panel enumerates it`);
  }
  return breaches;
}

/**
 * THE LEVEL DECLARATION, held to its rules (Keys panel levels, spec 3.8).
 *
 * `keyScan.levels` says an engine lists its key space one level at a time. A level is a prefix and a
 * separator, and a level page has no total, so `levels` needs `pattern: "prefix"`, a separator one
 * UTF-16 code unit long and `totalScope: "none"`. `levels.rootKind` names the kind whose rows are the key space's first segment,
 * so it must be a declared kind, a kind that draws rows (not one only the Keys panel enumerates), on an
 * engine with no container level, where the Sidebar sends no `database` beside the pattern.
 *
 * `LEVEL_SCAN_TYPES` is each census module's `keyScanLevels` (tests/helpers/engine-census/); an engine
 * that declares `levels` states it in its own module. The planted declarations, in the key-browser block
 * below so they share its key-browser kind, show each rule refuses what it names.
 */
const LEVEL_SCAN_TYPES: readonly string[] = CENSUS_TYPES.filter((type) => censusOf(type).keyScanLevels);

/** The breaches of the level rules in one declaration, one sentence each. */
function levelBreaches(type: string, capabilities: ProviderCapabilities): readonly string[] {
  const keyScan = capabilities.keyScan;
  const levels = keyScan?.levels;
  if (keyScan === undefined || levels === undefined) return [];
  const shape = keyScanShape(keyScan);
  const breaches: string[] = [];
  if (shape.pattern !== "prefix") {
    breaches.push(
      `${type} declares keyScan.levels on a walk whose pattern is not "prefix", and a level is a prefix and a separator`,
    );
  }
  if (shape.totalScope !== "none") {
    breaches.push(`${type} declares keyScan.levels with a total, and a level page has no total to count`);
  }
  // An empty separator is found in every key, so no level could ever end at one; a longer one can overlap
  // itself or be cut by a prefix that ends inside it, and the panel would then draw an entry below the
  // level the route judged it in.
  if (shape.separator.length !== 1) {
    breaches.push(
      `${type} declares keyScan.levels with the separator ${JSON.stringify(shape.separator)}, and a level ends at a separator one UTF-16 code unit long`,
    );
  }
  const id = levels.rootKind;
  if (id !== undefined) {
    const kind = findKind(capabilities, id);
    if (kind === undefined) {
      breaches.push(`${type} names keyScan.levels.rootKind "${id}", which it does not declare`);
    } else if (kind.enumeratedBy !== undefined) {
      breaches.push(
        `${type} names the key-browser kind "${id}" as keyScan.levels.rootKind, and that kind draws no row to offer it on`,
      );
    }
    if (containerDepth(capabilities) > 0) {
      breaches.push(
        `${type} names keyScan.levels.rootKind on an engine with a container level, and a root kind names the first segment of one key space`,
      );
    }
  }
  return breaches;
}

describe("the key-browser declaration", () => {
  test("the fleet declares exactly the committed key-browser kinds, and no declaration breaches the rules", async () => {
    const rows = await censusKinds();
    // The zero-iteration case certifies nothing, so it is refused by name, as the census above does.
    if (rows.length === 0) {
      throw new Error("the key-browser census inspected 0 kinds, so it certifies nothing about the fleet");
    }
    // No legacy engine declares a key-browser kind since Firestore moved into its provider package: the equality below
    // still refuses one that appears without its committed row, and the planted declarations certify the rules.
    expect(
      rows.filter((row) => row.kind.enumeratedBy !== undefined).map((row) => `${row.type}/${row.kind.id}`),
    ).toEqual([...KEY_BROWSER_KINDS]);
    const breaches: string[] = [];
    for (const type of CENSUS_TYPES) {
      const capabilities = (await createDatabaseProvider(censusConnection(type))).getCapabilities();
      breaches.push(...keyBrowserBreaches(type, capabilities));
    }
    expect(breaches).toEqual([]);
  });

  // PLANTED declarations, because the fleet's one declaration of this shape keeps all three rules, so without
  // them each rule would be certified by nothing but a declaration that keeps it.
  const PREFIX: ObjectKindSpec = {
    id: "prefix",
    role: "relation",
    label: "Key Prefix",
    labelPlural: "Key Prefixes",
  };
  const KEY: ObjectKindSpec = {
    id: "key",
    role: "config",
    label: "Key",
    labelPlural: "Keys",
    enumeratedBy: "key-browser",
    hasSource: true,
    sourceLanguage: "json",
  };
  const keyValue = (kinds: readonly ObjectKindSpec[], withKeyScan = true): ProviderCapabilities =>
    ({
      queryLanguage: "json",
      containerLevels: [],
      ...(withKeyScan ? { keyScan: { defaultCount: 500, maxCount: 1000 } } : {}),
      objectKinds: kinds,
    }) as unknown as ProviderCapabilities;

  test("a declaration that meets all three rules has no breach, the control for the three below", () => {
    expect(keyBrowserBreaches("kv", keyValue([PREFIX, KEY]))).toEqual([]);
  });

  test("a second key-browser kind is refused by name", () => {
    expect(keyBrowserBreaches("kv", keyValue([PREFIX, KEY, { ...KEY, id: "value" }]))).toEqual([
      'kv declares 2 kinds enumeratedBy "key-browser" (key, value), and the Keys panel opens one',
    ]);
  });

  test("a key-browser kind with no hasSource is refused by name", () => {
    expect(
      keyBrowserBreaches("kv", keyValue([PREFIX, { ...KEY, hasSource: undefined, sourceLanguage: undefined }])),
    ).toEqual(['kv/key is enumeratedBy "key-browser" and declares no hasSource, so activating a key opens nothing']);
  });

  test("a key-browser kind on capabilities with no keyScan is refused by name", () => {
    expect(keyBrowserBreaches("kv", keyValue([PREFIX, KEY], false))).toEqual([
      'kv declares key enumeratedBy "key-browser" and no keyScan, so no Keys panel enumerates it',
    ]);
  });

  describe("the level declaration", () => {
    test("the fleet declares exactly the committed level types, and no declaration breaches the rules", async () => {
      const fleet = await Promise.all(
        CENSUS_TYPES.map(async (type) => ({
          type,
          capabilities: (await createDatabaseProvider(censusConnection(type))).getCapabilities(),
        })),
      );
      const declaring: readonly string[] = fleet
        .filter(({ capabilities }) => capabilities.keyScan?.levels !== undefined)
        .map(({ type }) => type);
      const breaches = fleet.flatMap(({ type, capabilities }) => levelBreaches(type, capabilities));
      // None since Firestore moved into its provider package; the equality refuses a legacy declaration without its row.
      expect(declaring).toEqual([...LEVEL_SCAN_TYPES]);
      expect(breaches).toEqual([]);
    });

    // PLANTED declarations, because each rule's refusal is certified only by a declaration that breaks it, which
    // S3's real declaration, keeping every rule, cannot be. `KEY` is the key-browser kind the block above plants.
    const BUCKET: ObjectKindSpec = {
      id: "bucket",
      role: "config",
      label: "Bucket",
      labelPlural: "Buckets",
    };
    const LEVELS = {
      defaultCount: 500,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
      levels: { rootKind: "bucket" },
    } as const;
    const store = (
      keyScan: Record<string, unknown> = LEVELS,
      extra: Record<string, unknown> = {},
    ): ProviderCapabilities =>
      ({
        queryLanguage: "json",
        containerLevels: [],
        objectKinds: [BUCKET, KEY],
        keyScan,
        ...extra,
      }) as unknown as ProviderCapabilities;

    test("a declaration that keeps every rule has no breach, the control for the six below", () => {
      expect(levelBreaches("store", store())).toEqual([]);
    });

    test("levels on a walk whose pattern is not prefix is refused by name", () => {
      expect(levelBreaches("store", store({ ...LEVELS, pattern: "glob" }))).toEqual([
        'store declares keyScan.levels on a walk whose pattern is not "prefix", and a level is a prefix and a separator',
      ]);
    });

    test("levels with a separator that is not one UTF-16 code unit long is refused by name", () => {
      for (const separator of ["", "::"]) {
        expect(levelBreaches("store", store({ ...LEVELS, separator }))).toEqual([
          `store declares keyScan.levels with the separator ${JSON.stringify(separator)}, and a level ends at a separator one UTF-16 code unit long`,
        ]);
      }
    });

    test("levels on a counted walk is refused by name", () => {
      expect(levelBreaches("store", store({ ...LEVELS, totalScope: "walk" }))).toEqual([
        "store declares keyScan.levels with a total, and a level page has no total to count",
      ]);
    });

    test("a root kind the engine does not declare is refused by name", () => {
      expect(levelBreaches("store", store({ ...LEVELS, levels: { rootKind: "vault" } }))).toEqual([
        'store names keyScan.levels.rootKind "vault", which it does not declare',
      ]);
    });

    test("a key-browser kind named as the root kind is refused by name", () => {
      expect(levelBreaches("store", store({ ...LEVELS, levels: { rootKind: "key" } }))).toEqual([
        'store names the key-browser kind "key" as keyScan.levels.rootKind, and that kind draws no row to offer it on',
      ]);
    });

    test("a root kind on an engine with a container level is refused by name", () => {
      const withLevel = store(LEVELS, {
        containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
      });
      expect(levelBreaches("store", withLevel)).toEqual([
        "store names keyScan.levels.rootKind on an engine with a container level, and a root kind names the first segment of one key space",
      ]);
    });
  });
});

/**
 * THE WITHHELD-NAMES DECLARATION, held to the preconditions its promise rests on.
 *
 * `machineNames: "withheld"` keeps a kind's names out of the agent's grounding walk. So it keeps its promise only
 * where no other machine surface lists the kind: the kind is not a relation, which MCP's `inspect_schema` and the
 * app's schema read list whatever the declaration says; and where the provider has `queryReadOnly`, the path the
 * agent's read tool and every MCP statement tool run a statement through, its `machineRedaction.maskedNameKinds` names
 * the kind, so the output masks those names. Being offered to MCP is no breach while every MCP tool is one this rule
 * already covers: `list_connections` names connections, `inspect_schema` lists relations alone, and each statement
 * tool reads only through `queryReadOnly`. A tool outside that set is a breach on an engine
 * that withholds names and is offered to MCP, so a new MCP surface brings this census back up for review. This census
 * holds that declaration static; the masking itself is the provider's own redaction test.
 *
 * `WITHHELD_KINDS` is the committed expectation, one `<type-id>/<kind id>` per such kind: each engine's list is
 * `withheldNameKinds` in its census module (tests/helpers/engine-census/), so an engine that declares a withheld kind
 * moves its own census module, which brings this census up for review.
 */
const WITHHELD_KINDS: readonly string[] = Object.freeze(
  CENSUS_TYPES.flatMap((type) => censusOf(type).withheldNameKinds.map((kind) => `${type}/${kind}`)),
);

/** The MCP tools the preconditions above already cover: the two schema tools and every statement arm's tool. */
const MCP_NAMES_COVERED_TOOLS: ReadonlySet<string> = new Set([
  "list_connections",
  "inspect_schema",
  ...mcpStatementSurface().tools,
]);

/** What MCP offers an engine: whether it is exposable, and every tool the MCP server registers. */
interface McpOffer {
  readonly exposable: boolean;
  readonly tools: readonly string[];
}

const mcpOffer = (type: DatabaseType): McpOffer => ({
  exposable: exposable[type],
  tools: Object.keys(mcpToolInputSchemas()),
});

/** The breaches of the preconditions above in one declaration, one sentence each. */
function withheldNamesBreaches(
  type: string,
  capabilities: ProviderCapabilities,
  provider: { readonly queryReadOnly?: unknown },
  mcp: McpOffer,
): readonly string[] {
  const withheld = declaredKinds(capabilities).filter((kind) => kind.machineNames === "withheld");
  if (withheld.length === 0) return [];
  const ids = withheld.map((kind) => kind.id).join(", ");
  const breaches: string[] = [];
  if (mcp.exposable) {
    for (const tool of mcp.tools) {
      if (!MCP_NAMES_COVERED_TOOLS.has(tool))
        breaches.push(
          `${type} withholds the names of ${ids} and is offered to MCP, whose ${tool} this rule does not cover`,
        );
    }
  }
  for (const kind of withheld) {
    if (kind.role === "relation") {
      breaches.push(`${type}/${kind.id} withholds its names and is a relation, which the schema surfaces list`);
    }
  }
  if (provider.queryReadOnly !== undefined) {
    const masked = new Set(capabilities.machineRedaction?.maskedNameKinds ?? []);
    for (const kind of withheld) {
      if (!masked.has(kind.id))
        breaches.push(
          `${type}/${kind.id} withholds its names and has queryReadOnly, and its machine redaction does not mask them`,
        );
    }
  }
  return breaches;
}

describe("the withheld-names declaration", () => {
  test("the fleet declares exactly the committed withheld kinds, and no declaration breaches the rules", async () => {
    const declaring: string[] = [];
    const breaches: string[] = [];
    for (const type of CENSUS_TYPES) {
      const provider = await createDatabaseProvider(censusConnection(type));
      const capabilities = provider.getCapabilities();
      for (const kind of declaredKinds(capabilities)) {
        if (kind.machineNames === "withheld") declaring.push(`${type}/${kind.id}`);
      }
      breaches.push(...withheldNamesBreaches(type, capabilities, provider, mcpOffer(type)));
    }
    expect(declaring).toEqual([...WITHHELD_KINDS]);
    expect(breaches).toEqual([]);
  });

  // PLANTED declarations, since no shipped declaration breaks a rule, so each refusal is certified only here.
  const SECRET: ObjectKindSpec = {
    id: "secret",
    role: "config",
    label: "Secret",
    labelPlural: "Secrets",
    machineNames: "withheld",
  };
  const declaring = (kinds: readonly ObjectKindSpec[]): ProviderCapabilities =>
    ({
      queryLanguage: "json",
      containerLevels: [],
      objectKinds: kinds,
    }) as unknown as ProviderCapabilities;
  const NO_MCP: McpOffer = { exposable: false, tools: [] };
  const COVERED: readonly string[] = [...MCP_NAMES_COVERED_TOOLS];

  test("a withheld config kind on an engine with no other machine path has no breach, the control", () => {
    expect(withheldNamesBreaches("kv", declaring([SECRET]), {}, NO_MCP)).toEqual([]);
  });

  test("an engine offered to MCP whose every tool the rule covers has no breach", () => {
    expect(withheldNamesBreaches("kv", declaring([SECRET]), {}, { exposable: true, tools: COVERED })).toEqual([]);
  });

  test("an engine offered to MCP with a tool the rule does not cover is refused by name", () => {
    expect(
      withheldNamesBreaches("kv", declaring([SECRET]), {}, { exposable: true, tools: [...COVERED, "list_objects"] }),
    ).toEqual(["kv withholds the names of secret and is offered to MCP, whose list_objects this rule does not cover"]);
  });

  test("a tool the rule does not cover is no breach on an engine not offered to MCP", () => {
    expect(
      withheldNamesBreaches("kv", declaring([SECRET]), {}, { exposable: false, tools: [...COVERED, "list_objects"] }),
    ).toEqual([]);
  });

  test("the tools the MCP server registers are the ones the rule covers", () => {
    expect(Object.keys(mcpToolInputSchemas()).filter((tool) => !MCP_NAMES_COVERED_TOOLS.has(tool))).toEqual([]);
  });

  test("a withheld relation is refused by name", () => {
    expect(withheldNamesBreaches("kv", declaring([{ ...SECRET, role: "relation" }]), {}, NO_MCP)).toEqual([
      "kv/secret withholds its names and is a relation, which the schema surfaces list",
    ]);
  });

  test("a provider with queryReadOnly whose machine redaction masks the kind has no breach", () => {
    const capabilities = {
      ...declaring([SECRET]),
      machineRedaction: { maskedNameKinds: ["secret"] },
    } as ProviderCapabilities;
    expect(withheldNamesBreaches("kv", capabilities, { queryReadOnly: () => undefined }, NO_MCP)).toEqual([]);
  });

  test("a provider with queryReadOnly whose machine redaction does not mask the kind is refused by name", () => {
    expect(withheldNamesBreaches("kv", declaring([SECRET]), { queryReadOnly: () => undefined }, NO_MCP)).toEqual([
      "kv/secret withholds its names and has queryReadOnly, and its machine redaction does not mask them",
    ]);
  });
});

/**
 * THE OTHER HALF OF THE QA NEGATIVE, AND WHY IT LIVES BESIDE THE CENSUS (#789).
 *
 * The browser round for Phase 2 was asked to show that a row whose kind declares no definition
 * offers no "View Source". On most engines that is read off an OPEN menu, and a screenshot of the
 * open menu is evidence anybody can look at. On four rows in the fleet the negative is one step
 * stronger and one step harder to photograph: the row has NO actions at all, so the tree draws no
 * ellipsis trigger and announces no `aria-haspopup`, and the trigger it does not draw is one that
 * only paints on the hovered or selected row anyway. A screenshot of a row with nothing on it and
 * a screenshot of a row whose trigger is merely unhovered are the same picture.
 *
 * So that claim was carried by prose about a DOM query run against a container that has since been
 * removed, which standing ruling 5i says is not evidence. This is the same claim as a derivation
 * from the shipped declarations, which anybody can re-run: `ObjectTree`'s `hasRowMenu` is
 * `actionsFor(row).length > 0` and nothing else, so a kind whose row yields an empty action list
 * is exactly a row with no trigger.
 *
 * TWO WAYS THIS COULD CERTIFY NOTHING, and the control below kills both. `rowActions` answers `[]`
 * for a kind the provider does not declare, and it answers `[]` for an object row whose object is
 * absent, so an empty list is the value this assertion would get from a typo in a kind id or from
 * a fixture that forgot the object. Every entry therefore names a SIBLING kind on the same
 * provider whose row must yield a NON-EMPTY list, built by the same helper from the same handlers
 * and the same object shape. A run where the handlers went missing, the object went missing or the
 * capabilities came back empty fails on the control rather than passing on the negative.
 */
interface ZeroActionRow {
  readonly type: DatabaseType;
  /** The kind the QA round recorded as carrying no menu trigger at all. */
  readonly kind: string;
  /** A kind on the SAME provider that must carry one, so an empty list cannot be an accident. */
  readonly control: string;
}

/**
 * The rows the standalone browser round recorded as carrying no trigger on an engine core still serves, with the
 * engine and the screenshot each was recorded on: postgres `sequence` (round 1), cassandra `trigger` (18) and druid
 * `lookup` (19). Not a derived list: it is transcribed from what a person saw, and the point of the test is that the
 * build agrees with it.
 */
const ZERO_ACTION_ROWS: readonly ZeroActionRow[] = Object.freeze([
  { type: "postgres", kind: "sequence", control: "function" },
  { type: "cassandra", kind: "trigger", control: "function" },
  { type: "druid", kind: "lookup", control: "datasource" },
]);

/** Everything the standalone shell passes, so a missing action is the DECLARATION, not the shell. */
function everyHandler(): TreeRowActionHandlers {
  return {
    onGenerateSelect: () => {},
    onProfileObject: () => {},
    onGenerateCode: () => {},
    onGenerateTestData: () => {},
    onOpenMaintenance: () => {},
    onCreateObject: () => {},
    onViewSource: () => {},
  };
}

/**
 * One object row of the named kind, built the way `flatten.ts` builds one, and its action ids, beside engine `type`'s
 * dialect row as its catalog entry states it.
 */
function rowMenuIds(type: DatabaseType, capabilities: ProviderCapabilities, kindId: string): readonly string[] {
  const path = ["census_container", "census_object"];
  const object: DatabaseObject = { path, name: "census_object", kind: kindId };
  const row: TreeRowModel = {
    id: `census_container/census_object/${kindId}`,
    kind: "object",
    label: "census_object",
    depth: 2,
    setSize: 1,
    posInSet: 1,
    path,
    kindId,
  };
  return rowActions({
    row,
    object,
    capabilities,
    dialect: generatorEngine(type).client.editor.dialect,
    handlers: everyHandler(),
  }).map((action) => action.id);
}

describe("the rows a person saw carrying no menu trigger", () => {
  test("carry none from the shipped declarations, each beside a sibling that carries one", async () => {
    // The zero-iteration case of the loop below certifies nothing about any engine, so it is
    // refused by name rather than passing quietly.
    if (ZERO_ACTION_ROWS.length === 0) {
      throw new Error("the row-menu negative inspected 0 rows, so it certifies nothing about the fleet");
    }

    const drivenNegatives: string[] = [];
    for (const entry of ZERO_ACTION_ROWS) {
      const capabilities = (await createDatabaseProvider(censusConnection(entry.type))).getCapabilities();
      // An undeclared kind draws no folder and no row, so an empty menu for one is not the
      // negative the brief asks for. Both names are resolved against the declaration first.
      if (findKind(capabilities, entry.kind) === undefined) {
        throw new Error(`${entry.type} declares no ${entry.kind} kind, so an empty row menu says nothing about it`);
      }
      if (findKind(capabilities, entry.control) === undefined) {
        throw new Error(`${entry.type} declares no ${entry.control} kind, so the control cannot run`);
      }
      expect(rowMenuIds(entry.type, capabilities, entry.kind)).toEqual([]);
      expect(rowMenuIds(entry.type, capabilities, entry.control).length).toBeGreaterThan(0);
      drivenNegatives.push(`${entry.type}/${entry.kind}`);
    }
    expect(drivenNegatives).toEqual(ZERO_ACTION_ROWS.map((entry) => `${entry.type}/${entry.kind}`));
  });

  test("the two engines that declare no source anywhere offer View Source on no kind at all", async () => {
    // Druid and libredb are the fleet's whole-engine negative: with every folder expanded the
    // browser found the string "View Source" nowhere in the document. Here that is every declared
    // kind's menu, so a future kind gaining `hasSource` on either engine fails by name.
    for (const type of ["druid", "libredb"] as const) {
      const capabilities = (await createDatabaseProvider(CENSUS_CONNECTION[type])).getCapabilities();
      const kinds = declaredKinds(capabilities);
      if (kinds.length === 0) {
        throw new Error(`${type} declared no kinds, so "no kind offers View Source" is vacuously true`);
      }
      const offering = kinds.filter((kind) => rowMenuIds(type, capabilities, kind.id).includes("view-source"));
      expect(offering.map((kind) => `${type}/${kind.id}`)).toEqual([]);
      // The control: these rows are not actionless, they simply have no source. An engine whose
      // menus all came back empty would satisfy the assertion above for the wrong reason.
      expect(kinds.filter((kind) => rowMenuIds(type, capabilities, kind.id).length > 0).length).toBeGreaterThan(0);
    }
  });
});
