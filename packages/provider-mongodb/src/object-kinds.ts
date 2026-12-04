/**
 * The readers of MongoDB's object model the session's object surface takes, and the model's types: copies of Studio's
 * shared derivations (src/lib/db/object-kinds.ts at 99045ca7a: `containerDepth`, `declaredKinds`, `findKind`,
 * `declaredLevels`, `acceptedContainerShapes`, `renderContainerShapes`, `assertObjectPathShape`,
 * `assertContainerPathShape`, `isCountUnavailable` and `callerBoundTruncationReason`), which the package holds since it
 * imports nothing from Studio. Each reads the model the session's `getCapabilities()` answers, with its words and its
 * refusals unchanged but the engine code, which only Studio's error carried.
 */
import type { KindCount } from "@libredb/provider-sdk/calls";
import { QueryError } from "./kinds";

/** One container level: its structural role and the engine's own words for it. */
export interface ContainerLevelSpec {
  readonly id: "catalog" | "schema";
  readonly label: string;
  readonly labelPlural: string;
}

/** The container levels an engine declares: none, one or two. */
export type ContainerLevels =
  | readonly []
  | readonly [ContainerLevelSpec]
  | readonly [ContainerLevelSpec, ContainerLevelSpec];

/** One object kind, as the session's capabilities declare it. */
export interface ObjectKindSpec {
  readonly id: string;
  readonly role: "relation" | "routine" | "group" | "attached" | "config";
  readonly label: string;
  readonly labelPlural: string;
  readonly hasSource?: boolean;
  readonly sourceLanguage?: string;
  readonly hasColumns?: boolean;
  readonly acceptsRowWrites?: boolean;
  readonly attachedTo?: string;
}

/** The members of the object model the readers here take. */
export interface ObjectModelView {
  readonly containerLevels?: readonly ContainerLevelSpec[];
  readonly containerPathShapes?: "exact" | "prefixes";
  readonly objectKinds?: readonly ObjectKindSpec[];
}

/** How many container levels this engine declares, as the tree models them. */
export function containerDepth(model: ObjectModelView): 0 | 1 | 2 {
  const levels = model.containerLevels?.length ?? 0;
  if (levels >= 2) return 2;
  if (levels === 1) return 1;
  return 0;
}

/** Every kind the engine declared, in declaration order. */
export function declaredKinds(model: ObjectModelView): readonly ObjectKindSpec[] {
  return model.objectKinds ?? [];
}

/** The declared kind `id`, or undefined. */
export function findKind(model: ObjectModelView, id: string): ObjectKindSpec | undefined {
  return declaredKinds(model).find((kind) => kind.id === id);
}

/** The engine half of `assertObjectPathShape`: its opening words and the policy on an attached segment. */
export type ObjectPathShapeEngine = {
  /** The message's opening subject, article included: "A MongoDB". */
  label: string;
  /** Whether a kind that declares `attachedTo` also admits the bare shape. */
  attachedSegment: "required" | "optional";
};

/** The container levels this engine declares, sliced to the depth `containerDepth()` reports. */
function declaredLevels(model: ObjectModelView): readonly ContainerLevelSpec[] {
  return (model.containerLevels ?? []).slice(0, containerDepth(model));
}

/** Refuses a path no shape of this kind admits, naming every shape it does admit. */
export function assertObjectPathShape(
  model: ObjectModelView,
  spec: ObjectKindSpec,
  kind: string,
  path: readonly string[],
  engine: ObjectPathShapeEngine,
): void {
  const levels = declaredLevels(model).map((level) => level.label.toLowerCase());
  const attachedTo = spec.attachedTo;
  const shapes: string[][] =
    attachedTo === undefined
      ? [[...levels, "name"]]
      : engine.attachedSegment === "optional"
        ? [
            [...levels, attachedTo, "name"],
            [...levels, "name"],
          ]
        : [[...levels, attachedTo, "name"]];
  if (shapes.some((shape) => shape.length === path.length)) return;
  throw new QueryError(
    `${engine.label} "${kind}" path is ${shapes.map((shape) => `[${shape.join(", ")}]`).join(" or ")}, ` +
      `received ${JSON.stringify(path)}`,
  );
}

/** The engine half of `assertContainerPathShape`: its opening words, and which field of a level spells a shape. */
export type ContainerPathShapeEngine = {
  /** The message's opening subject, article included: "A MongoDB". */
  label: string;
  shapeNames: "id" | "label";
};

/**
 * The container paths this engine accepts as an address: `prefixes` answers every leading slice of the declared
 * levels, and every other value, absent included, the declared levels alone.
 */
function acceptedContainerShapes(model: ObjectModelView): readonly (readonly ContainerLevelSpec[])[] {
  const levels = declaredLevels(model);
  if (model.containerPathShapes !== "prefixes") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/** The accepted shapes spelled for a refusal. */
function renderContainerShapes(
  shapes: readonly (readonly ContainerLevelSpec[])[],
  shapeNames: ContainerPathShapeEngine["shapeNames"],
): string {
  if (shapes.length === 0) return "nothing: this declaration carries no container level";
  if (shapes.every((shape) => shape.length === 0)) return "empty";
  const spell = (level: ContainerLevelSpec): string => (shapeNames === "id" ? level.id : level.label.toLowerCase());
  return shapes.map((shape) => `[${shape.map(spell).join(", ")}]`).join(" or ");
}

/** Refuses a container path that is not one of the shapes the declaration describes. */
export function assertContainerPathShape(
  model: ObjectModelView,
  container: readonly string[],
  engine: ContainerPathShapeEngine,
): void {
  const shapes = acceptedContainerShapes(model);
  if (shapes.some((shape) => shape.length === container.length)) return;
  throw new QueryError(
    `${engine.label} container path is ${renderContainerShapes(shapes, engine.shapeNames)}, received ${JSON.stringify(container)}`,
  );
}

/** Whether a kind's count is the engine's sentence for a refused read, read by the member's value. */
export function isCountUnavailable(count: KindCount): count is { readonly unavailable: string } {
  return "unavailable" in count && count.unavailable !== undefined;
}

/** The reason a caller-bounded bulk column read names. */
export function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}
