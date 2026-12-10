/**
 * The object tree, read from the connection's register map and never from the device: no Modbus request lists units,
 * tables, registers or names (MODBUS Application Protocol Specification V1.1b3, 4.3 and 4.4), so nothing here sends a
 * byte. Each request is answered as the legacy provider answered it.
 *
 * - containers: the map's units, each naming the four kinds. On a top-level listing of an empty or absent map the
 *   answer says why it lists nothing (`needsConfiguration`), so the agent's grounding never reads an empty answer as a
 *   device holding nothing.
 * - count: per kind, the map's points of that kind in the unit; with no map `unavailable`, never 0, since a zero would
 *   be a claim about the device that Modbus cannot support.
 * - list, describe, describeMany: the map's points; an unknown point is refused, and a bulk describe honours its limit
 *   and says when it cut, in the sentence every provider reports a caller's bound with.
 *
 * Every container path is checked against the shapes the manifest's object model states, never taken: a path of the
 * wrong length would otherwise reach the map lookup, which then answers "no such point" and names the wrong mistake.
 * A malformed map is refused as configuration on every request but a listing below the top, which reads no map.
 */
import type {
  Container,
  DatabaseObject,
  KindCount,
  ObjectDetail,
  ObjectDetailBatch,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { ModbusQueryError } from "./errors";
import {
  countObjects,
  listObjects,
  listUnits,
  MODBUS_OBJECT_KINDS,
  NO_DISCOVERY_SENTENCE,
  type Listing,
} from "./objects";
import type { Table } from "./pdu";
import { parseRegisterMap } from "./register-map";

/**
 * Why a connection with no register map lists nothing of its device, completing "could be listed:" in the agent's
 * grounding.
 */
const MODBUS_NO_MAP_INVENTORY_SENTENCE =
  "this connection keeps no register map, and Modbus has no request that lists what a device holds, so none of its points can be listed";

/** The object model the manifest states, whose container levels and path shapes the check reads. */
const OBJECT_MODEL = manifest.engines[0].objects;

/** The path shapes the model accepts: every prefix of the levels for `prefixes`, the whole list otherwise. */
function acceptedContainerShapes(): readonly (readonly { readonly label: string }[])[] {
  const levels = OBJECT_MODEL.containerLevels;
  if (OBJECT_MODEL.containerPathShapes !== "prefixes") return [levels];
  return levels.map((_, index) => levels.slice(0, index + 1));
}

/**
 * Refuses a container path that is not one of the shapes the model describes, in the words Studio's shared check wrote
 * for the legacy provider: the shapes spelled by their levels' labels, in lower case.
 */
function assertContainerPathShape(container: readonly string[]): void {
  const shapes = acceptedContainerShapes();
  if (shapes.some((shape) => shape.length === container.length)) return;
  const rendered =
    shapes.length === 0
      ? "nothing: this declaration carries no container level"
      : shapes.every((shape) => shape.length === 0)
        ? "empty"
        : shapes.map((shape) => `[${shape.map((level) => level.label.toLowerCase()).join(", ")}]`).join(" or ");
  throw new ModbusQueryError(`A Modbus container path is ${rendered}, received ${JSON.stringify(container)}`);
}

/** The sentence a bulk describe cut by its caller's limit says, as every provider says it. */
function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}

/** The unit a container path names, after its shape is checked; undefined for no unit. */
function unitOf(container: readonly string[]): string | undefined {
  assertContainerPathShape(container);
  return container[0];
}

function containers(registerMap: string | undefined, parent: readonly string[] | undefined): TreeAnswer {
  if (parent === undefined && parseRegisterMap(registerMap).isEmpty) {
    return { containers: [], needsConfiguration: MODBUS_NO_MAP_INVENTORY_SENTENCE };
  }
  const units: Container[] = listUnits(registerMap).map((unit) => ({
    path: [String(unit)],
    name: String(unit),
    level: 0,
    kinds: MODBUS_OBJECT_KINDS.map((kind) => kind.id),
  }));
  return { containers: units };
}

function count(registerMap: string | undefined, container: readonly string[]): TreeAnswer {
  const unit = unitOf(container);
  const counts = countObjects(registerMap);
  const out: Record<string, KindCount> = {};
  for (const kind of MODBUS_OBJECT_KINDS) {
    const answer = counts[kind.id];
    if ("unavailable" in answer) {
      out[kind.id] = { unavailable: answer.unavailable };
      continue;
    }
    out[kind.id] = { count: inUnit(listObjects(registerMap, kind.id), unit).length };
  }
  return { counts: out };
}

function inUnit(listing: Listing, unit: string | undefined): Listing["objects"] {
  return listing.objects.filter((point) => unit === undefined || String(point.unitId) === unit);
}

function list(registerMap: string | undefined, container: readonly string[], kind: string): DatabaseObject[] {
  const unit = unitOf(container);
  return inUnit(listObjects(registerMap, kind as Table), unit).map((point) => ({
    path: [String(point.unitId), point.name],
    name: point.name,
    kind,
  }));
}

function describe(registerMap: string | undefined, path: readonly string[], kind: string): ObjectDetail {
  const name = path[path.length - 1];
  const point = listObjects(registerMap, kind as Table).objects.find((candidate) => candidate.name === name);
  if (point === undefined)
    throw new ModbusQueryError(`The register map names no point "${name}". ${NO_DISCOVERY_SENTENCE}`);
  return { path: [...path], columns: [], indexes: [], foreignKeys: [] };
}

function describeMany(
  registerMap: string | undefined,
  container: readonly string[],
  kind: string,
  limit: number | undefined,
): ObjectDetailBatch {
  const objects = list(registerMap, container, kind);
  const described = limit === undefined ? objects : objects.slice(0, Math.max(0, limit));
  return {
    details: described.map((object) => describe(registerMap, object.path, kind)),
    ...(described.length < objects.length
      ? { truncated: { limit: described.length, reason: callerBoundTruncationReason(described.length) } }
      : {}),
  };
}

/** One tree request over the connection's register map text. */
export function treeAnswer(registerMap: string | undefined, request: TreeRequest): TreeAnswer {
  switch (request.action) {
    case "containers":
      return containers(registerMap, request.parent);
    case "count":
      return count(registerMap, request.container);
    case "list":
      return { objects: list(registerMap, request.container, request.kind) };
    case "describe":
      return { detail: describe(registerMap, request.path, request.kind) };
    case "describeMany":
      return describeMany(registerMap, request.container, request.kind, request.limit);
  }
}
