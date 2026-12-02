/**
 * The editor text is one JSON read request (issue §3), in three shapes: named points of the map,
 * one range by address, or the device's identification objects. Every shape is settled HERE,
 * before any socket exists, because a request that cannot be built is not a failed read: it is
 * text the caller should hear about while they are still looking at it.
 *
 * The schema is strict, as Kafka's is: a key this parser does not know is refused rather than
 * ignored, because ignoring it runs a DIFFERENT read from the one that was written, and the
 * caller reads the answer as the answer to their question.
 *
 * WHY THE LIMITS ARE NOT HERE. The address, quantity and unit bounds live in `checkRead`
 * (`pdu.ts`) and this parser calls it. Writing them again would put the protocol's numbers in two
 * places, and the second copy is the one that goes stale: a mutation that widens
 * `MAX_REGISTERS_PER_READ` would be caught in one file and pass in the other, which reads as a
 * bound that holds while it does not.
 *
 * WHY A NAME IS CHECKED AGAINST THE MAP. Modbus has no discovery, so a name means nothing except
 * what the user's own map says it means (§4). A name absent from the map cannot be read at all,
 * and the useful moment to say so is now, with the name in hand, rather than after a read that
 * returns an empty row for it.
 */
import { REGISTERS_OF_TYPE, type ByteOrder, type WordOrder } from "./values";
import { checkRead, ModbusRequestError, type ModbusRequestRule, type Table } from "./pdu";

const TABLES: ReadonlySet<string> = new Set<Table>(["coil", "discrete_input", "holding_register", "input_register"]);
const BIT_TABLES: ReadonlySet<string> = new Set<Table>(["coil", "discrete_input"]);
const LEVELS: ReadonlySet<string> = new Set(["basic", "regular", "extended"]);
const ORDERS: ReadonlySet<string> = new Set<WordOrder>(["high_first", "low_first"]);

const POINTS_KEYS: ReadonlySet<string> = new Set(["read"]);
const RANGE_KEYS: ReadonlySet<string> = new Set([
  "unit",
  "table",
  "address",
  "count",
  "type",
  "wordOrder",
  "byteOrder",
]);
const IDENTIFY_KEYS: ReadonlySet<string> = new Set(["identify"]);

export type ReadRequest =
  | { readonly kind: "points"; readonly names: readonly string[] }
  | {
      readonly kind: "range";
      readonly unitId: number;
      readonly table: Table;
      readonly address: number;
      readonly count: number;
      readonly type?: string;
      readonly wordOrder?: WordOrder;
      readonly byteOrder?: ByteOrder;
    }
  | { readonly kind: "identify"; readonly level: "basic" | "regular" | "extended" };

function refuse(rule: ModbusRequestRule, message: string): never {
  throw new ModbusRequestError(rule, message);
}

/** The three shapes are told apart by which discriminator is present, never by guessing. */
function shapeOf(body: Record<string, unknown>): "points" | "range" | "identify" {
  const present = [
    Object.hasOwn(body, "read") ? "points" : undefined,
    Object.hasOwn(body, "identify") ? "identify" : undefined,
    ["unit", "table", "address", "count"].some((key) => Object.hasOwn(body, key)) ? "range" : undefined,
  ].filter((shape): shape is "points" | "range" | "identify" => shape !== undefined);
  if (present.length === 0)
    refuse(
      "no-shape",
      'A read request carries "read" for named points of the map, "unit" with "table", "address" and "count" for one range, or "identify" for the device identification objects.',
    );
  if (present.length > 1)
    refuse(
      "several-shapes",
      `A read request carries one shape, and this one carries ${present.length}: ${present.join(", ")}. Send them as separate reads.`,
    );
  return present[0] as "points" | "range" | "identify";
}

/**
 * The order the three refusal sentences below list their accepted values in.
 *
 * MEASURED: each of those sets is a closed list of ASCII identifiers declared in this repository -
 * the request's own keys, the four table names, and the eight types `values.ts` decodes - and
 * sorting by code unit put them in the same order as `String.localeCompare` did in en-US, de-DE,
 * sv-SE, tr-TR and lt-LT. So the comparator is not a change of order; it is the order written
 * down. `localeCompare` is NOT used because it would make a sentence's word order depend on the
 * runtime's locale data to no end, and a bare `.sort()` leaves a reader to ask which of the two
 * was meant.
 */
const byCodeUnit = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

function onlyKnownKeys(
  body: Record<string, unknown>,
  known: ReadonlySet<string>,
  shape: string,
  rule: ModbusRequestRule,
): void {
  for (const key of Object.keys(body))
    if (!known.has(key))
      refuse(rule, `A ${shape} read carries no key "${key}". It accepts ${[...known].sort(byCodeUnit).join(", ")}.`);
}

function wholeNumber(value: unknown, key: string, rule: ModbusRequestRule): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    refuse(rule, `"${key}" must be a whole number, and it is ${describe(value)}.`);
  return value;
}

/** What the caller wrote, named as they would recognise it. */
function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "string") return `the text ${JSON.stringify(value)}`;
  if (typeof value === "number") return `the number ${value}`;
  return typeof value;
}

