/**
 * The object surface invariants Studio's tests/helpers/object-surface-conformance.ts (at a3e79b594) held the legacy
 * MySQL provider to, as they apply to the package's session: a package imports nothing of Studio's tests. The kinds
 * are the ones the session's tree reads for the server it is connected to (its private `objectModel()`): six on MySQL,
 * which the manifest states too, and eight on MariaDB. SQL Server's package helper of the same name is its shape.
 *
 * 1. The containers listed are the ones expected.
 * 2. The container's counts name exactly the declared kinds, each with the expected count.
 * 3. Every kind counted non-empty lists something, each object of that kind, inside the container, and no two objects
 *    of one kind share a path.
 * 4. `describeObject` accepts the sample's path as the listing produced it, not as the test typed it, and answers
 *    columns exactly where the kind declares `hasColumns`.
 * 5. `describeObjects` describes at least one object of each relation kind the listing named some of, and only
 *    objects it named, as the legacy helper's bulk column read did.
 * 6. Every source-bearing kind reads a text for an object its listing named, and a path nothing holds raises.
 *
 * A vacuous pass is refused: the model must declare a kind, the expectation must name one, and the sample must be in
 * the listing.
 */
import { expect } from "bun:test";
import type { DatabaseObject, ObjectSourcePart } from "@libredb/provider-sdk/calls";
import type { MysqlObjectModel, MysqlSession } from "../../src/session";

export interface ObjectSurfaceExpectation {
  /** The containers listed at the top, each a path; the kinds are counted in the first. */
  readonly containers: readonly (readonly string[])[];
  /** Each kind counted in the first container, with its count. */
  readonly kinds: Readonly<Record<string, number>>;
  /** An object the listing must hold, described by the path the listing gives it. */
  readonly sampleObject: { readonly path: readonly string[]; readonly kind: string };
  /** A path nothing holds, under a source-bearing kind, whose source read must raise. */
  readonly absentSource: { readonly path: readonly string[]; readonly kind: string };
}

const key = (path: readonly string[]) => JSON.stringify(path);

/** Holds `session`'s object surface to the invariants above. */
export async function assertObjectSurface(session: MysqlSession, expected: ObjectSurfaceExpectation): Promise<void> {
  const model = (session as unknown as { objectModel(): MysqlObjectModel }).objectModel();
  const declared = new Map(model.objectKinds.map((kind) => [kind.id, kind]));
  if (declared.size === 0) throw new Error("the model declares no object kinds, so every kind assertion is vacuous");
  if (Object.keys(expected.kinds).length === 0) throw new Error("the expectation names no kinds");

  const containers = await session.listContainers();
  expect(containers.map((container) => container.path)).toEqual(expected.containers.map((path) => [...path]));
  const container = expected.containers[0] ?? [];

  const counts = await session.countObjects(container);
  expect(Object.keys(counts).sort()).toEqual([...declared.keys()].sort());
  for (const [kind, count] of Object.entries(expected.kinds)) expect(counts[kind]).toEqual({ count });

  const listings = new Map<string, DatabaseObject[]>();
  for (const [kind, count] of Object.entries(expected.kinds)) {
    if (count === 0) continue;
    // oxlint-disable-next-line no-await-in-loop -- each kind is listed in turn.
    const listed = await session.listObjects(container, kind);
    if (listed.length === 0) throw new Error(`countObjects reported ${count} of "${kind}" and listObjects none`);
    const paths = new Set<string>();
    for (const object of listed) {
      expect(object.kind).toBe(kind);
      expect(object.path.slice(0, container.length)).toEqual([...container]);
      expect(paths.has(key(object.path))).toBe(false);
      paths.add(key(object.path));
    }
    listings.set(kind, listed);
  }

  const objects = listings.get(expected.sampleObject.kind) ?? [];
  const sample = objects.find((object) => key(object.path) === key(expected.sampleObject.path));
  if (sample === undefined) {
    throw new Error(`the listing of ${expected.sampleObject.kind} does not hold ${key(expected.sampleObject.path)}`);
  }
  const detail = await session.describeObject(sample.path, sample.kind);
  expect(detail.path).toEqual([...sample.path]);
  expect(detail.columns.length > 0).toBe(declared.get(sample.kind)?.hasColumns === true);

  for (const [kind, spec] of declared) {
    const listed = listings.get(kind);
    if (spec.role !== "relation" || listed === undefined) continue;
    // oxlint-disable-next-line no-await-in-loop -- each relation kind is read in turn.
    const batch = await session.describeObjects(container, kind);
    expect(batch.details.length).toBeGreaterThan(0);
    const named = new Set(listed.map((object) => key(object.path)));
    for (const described of batch.details) expect(named.has(key(described.path))).toBe(true);
  }

  for (const [kind, spec] of declared) {
    if (spec.hasSource !== true) continue;
    const first = listings.get(kind)?.[0];
    if (first === undefined) throw new Error(`the source-bearing kind "${kind}" listed nothing to read`);
    // oxlint-disable-next-line no-await-in-loop -- each source-bearing kind is read in turn.
    const document = await session.readObjectSource(first.path, kind);
    const part = document.parts[0] as ObjectSourcePart;
    if ("unavailable" in part && part.unavailable !== undefined) {
      throw new Error(`the source of ${key(first.path)} is unavailable: ${part.unavailable}`);
    }
  }
  let raised: unknown;
  try {
    await session.readObjectSource(expected.absentSource.path, expected.absentSource.kind);
  } catch (error) {
    raised = error;
  }
  expect(raised).toBeInstanceOf(Error);
}
