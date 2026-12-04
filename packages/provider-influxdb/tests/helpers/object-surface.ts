/**
 * The object surface invariants Studio's tests/helpers/object-surface-conformance.ts holds every legacy provider to,
 * as they apply to an engine of this package read through the served record: a package imports nothing of Studio's
 * tests. The kinds come from the manifest's object model of the engine, which is what Studio's host reads.
 *
 * 1. The containers listed are the ones expected.
 * 2. The container's counts name exactly the expected kinds, each declared by the engine, with the expected counts.
 * 3. Every kind counted non-empty lists something, and as many objects as it counted.
 * 4. Every listed object's path starts with its container's path, and no two objects of one kind share a path.
 * 5. `describeObject` accepts the sample's path as the listing produced it, not as the test typed it.
 * 6. `describeObjects` describes at least one object of a kind the listing named some of, and only objects it named.
 * 7. What `describeObject` answers agrees with the kind's declared `hasColumns`, both ways.
 *
 * A vacuous pass is refused: the engine must declare a kind, the expectation must name one, and the sample must be in
 * the listing.
 */
import { expect } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { InfluxType } from "../../src/connection-options";
import type { ServedProvider } from "./served";

export interface ObjectSurfaceExpectation {
  readonly engine: InfluxType;
  /** The containers listed at the top, each a path. */
  readonly containers: readonly (readonly string[])[];
  /** The container the kinds are counted in; `[]` for an engine with no container level. */
  readonly container: readonly string[];
  /** Each kind counted in the container, with its count. */
  readonly kinds: Readonly<Record<string, number>>;
  /** An object the listing must hold, described by the path the listing gives it. */
  readonly sampleObject: { readonly path: readonly string[]; readonly kind: string };
}

/** Holds `provider`'s object surface to the invariants above, reading only through the served record. */
export async function assertObjectSurface(provider: ServedProvider, expected: ObjectSurfaceExpectation): Promise<void> {
  const engine = manifest.engines.find((candidate) => candidate.id === expected.engine);
  if (engine === undefined) throw new Error(`the manifest declares no engine ${expected.engine}`);
  const declared = new Map(engine.objects.objectKinds.map((kind) => [kind.id, kind]));
  expect(declared.size).toBeGreaterThan(0);
  expect(Object.keys(expected.kinds).length).toBeGreaterThan(0);

  const containers = await provider.listContainers();
  expect(containers.map((container) => [container.name])).toEqual(expected.containers.map((path) => [...path]));

  const counts = await provider.countObjects(expected.container);
  expect(Object.keys(counts).sort()).toEqual(Object.keys(expected.kinds).sort());
  for (const [kind, count] of Object.entries(expected.kinds)) {
    expect(declared.has(kind)).toBe(true);
    // A count the engine could not read is `{ unavailable }`, which the expectation never accepts.
    expect(counts[kind]).toEqual({ count });
  }

  for (const kind of Object.keys(expected.kinds)) {
    // oxlint-disable-next-line no-await-in-loop -- each kind is listed in turn.
    const objects = await provider.listObjects(expected.container, kind);
    expect(objects.length).toBe(expected.kinds[kind]);
    const paths = objects.map((object) => JSON.stringify(object.path));
    expect(new Set(paths).size).toBe(paths.length);
    for (const object of objects)
      expect(object.path.slice(0, expected.container.length)).toEqual([...expected.container]);

    if (kind !== expected.sampleObject.kind) continue;
    const sample = objects.find((object) => JSON.stringify(object.path) === JSON.stringify(expected.sampleObject.path));
    if (sample === undefined) {
      throw new Error(`the listing of ${kind} does not hold ${JSON.stringify(expected.sampleObject.path)}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- the sample is described once its listing is read.
    const detail = await provider.describeObject(sample.path, kind);
    expect(detail.path).toEqual(sample.path);
    const hasColumns = declared.get(kind)?.hasColumns === true;
    expect((detail.columns?.length ?? 0) > 0).toBe(hasColumns);

    // oxlint-disable-next-line no-await-in-loop -- as above.
    const batch = await provider.describeObjects(expected.container, kind);
    // A kind that listed objects describes some of them: an empty batch would pass the check below vacuously.
    expect(batch.details.length).toBeGreaterThan(0);
    for (const described of batch.details) expect(paths).toContain(JSON.stringify(described.path));
  }
}