function parsePoints(body: Record<string, unknown>, knownNames: ReadonlySet<string> | null): ReadRequest {
  onlyKnownKeys(body, POINTS_KEYS, "named point", "unknown-points-key");
  const names = body.read;
  if (!Array.isArray(names))
    refuse("read-not-list", `"read" must be a list of point names, and it is ${describe(names)}.`);
  if (names.length === 0) refuse("read-empty", '"read" carries no point name, so there is nothing to read.');
  const seen = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string")
      refuse("name-not-text", `A point name must be text, and this one is ${describe(name)}.`);
    if (name.length === 0) refuse("name-empty", "A point name cannot be empty.");
    if (seen.has(name))
      refuse("name-twice", `"${name}" is named twice, and reading it twice returns the same row twice.`);
    seen.add(name);
    // No map in hand: the names are read against the connection's map later, before any socket.
    if (knownNames === null) continue;
    if (knownNames.size === 0)
      refuse(
        "no-register-map",
        `This connection carries no register map, so "${name}" names nothing. Modbus has no discovery: a name means what the map says it means.`,
      );
    if (!knownNames.has(name)) refuse("unknown-point", `The register map has no point named "${name}".`);
  }
  return { kind: "points", names: names as readonly string[] };
}

function parseRange(body: Record<string, unknown>): ReadRequest {
  onlyKnownKeys(body, RANGE_KEYS, "range", "unknown-range-key");
  for (const key of ["unit", "table", "address", "count"] as const)
    if (!Object.hasOwn(body, key)) refuse(`range-needs-${key}`, `A range read needs "${key}".`);
  const table = body.table;
  if (typeof table !== "string" || !TABLES.has(table))
    refuse(
      "unknown-table",
      `"table" must be one of ${[...TABLES].sort(byCodeUnit).join(", ")}, and it is ${describe(table)}.`,
    );
  const unitId = wholeNumber(body.unit, "unit", "unit-not-whole");
  const address = wholeNumber(body.address, "address", "address-not-whole");
  const count = wholeNumber(body.count, "count", "count-not-whole");
  // The protocol's bounds are checked in one place, and this is the call to it.
  checkRead(unitId, table as Table, address, count);

  const bits = BIT_TABLES.has(table);
  const type = Object.hasOwn(body, "type") ? body.type : undefined;
  if (type !== undefined) {
    if (bits)
      refuse(
        table === "coil" ? "type-on-coil" : "type-on-discrete-input",
        `A ${table} carries bits, not registers, so there is no "type" to decode it as.`,
      );
    if (typeof type !== "string") refuse("type-not-text", `"type" must be text, and it is ${describe(type)}.`);
    // Read as an own member only: a name every object inherits, such as "constructor", is no type this provider decodes.
    const span = Object.hasOwn(REGISTERS_OF_TYPE, type) ? REGISTERS_OF_TYPE[type] : undefined;
    if (span === undefined)
      refuse(
        "unknown-type",
        `"${type}" is not a type this provider decodes. It decodes ${Object.keys(REGISTERS_OF_TYPE).sort(byCodeUnit).join(", ")}.`,
      );
    if (count % span !== 0)
      refuse(
        "count-splits-value",
        `A ${type} occupies ${span} registers and a count of ${count} does not divide by ${span}, so the last value would be cut short and dropped without a word.`,
      );
  }
  const orders: { wordOrder?: WordOrder; byteOrder?: ByteOrder } = {};
  for (const key of ["wordOrder", "byteOrder"] as const) {
    if (!Object.hasOwn(body, key)) continue;
    // An order with nothing to order is not a harmless extra: it says the caller expected a
    // decode that this request never asked for.
    if (type === undefined)
      refuse(
        key === "wordOrder" ? "word-order-needs-type" : "byte-order-needs-type",
        `"${key}" orders the words of a decoded value, so it needs a "type".`,
      );
    const order = body[key];
    if (typeof order !== "string" || !ORDERS.has(order))
      refuse(
        key === "wordOrder" ? "unknown-word-order" : "unknown-byte-order",
        `"${key}" must be ${[...ORDERS].join(" or ")}, and it is ${describe(order)}.`,
      );
    orders[key] = order as WordOrder & ByteOrder;
  }
  return {
    kind: "range",
    unitId,
    table: table as Table,
    address,
    count,
    ...(type === undefined ? {} : { type: type as string }),
    ...orders,
  };
}

function parseIdentify(body: Record<string, unknown>): ReadRequest {
  onlyKnownKeys(body, IDENTIFY_KEYS, "identification", "unknown-identify-key");
  const level = body.identify;
  if (typeof level !== "string" || !LEVELS.has(level))
    refuse("unknown-level", `"identify" must be ${[...LEVELS].join(", ")}, and it is ${describe(level)}.`);
  return { kind: "identify", level: level as "basic" | "regular" | "extended" };
}

/**
 * Parses one read request. `knownNames` is the set of point names the connection's register map
 * declares; it is empty when the connection carries no map, and a named read is refused then
 * rather than returning rows for names that cannot exist. `null` reads the shape alone, for a
 * reader with no connection in hand (the agent's reader at the function table, `language.ts`), and
 * the caller that has the map reads the names against it again before anything is sent. Every
 * refusal is a `ModbusRequestError` naming the rule it broke.
 */
export function parseReadRequest(text: string, knownNames: ReadonlySet<string> | null): ReadRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    refuse("not-json", `The read request is not valid JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    refuse("not-object", `A read request is a JSON object, and this is ${describe(parsed)}.`);
  const body = parsed as Record<string, unknown>;
  switch (shapeOf(body)) {
    case "points":
      return parsePoints(body, knownNames);
    case "range":
      return parseRange(body);
    case "identify":
      return parseIdentify(body);
  }
}
