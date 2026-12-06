/**
 * The object surface invariants Studio's tests/helpers/object-surface-conformance.ts (at 1689df5c3) held the legacy
 * LibreDB provider to, as they apply to the package's session, in the form the other packages' copies take: a package
 * imports nothing of Studio's tests. The kinds are the manifest's object model, which the session reads too.
 *
 * 1. The containers listed are the ones expected.
 * 2. The container's counts name exactly the declared kinds, each with the expected count.
 * 3. Every kind counted non-empty lists something, each object of that kind, inside the container, and no two objects
 *    of one kind share a path.
 * 4. `describeObject` accepts the sample's path as the listing produced it, not as the test typed it, and answers
 *    columns exactly where the kind declares `hasColumns`; since every LibreDB kind declares it, every listed object of
 *    every kind is described, so no kind can quietly answer none.
 * 5. `describeObjects` describes at least one object of a kind the listing named some of, and only objects it named.
 *
 * No LibreDB kind declares source, so the source invariant of the original has nothing to read here. A vacuous pass is
 * refused: the model must declare a kind, the expectation must name one, and the sample must be in the listing.
 */
import { expect } from "bun:test";
import type { DatabaseObject } from "@libredb/provider-sdk/calls";
import type { ObjectKind } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { LibreDBSession } from "../../src/session";

export interface ObjectSurfaceExpectation {
  /** The containers listed at the top, each a path; the kinds are counted in the first, or the root when none. */
  readonly containers: readonly (readonly string[])[];
  /** Each kind counted in the container, with its count. */
  readonly kinds: Readonly<Record<string, number>>;
  /** An object the listing must hold, described by the path the listing gives it. */
  readonly sampleObject: { readonly path: readonly string[]; readonly kind: string };
}

const key = (path: readonly string[]) => JSON.stringify(path);

/** The kinds the manifest's object model declares. */
const DECLARED = (manifest.engines[0]?.objects?.objectKinds ?? []) as readonly ObjectKind[];

/** Holds `session`'s object surface to the invariants above. */
export function assertObjectSurface(session: LibreDBSession, expected: ObjectSurfaceExpectation): void {
  const declared = new Map(DECLARED.map((kind) => [kind.id, kind]));
  if (declared.size === 0) throw new Error("the model declares no object kinds, so every kind assertion is vacuous");
  if (Object.keys(expected.kinds).length === 0) throw new Error("the expectation names no kinds");

  const containers = session.listContainers();
  expect(containers.map((container) => container.path)).toEqual(expected.containers.map((path) => [...path]));
  const container = expected.containers[0] ?? [];

  const counts = session.countObjects(container);
  expect(Object.keys(counts).sort()).toEqual([...declared.keys()].sort());
  for (const [kind, count] of Object.entries(expected.kinds)) expect(counts[kind]).toEqual({ count });

  const listings = new Map<string, DatabaseObject[]>();
  for (const [kind, count] of Object.entries(expected.kinds)) {
    if (count === 0) continue;
    const listed = session.listObjects(container, kind);
    if (listed.length === 0) throw new Error(`countObjects reported ${count} of "${kind}" and listObjects none`);
    const paths = new Set<string>();
    for (const object of listed) {
      expect(object.kind).toBe(kind);
      expect(object.path.slice(0, container.length)).toEqual([...container]);
      expect(paths.has(key(object.path))).toBe(false);
      paths.add(key(object.path));
      expect(session.describeObject(object.path, kind).columns.length > 0).toBe(
        declared.get(kind)?.hasColumns === true,
      );
    }
    listings.set(kind, listed);
  }

  const objects = listings.get(expected.sampleObject.kind) ?? [];
  const sample = objects.find((object) => key(object.path) === key(expected.sampleObject.path));
  if (sample === undefined) {
    throw new Error(`the listing of ${expected.sampleObject.kind} does not hold ${key(expected.sampleObject.path)}`);
  }
  const detail = session.describeObject(sample.path, sample.kind);
  expect(detail.path).toEqual([...sample.path]);

  const batch = session.describeObjects(container, sample.kind);
  expect(batch.details.length).toBeGreaterThan(0);
  const named = new Set(objects.map((object) => key(object.path)));
  for (const described of batch.details) expect(named.has(key(described.path))).toBe(true);
}
