/**
 * Apache Cassandra's own SQL writing functions for the result export, which its manifest names and the record's
 * function table serves: the SQL INSERT export's typed literal (`cassandraLiteral`, at `sqlWriting.export.typedLiteral`),
 * the CREATE TABLE's declared type with every nested collection frozen (`cassandraFrozenDeclaration`, at
 * `sqlWriting.export.declareFromSample`) and the CREATE TABLE's key (`cassandraCreateTableKeyClause`, at
 * `sqlWriting.export.createTableKey.clause`). Studio calls each on its server only. Ported from Studio's legacy writers
 * (`cassandraLiteral` and `cqlFrozenNested` in src/lib/db/providers/sql/cassandra/typed-literals.ts and
 * `CASSANDRA_CREATE_TABLE_KEY_CLAUSE` in src/lib/db/providers/sql/cassandra/sql-writing.ts, at a3e79b594) with
 * their answers unchanged; the legacy freeze was the declaration's `rewriteDeclared`, which Studio applied ahead of its
 * bare-name completion only where it changed the type, exactly as it applies a type read from a sample, so the freeze is
 * stated as one that reads no sample.
 */
import type {
  CreateTableKeyClauseFunction,
  DeclareFromSampleFunction,
  TypedLiteralAnswer,
  TypedLiteralFunction,
} from "@libredb/provider-sdk/calls";
import { identifierDoubleQuoted } from "@libredb/provider-sdk/sql";

