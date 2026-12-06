/**
 * The derivations over MySQL's object model the session's tree reads call: a copy of the members of Studio's
 * object-kind kernel the legacy provider read (src/lib/db/object-kinds.ts at a3e79b594: `containerDepth`,
 * `declaredKinds`, `findKind`, `assertContainerPathShape` with the shape readers it calls, `assertObjectPathShape`,
 * `requireSourceKind` and `callerBoundTruncationReason`), which the package holds since it imports nothing from Studio. Each refusal is the
 * package's `QueryError` in the kernel's words, and the engine is named by its display name alone.
 *
 * The model is the object model the session states, in the SDK's form, which writes `null` where a member is absent;
 * every reader here reads `null` and absent alike.
 */
import { QueryError } from "./errors";

/** One container level of the model: its structural role and the engine's own word for it. */
export interface ContainerLevelSpec {
  readonly id: "catalog" | "schema";
  readonly label: string;
  readonly labelPlural: string;
}

/** One object kind of the model, as far as the readers here take it. */
export interface ObjectKindView {
  readonly id: string;
  readonly hasSource?: boolean;
  readonly sourceLanguage?: string | null;
  /** The kind whose name an object of this kind is addressed under, between its container and its own name. */
  readonly attachedTo?: string | null;
}

/** The members of the model the readers here take. */
export interface ObjectModelView<K extends ObjectKindView = ObjectKindView> {
  readonly containerLevels?: readonly ContainerLevelSpec[];
  readonly containerPathShapes?: "exact" | "prefixes";
  readonly objectKinds?: readonly K[];
}

/** How a container path refusal names the engine and spells a level. */
export type ContainerPathShapeEngine = {
  /** The message's opening subject, article included: "A MySQL". */
  label: string;
  /** Which field of a declared level spells the shape: the engine's own word (`label`) or its role (`id`). */
  shapeNames: "id" | "label";
};

/**
 * How an object path refusal names the engine, and whether a kind that declares `attachedTo` also admits the bare
 * shape: MySQL reads an attached kind (a trigger) by either address, so it answers `optional`.
 */
export type ObjectPathShapeEngine = {
  /** The message's opening subject, article included: "A MySQL". */
  label: string;
  attachedSegment: "required" | "optional";
};

/** How many container levels the model declares, as the tree models them: at most two. */
export function containerDepth(model: ObjectModelView): 0 | 1 | 2 {
  const levels = model.containerLevels?.length ?? 0;
  if (levels >= 2) return 2;
  if (levels === 1) return 1;
  return 0;
}

/** Every kind the model declared, in declaration order. */
export function declaredKinds<K extends ObjectKindView>(model: ObjectModelView<K>): readonly K[] {
  return model.objectKinds ?? [];
}

/** The declared kind of `id`, or undefined. */
export function findKind<K extends ObjectKindView>(model: ObjectModelView<K>, id: string): K | undefined {
  return declaredKinds(model).find((kind) => kind.id === id);
}

/** The container levels the model declares, cut to the depth `containerDepth()` answers. */
function declaredLevels(model: ObjectModelView): readonly ContainerLevelSpec[] {
  return (model.containerLevels ?? []).slice(0, containerDepth(model));
}

/**
 * The container paths the model accepts as an ADDRESS, as lists of its declared levels (#1147): `prefixes` answers
 * every leading slice of the levels, and EVERY OTHER VALUE, absent included, reads as `exact`, the declared levels as
 * the only shape, since `prefixes` is the one value that widens and a model that forgot the field fails closed.
 */
function acceptedContainerShapes(model: ObjectModelView): readonly (readonly ContainerLevelSpec[])[] {
  const levels = declaredLevels(model);
  if (model.containerPathShapes !== "prefixes") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/** The accepted shapes spelled for a refusal: `[database, schema]`, or the words for a model with no level. */
function renderContainerShapes(
  shapes: readonly (readonly ContainerLevelSpec[])[],
  shapeNames: ContainerPathShapeEngine["shapeNames"],
): string {
  if (shapes.length === 0) return "nothing: this declaration carries no container level";
  if (shapes.every((shape) => shape.length === 0)) return "empty";
  const spell = (level: ContainerLevelSpec): string => (shapeNames === "id" ? level.id : level.label.toLowerCase());
  return shapes.map((shape) => `[${shape.map(spell).join(", ")}]`).join(" or ");
}

/**
 * Refuses a container path that is not one of the shapes the model describes: `undefined` bound to a parameter
 * answers an empty folder that looks exactly like a container holding nothing, and a path one segment too long would
 * bind the object's own name as the missing level.
 *
 * @throws {QueryError} Naming the accepted shapes and the path received.
 */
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

/**
 * Refuses a path no shape of this kind admits, naming every shape it does admit: the declared levels, then the
 * attached kind's segment where the kind declares one (or either address under `optional`), then the name.
 *
 * @throws {QueryError} Naming the accepted shapes and the path received.
 */
export function assertObjectPathShape(
  model: ObjectModelView,
  spec: ObjectKindView,
  kind: string,
  path: readonly string[],
  engine: ObjectPathShapeEngine,
): void {
  const levels = declaredLevels(model).map((level) => level.label.toLowerCase());
  const attachedTo = spec.attachedTo;
  const shapes: string[][] =
    attachedTo === undefined || attachedTo === null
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

/** What a batch read reports when its caller's `limit` cut the objects it describes. */
export function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/**
 * The entry guard of a source read: three separate facts, three separate sentences. A kind the engine never declared,
 * a declared kind with no definition text, and a source-bearing kind with no `sourceLanguage`, a declaration missing
 * half of itself, which raises rather than defaulting, since an absent language degrades to plain text unseen.
 *
 * @throws {QueryError} In the kernel's words, naming the engine by `engine.displayName`.
 */
export function requireSourceKind<K extends ObjectKindView>(
  model: ObjectModelView<K>,
  kind: string,
  engine: { readonly displayName: string },
): K & { readonly sourceLanguage: string } {
  const spec = findKind(model, kind);
  if (spec === undefined) {
    throw new QueryError(`${engine.displayName} declares no object kind "${kind}"`);
  }
  if (spec.hasSource !== true) {
    throw new QueryError(`${engine.displayName} publishes no definition text for the kind "${kind}"`);
  }
  const { sourceLanguage } = spec;
  if (sourceLanguage === undefined || sourceLanguage === null) {
    throw new QueryError(
      `${engine.displayName} declares readable source for the kind "${kind}" and no sourceLanguage to render it with`,
    );
  }
  return { ...spec, sourceLanguage };
}
