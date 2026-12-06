/**
 * The object path rule the record holds itself, and the sentence of a caller's bound on a batch read: the package's
 * copy of the two members of Studio core's object-kind kernel the legacy InfluxQL provider read
 * (`assertObjectPathShape` with its "An InfluxDB" wording, and `callerBoundTruncationReason`), since the package
 * imports nothing from Studio.
 *
 * Studio's host refuses a tree request whose container path does not name the stated levels and one naming a kind
 * the model does not state, before the record is called (`checkTreeRequest`), so neither is repeated here. A describe's
 * object path is not read there, and the record reads a measurement from the path's second segment, so its shape is
 * checked here before any request: the engine's container levels, then the object's name.
 */
import manifest from "../libredb-provider.json" with { type: "json" };
import { QueryError } from "./kinds";

/** The `influxdb` engine's container levels, as its manifest states them. */
const INFLUXQL_LEVELS: readonly { readonly label: string }[] = (() => {
  const engine = manifest.engines.find((candidate) => candidate.id === "influxdb");
  if (engine === undefined) throw new TypeError("The InfluxDB manifest states no influxdb engine");
  return engine.objects.containerLevels;
})();

/**
 * Refuses an InfluxQL object path that is not the declared levels and the object's name, in the legacy words.
 *
 * @throws {QueryError} When the path has another length, naming the shape and the path received.
 */
export function assertObjectPathShape(kind: string, path: readonly string[]): void {
  const shape = [...INFLUXQL_LEVELS.map((level) => level.label.toLowerCase()), "name"];
  if (path.length === shape.length) return;
  throw new QueryError(`An InfluxDB "${kind}" path is [${shape.join(", ")}], received ${JSON.stringify(path)}`);
}

/** What a batch read reports when its caller's `limit` cut the objects it describes. */
export function callerBoundTruncationReason(limit: number): string {
  return `the bulk column read was bounded at ${limit} object${limit === 1 ? "" : "s"} by its caller`;
}
