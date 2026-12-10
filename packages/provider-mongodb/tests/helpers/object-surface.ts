/**
 * The object surface invariants Studio's tests/helpers/object-surface-conformance.ts held the legacy MongoDB provider
 * to, as they apply to the package's session: a package imports nothing of Studio's tests. The kinds come from the
 * manifest's object model, which is what Studio's host reads.
 *
 * 1. The containers listed are the ones expected.
 * 2. The sample's container counts exactly the expected kinds, each declared, with the expected counts.
 * 3. Every kind counted lists as many objects as it counted, each under its container's path, no two sharing a path.
 * 4. `describeObject` accepts the sample's path as the listing produced it, and answers that path.
 * 5. `describeObjects` describes at least one object of each counted kind, and only objects its listing named.
 * 6. What `describeObject` answers agrees with each kind's declared `hasColumns`; when every kind declares columns,
 *    the expectation must say so (`noAbstainingKinds`), since the other direction then runs zero times.
 * 7. A source read of an object the catalog does not hold raises rather than answering a document.
 *
 * A vacuous pass is refused: the engine must declare a kind, the expectation must name one, and the sample must be in
 * the listing.
 */
import { expect } from "bun:test";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { MongoDBSession } from "../../src/session";

export interface ObjectSurfaceExpectation {
  /** The containers listed at the top, each a path. */
  readonly containers: readonly (readonly string[])[];
  /** Each kind counted in the sample's container, with its count. */
  readonly kinds: Readonly<Record<string, number>>;
  /** An object the listing must hold, described by the path the listing gives it. */
  readonly sampleObject: { readonly path: readonly string[]; readonly kind: string };
  /** An object no listing names, whose source read must raise. */
  readonly absentSource: { readonly path: readonly string[]; readonly kind: string };
  /** Every declared kind has columns, so no kind abstains. */
  readonly noAbstainingKinds: true;
}

/** Holds `session`'s object surface to the invariants above. */
export async function assertObjectSurface(session: MongoDBSession, expected: ObjectSurfaceExpectation): Promise<void> {
  const declared = new Map(manifest.engines[0].objects.objectKinds.map((kind) => [kind.id, kind]));
  expect(declared.size).toBeGreaterThan(0);
  expect(Object.keys(expected.kinds).length).toBeGreaterThan(0);
  expect([...declared.values()].every((kind) => kind.hasColumns)).toBe(expected.noAbstainingKinds);

  const containers = await session.listContainers();
  expect(containers.map((container) => container.path)).toEqual(expected.containers.map((path) => [...path]));

  const container = expected.sampleObject.path.slice(0, -1);
  const counts = await session.countObjects(container);
  expect(Object.keys(counts).sort()).toEqual(Object.keys(expected.kinds).sort());
  for (const [kind, count] of Object.entries(expected.kinds)) {
    expect(declared.has(kind)).toBe(true);
    expect(counts[kind]).toEqual({ count });
  }

  for (const kind of Object.keys(expected.kinds)) {
    // oxlint-disable-next-line no-await-in-loop -- each kind is listed in turn.
    const objects = await session.listObjects(container, kind);
    expect(objects.length).toBe(expected.kinds[kind]);
    const paths = objects.map((object) => JSON.stringify(object.path));
    expect(new Set(paths).size).toBe(paths.length);
    for (const object of objects) expect(object.path.slice(0, container.length)).toEqual(container);

    // oxlint-disable-next-line no-await-in-loop -- as above.
    const batch = await session.describeObjects(container, kind);
    expect(batch.details.length).toBeGreaterThan(0);
    for (const described of batch.details) {
      expect(paths).toContain(JSON.stringify(described.path));
      expect(described.columns.length > 0).toBe(declared.get(kind)?.hasColumns === true);
    }

    if (kind !== expected.sampleObject.kind) continue;
    const sample = objects.find((object) => JSON.stringify(object.path) === JSON.stringify(expected.sampleObject.path));
    if (sample === undefined) {
      throw new Error(`the listing of ${kind} does not hold ${JSON.stringify(expected.sampleObject.path)}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- the sample is described once its listing is read.
    const detail = await session.describeObject(sample.path, kind);
    expect(detail.path).toEqual(sample.path);
    expect(detail.columns.length > 0).toBe(declared.get(kind)?.hasColumns === true);
  }

  await expect(session.readObjectSource(expected.absentSource.path, expected.absentSource.kind)).rejects.toThrow();
}
