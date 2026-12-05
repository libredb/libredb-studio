/**
 * The object surface invariants Studio's tests/helpers/object-surface-conformance.ts holds every legacy provider to,
 * as they apply to Firestore read through the served record: a package imports nothing of Studio's tests. The kinds
 * come from the manifest's object model, which is what Studio's host reads. Taken from the InfluxDB package's
 * tests/helpers/object-surface.ts, with the Source tab's two Firestore cases added.
 *
 * 1. The containers listed are the ones expected.
 * 2. The root's counts name exactly the expected kinds, each declared by the engine, with the expected counts.
 * 3. Every kind counted lists as many objects as it counted, each under its container, and no two share a path.
 * 4. `describeObject` accepts the sample's path as the listing produced it, and answers columns exactly where the
 *    kind declares `hasColumns`; with `noAbstainingKinds`, every listed kind declares them.
 * 5. `describeObjects` describes at least one object of a kind the listing named some of, and only objects it named.
 * 6. The Keys panel's sample reads its Source tab, and the authored absent path of a source-bearing kind is refused.
 *
 * A vacuous pass is refused: the engine must declare a kind, the expectation must name one, and the sample must be in
 * the listing.
 */
import { expect } from "bun:test";
import type {
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  ObjectSourceDocument,
} from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };

export interface ObjectSurfaceExpectation {
  /** The containers listed at the top, each a path. */
  readonly containers: readonly (readonly string[])[];
  /** Each kind counted at the root, with its count. */
  readonly kinds: Readonly<Record<string, number>>;
  /** An object the listing must hold, described by the path the listing gives it. */
  readonly sampleObject: { readonly path: readonly string[]; readonly kind: string };
  /** A path whose last segment names nothing, and the source-bearing kind to ask it under. */
  readonly absentSource: { readonly path: readonly string[]; readonly kind: string };
  /** The one object of a kind only the Keys panel enumerates, with the kind it is read under. */
  readonly keyBrowserSample: { readonly path: readonly string[]; readonly kind: string };
  /** Every kind the listing names declares `hasColumns`, stated rather than silent. */
  readonly noAbstainingKinds?: true;
}

/** The object surface the invariants read: the tree and the Source tab, as the served record answers them. */
export interface ObjectSurface {
  listContainers(): Promise<readonly unknown[]>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string): Promise<ObjectSourceDocument>;
}

/** Holds `surface` to the invariants above, reading only through the served record. */
export async function assertObjectSurface(surface: ObjectSurface, expected: ObjectSurfaceExpectation): Promise<void> {
  const [engine] = manifest.engines;
  const declared = new Map(engine.objects.objectKinds.map((kind) => [kind.id, kind]));
  expect(declared.size).toBeGreaterThan(0);
  expect(Object.keys(expected.kinds).length).toBeGreaterThan(0);

  expect(await surface.listContainers()).toEqual(expected.containers.map((path) => [...path]));

  const counts = await surface.countObjects([]);
  expect(Object.keys(counts).sort()).toEqual(Object.keys(expected.kinds).sort());
  for (const [kind, count] of Object.entries(expected.kinds)) {
    expect(declared.has(kind)).toBe(true);
    if (expected.noAbstainingKinds === true) expect(declared.get(kind)?.hasColumns).toBe(true);
    // A count the engine could not read is `{ unavailable }`, which the expectation never accepts.
    expect(counts[kind]).toEqual({ count });
  }

  for (const kind of Object.keys(expected.kinds)) {
    // oxlint-disable-next-line no-await-in-loop -- each kind is listed in turn.
    const objects = await surface.listObjects([], kind);
    expect(objects.length).toBe(expected.kinds[kind]);
    const paths = objects.map((object) => JSON.stringify(object.path));
    expect(new Set(paths).size).toBe(paths.length);

    if (kind !== expected.sampleObject.kind) continue;
    const sample = objects.find((object) => JSON.stringify(object.path) === JSON.stringify(expected.sampleObject.path));
    if (sample === undefined) {
      throw new Error(`the listing of ${kind} does not hold ${JSON.stringify(expected.sampleObject.path)}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- the sample is described once its listing is read.
    const detail = await surface.describeObject(sample.path, kind);
    expect(detail.path).toEqual(sample.path);
    expect((detail.columns?.length ?? 0) > 0).toBe(declared.get(kind)?.hasColumns === true);

    // oxlint-disable-next-line no-await-in-loop -- as above.
    const batch = await surface.describeObjects([], kind);
    // A kind that listed objects describes some of them: an empty batch would pass the check below vacuously.
    expect(batch.details.length).toBeGreaterThan(0);
    for (const described of batch.details) expect(paths).toContain(JSON.stringify(described.path));
  }

  const keyed = await surface.readObjectSource(expected.keyBrowserSample.path, expected.keyBrowserSample.kind);
  expect(keyed.path).toEqual([...expected.keyBrowserSample.path]);
  expect(keyed.parts.length).toBeGreaterThan(0);
  const absent = await surface.readObjectSource(expected.absentSource.path, expected.absentSource.kind).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(absent).toBeInstanceOf(Error);
}