function isByte(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

/** Whether `value` is binary: a `Uint8Array`, or the JSON a `Buffer` serializes to. */
function isBytes(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { type?: unknown; data?: unknown };
  return candidate.type === "Buffer" && Array.isArray(candidate.data) && candidate.data.every(isByte);
}

/** A plain object: what JSON makes of a record, and not an array or a byte container. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !isBytes(value);
}

/** The word of a non-finite number, or the word itself as a cell that crossed JSON carries it; undefined otherwise. */
function floatWord(value: unknown): string | undefined {
  if (typeof value === "number") {
    if (Number.isFinite(value)) return undefined;
    return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity";
  }
  return value === "NaN" || value === "Infinity" || value === "-Infinity" ? value : undefined;
}

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

/** A number, or the text of one (how a JSON result keeps a wide integer's digits), written bare. */
function bareNumber(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && NUMERIC_TEXT.test(value) ? value : undefined;
}

/** A CQL type split into its name and its top-level arguments: `map<text, list<int>>`. */
interface CqlType {
  readonly name: string;
  readonly args: readonly string[];
}

/**
 * `name<args>` split into its name and its top-level comma-separated arguments, with quoted runs and `()`/`<>` nesting
 * respected; no arguments where `declared` is not such a type.
 */
function parseCqlType(declared: string): CqlType {
  const text = declared.trim();
  const at = text.indexOf("<");
  if (at <= 0 || !text.endsWith(">") || !/^[A-Za-z0-9_ ]+$/.test(text.slice(0, at))) return { name: text, args: [] };
  const inner = text.slice(at + 1, -1);
  const args: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let start = 0;
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "(" || char === "<") depth++;
    else if (char === ")" || char === ">") depth--;
    else if (char === "," && depth === 0) {
      args.push(inner.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return { name: text.slice(0, at).trim(), args };
}

/** The CQL types written bare: the numbers, and the uuids, which CQL refuses as quoted strings. */
const CQL_BARE_NUMBER = /^(tinyint|smallint|int|bigint|varint|counter|float|double|decimal)$/;
const CQL_UUID_TYPE = /^(uuid|timeuuid)$/;
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CQL_DURATION = /^-?(\d+(y|mo|w|d|h|m|s|ms|us|ns))+$/i;

/** `frozen<T>` is written exactly as `T` is. */
function unwrapFrozen(declared: string): CqlType {
  let type = parseCqlType(declared);
  while (type.name.toLowerCase() === "frozen" && type.args.length === 1) type = parseCqlType(type.args[0]);
  return type;
}

/** A value CQL has no literal for, carried up to the cell as the sentence its skipped row names. */
class Unwritable {
  constructor(readonly sentence: string) {}
}

/**
 * A value as CQL writes it back, recursing through `list`, `set`, `map`, `tuple`, `vector` and user-defined types.
 *
 * A UDT is declared by its bare name (`address`), so an object under a name that is not a map is read as one, with each
 * field quoted as an identifier. The field types are not in the declaration, so each field value goes through the
 * generic writer.
 */
function cassandraValue(value: unknown, declared: string, scalar: (value: unknown) => string): string {
  if (value === null || value === undefined) return "null";
  const type = unwrapFrozen(declared);
  const name = type.name.toLowerCase();
  if ((name === "list" || name === "set" || name === "vector") && type.args.length > 0) {
    if (!Array.isArray(value)) throw new Unwritable(`a ${name} that is not a list`);
    const elements = value.map((element) => cassandraValue(element, type.args[0], scalar)).join(", ");
    return name === "set" ? `{${elements}}` : `[${elements}]`;
  }
  if (name === "map" && type.args.length === 2) {
    if (!isRecord(value)) throw new Unwritable("a map that is not an object");
    const pairs = Object.entries(value).map(
      ([key, entry]) => `${cassandraValue(key, type.args[0], scalar)}: ${cassandraValue(entry, type.args[1], scalar)}`,
    );
    return `{${pairs.join(", ")}}`;
  }
  if (name === "tuple" && type.args.length > 0) {
    if (!Array.isArray(value) || value.length !== type.args.length) {
      throw new Unwritable("a tuple that does not have its declared length");
    }
    return `(${value.map((element, index) => cassandraValue(element, type.args[index], scalar)).join(", ")})`;
  }
  // CQL's float constants include the bare words `NaN`, `Infinity` and `-Infinity`.
  const word = name === "float" || name === "double" ? floatWord(value) : undefined;
  if (word !== undefined) return word;
  if (CQL_BARE_NUMBER.test(name)) return bareNumber(value) ?? scalar(value);
  if (CQL_UUID_TYPE.test(name) && typeof value === "string" && UUID_TEXT.test(value)) return value;
  if (name === "duration" && typeof value === "string" && CQL_DURATION.test(value)) return value;
  if (isRecord(value)) {
    const fields = Object.entries(value).map(([field, entry]) => `${identifierDoubleQuoted(field)}: ${scalar(entry)}`);
    return `{${fields.join(", ")}}`;
  }
  return scalar(value);
}

/**
 * Cassandra's typed literal: every declared cell in CQL's own literal for its declared type (a uuid and a bigint bare,
 * a `list<int>` as `[1, 2]`, a `set<text>` as `{'a', 'b'}`, a `map<text, int>` as `{'k': 1}`, a tuple as `(1, 'x')`, a
 * duration as `1h30m`, a double NaN as `NaN`), and a collection or tuple of the wrong shape as a skipped row; null for a
 * cell with no declared type.
 *
 * Measured on Cassandra 5.0.9: a collection, a UDT, a tuple, a `bigint`, a `varint` and a `decimal` written as quoted
 * JSON or quoted text are `Invalid STRING constant`; the CQL collection, tuple and UDT literals, and the bare number,
 * uuid and duration, replay.
 */
export const cassandraLiteral: TypedLiteralFunction = (value, declared, scalar): TypedLiteralAnswer => {
  if (declared === null) return null;
  try {
    return cassandraValue(value, declared, scalar);
  } catch (thrown) {
    if (thrown instanceof Unwritable) return { unwritable: thrown.sentence };
    throw thrown;
  }
};

/** The CQL types that stand inside a collection as they are; every other one must be frozen. */
const CQL_NATIVE =
  /^(ascii|bigint|blob|boolean|counter|date|decimal|double|duration|float|inet|int|smallint|text|time|timestamp|timeuuid|tinyint|uuid|varchar|varint|\d+)$/i;

/**
 * A CQL type with every collection, tuple and UDT nested inside a collection written as `frozen<...>`, which is the only
 * form CQL accepts there. A type already frozen, and the top level itself, are left as they are.
 */
function cqlFrozenNested(declared: string, nested = false): string {
  const text = declared.trim();
  const type = parseCqlType(text);
  const name = type.name.toLowerCase();
  if (name === "frozen" || (type.args.length === 0 && CQL_NATIVE.test(text))) return text;
  const spelled =
    type.args.length === 0 ? text : `${type.name}<${type.args.map((arg) => cqlFrozenNested(arg, true)).join(", ")}>`;
  return nested ? `frozen<${spelled}>` : spelled;
}

/**
 * The CREATE TABLE's declared type with every nested collection, tuple and UDT frozen (`map<text, list<int>>` as
 * `map<text, frozen<list<int>>>`), where that changes the type; null where it does not, which leaves the type to
 * Studio's bare-name completion. It reads no sample.
 */
export const cassandraFrozenDeclaration: DeclareFromSampleFunction = (declared) => {
  const frozen = cqlFrozenNested(declared);
  return frozen === declared.trim() ? null : frozen;
};

/**
 * The key a CREATE TABLE from a result export takes: the first column, as a placeholder, under the note the manifest's
 * `createTableKey.note` states. Measured on 5.0.9, a CQL `CREATE TABLE` with a column list and no key is `InvalidRequest
 * ... No PRIMARY KEY specifed for table (exactly one required)`, so the plain column list every other dialect gets cannot
 * run at all. A result set does not know which column is the real key, so the first one is chosen: wrong often enough
 * to be dangerous, but a wrong key that replays beats a file that fails to parse.
 */
export const cassandraCreateTableKeyClause: CreateTableKeyClauseFunction = (quoted) => `PRIMARY KEY (${quoted[0]})`;
