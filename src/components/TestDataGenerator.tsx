"use client";

import React, { useEffect, useState, useMemo } from "react";
import { WandSparkles, X, Play, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/copy-button";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { sqlWritingOf } from "@/lib/db/sql-writing";
import { connectionEngineRefusal, servedEngine } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { unavailableConnectionNotice } from "@/lib/connection-availability";
import type { ProviderCapabilities } from "@/lib/db/types";
import { objectPathLabel, pathKey } from "@/lib/db/object-path";
import { quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
import { requestFunctionNamed } from "@/lib/db/query-generators";

/**
 * The request Generate Test Data's documents are added to, written on a server by the engine's provider package (its
 * dialect row's `requestFunctions.insert`) for the object at `path` and its columns, each a name and a type alone.
 * Rejects with a sentence the user reads where it was refused.
 */
export type TestDataRequestWriter = (
  path: readonly string[],
  columns: readonly { readonly name: string; readonly type: string }[],
) => Promise<string>;

/**
 * The sentence the dialog draws in place of the request where the engine's provider package writes Generate Test Data's
 * request on a server and the shell handed no way to ask for it.
 */
export const TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE =
  "Studio cannot ask for this engine's test data request here: its provider package writes it on Studio's server, and this page offers no way to ask for it.";

/**
 * The sentence the dialog draws where the request the engine's provider package wrote is not a JSON object the
 * generated documents can be added to: one holding no `documents` member of its own.
 */
export const TEST_DATA_REQUEST_UNREADABLE_SENTENCE =
  "Studio cannot add test data to the request this engine's provider package wrote: it is not a JSON object that leaves its documents to Studio.";

export interface TestDataGeneratorProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * The object's ADDRESS, one element per segment (#789, Task 35). The generated INSERT is
   * a statement this modal can RUN, so the target it names has to be the object the operator
   * clicked: a bare label addressed whichever `customers` the connection defaulted to.
   */
  tablePath: readonly string[];
  tableSchema: DetailedObject | null;
  /**
   * The type id of the connection the rows are written for, as a plain string because this dialog is published.
   * A value that is not exactly the id of an engine the page's catalog serves, the empty string and `null` included, is
   * refused by name (FND-1), and an id only refused packages name with the server's sentence that the engine is
   * unavailable: the dialog draws the Connection unavailable notice in place of the statement and offers neither Copy
   * nor Execute.
   * Omitted beside `capabilities`, it is refused the same way, with a sentence that says the call needs the
   * connection's type; omitted with no `capabilities` either, the statement is written as with no connection open.
   */
  databaseType?: string;
  /**
   * The connected provider's declaration, handed with its `databaseType`. It replaced a bare `queryLanguage` string
   * because the statement now needs the dialect's QUOTING as well as its language: the language and a declared
   * `identifierQuoting` come from this declaration, and an SQL engine's own quoting from the catalog entry of the engine
   * `databaseType` names.
   */
  capabilities?: ProviderCapabilities;
  /**
   * How the dialog asks for the request a JSON engine's provider package writes for Generate Test Data, where its
   * dialect row names that function (`requestFunctions.insert`): the package's code never runs in the browser, so the
   * shell asks a server. The dialog adds the documents it generates to the answer as its last member, `documents`.
   * Asked once per opening and object; omitted, such an engine is drawn the reason in place of the request and offered
   * neither Copy nor Execute. Not read for any other engine.
   */
  writeInsertRequest?: TestDataRequestWriter;
  onExecuteQuery: (query: string) => void;
}

function inferFakerType(colName: string, colType: string): { generator: string; example: string } {
  const name = colName.toLowerCase();
  const type = colType.toLowerCase();

  // Name-based inference
  if (name.includes("email")) return { generator: "email", example: "user@example.com" };
  if (name.includes("phone") || name.includes("mobile") || name.includes("tel"))
    return { generator: "phone", example: "+1-555-0123" };
  if (name === "first_name" || name === "firstname") return { generator: "firstName", example: "John" };
  if (name === "last_name" || name === "lastname" || name === "surname")
    return { generator: "lastName", example: "Doe" };
  if (name === "name" || name === "full_name" || name === "fullname")
    return { generator: "fullName", example: "John Doe" };
  if (name.includes("address") || name.includes("street")) return { generator: "address", example: "123 Main St" };
  if (name.includes("city")) return { generator: "city", example: "New York" };
  if (name.includes("country")) return { generator: "country", example: "United States" };
  if (name.includes("zip") || name.includes("postal")) return { generator: "zipCode", example: "10001" };
  if (name.includes("state") || name.includes("province")) return { generator: "state", example: "California" };
  if (name.includes("url") || name.includes("website") || name.includes("link"))
    return { generator: "url", example: "https://example.com" };
  if (name.includes("company") || name.includes("organization") || name.includes("org"))
    return { generator: "company", example: "Acme Corp" };
  if (name.includes("title") || name.includes("subject"))
    return { generator: "sentence", example: "A brief title here" };
  if (
    name.includes("description") ||
    name.includes("bio") ||
    name.includes("about") ||
    name.includes("content") ||
    name.includes("body")
  )
    return { generator: "paragraph", example: "Lorem ipsum dolor sit amet..." };
  if (name.includes("avatar") || name.includes("image") || name.includes("photo") || name.includes("picture"))
    return { generator: "imageUrl", example: "https://picsum.photos/200" };
  if (name.includes("color") || name.includes("colour")) return { generator: "color", example: "#3b82f6" };
  if (name.includes("ip")) return { generator: "ip", example: "192.168.1.1" };
  if (name.includes("username") || name === "login") return { generator: "username", example: "johndoe42" };
  if (name.includes("password") || name.includes("hash") || name.includes("token") || name.includes("secret"))
    return { generator: "hash", example: "a1b2c3d4e5f6..." };
  if (
    name.includes("price") ||
    name.includes("amount") ||
    name.includes("cost") ||
    name.includes("total") ||
    name.includes("salary")
  )
    return { generator: "price", example: "99.99" };
  if (name.includes("age")) return { generator: "age", example: "28" };
  if (name.includes("status")) return { generator: "status", example: "active" };
  if (name.includes("gender") || name.includes("sex")) return { generator: "gender", example: "male" };

  // Type-based inference
  if (type.includes("serial") || name === "id" || name.endsWith("_id"))
    return { generator: "autoIncrement", example: "1" };
  if (type.includes("bool")) return { generator: "boolean", example: "true" };
  if (type.includes("int")) return { generator: "integer", example: "42" };
  if (type.includes("float") || type.includes("double") || type.includes("decimal") || type.includes("numeric"))
    return { generator: "decimal", example: "3.14" };
  // A one-word numeric family (#1400). `NUMBER(10,2)` reaches here as its `baseType`, `NUMBER`,
  // so precision and scale are not in view. An integer avoids a fraction that a scale of 0 would
  // round away, but it is not bounded by the precision: the generator draws up to 9999, which a
  // narrow column such as `NUMBER(1)` or `NUMBER(5,2)` refuses as out of range. Without this arm
  // the column got `Sample text`.
  if (type.startsWith("number")) return { generator: "integer", example: "42" };
  if (type.includes("date") && !type.includes("time")) return { generator: "date", example: "2024-03-15" };
  if (type.includes("time")) return { generator: "datetime", example: "2024-03-15 14:30:00" };
  if (type.includes("uuid")) return { generator: "uuid", example: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" };
  if (type.includes("json")) return { generator: "json", example: "{}" };

  return { generator: "text", example: "Lorem ipsum" };
}

/** The generators whose text is a number, so a numeric document field can keep what its name picked. */
const NUMERIC_GENERATORS: ReadonlySet<string> = new Set(["price", "age", "integer", "decimal", "zipCode"]);

/**
 * The generators whose column is left out of the INSERT: the engine fills in an auto-increment key,
 * and a foreign key needs a value that exists in the table it points at, which the generator cannot
 * know (#1400).
 */
const LEFT_OUT_GENERATORS: ReadonlySet<string> = new Set(["autoIncrement", "foreignKey"]);

const FOREIGN_KEY_FAKER = { generator: "foreignKey", example: "an existing id" };

/**
 * The generators whose value has a FORMAT a suffix would break: numbers, booleans, dates, UUIDs, IP
 * addresses, colours, phone numbers and hashes. Every other generator writes free text, so a suffix
 * keeps it valid.
 */
const FORMAT_BOUND_GENERATORS: ReadonlySet<string> = new Set([
  ...NUMERIC_GENERATORS,
  "autoIncrement",
  "foreignKey",
  "boolean",
  "date",
  "datetime",
  "uuid",
  "ip",
  "color",
  "phone",
  "hash",
  "json",
  "object",
  "array",
  "null",
  "objectId",
]);

/** How many draws a unique column's value gets before the generator is taken to have run out. */
const MAX_DISTINCT_DRAWS = 20;

/**
 * The value of a column under a unique constraint (#1400), distinct from the other rows of the same
 * run. A free-text value gets a suffix: `token` is fixed for one generation and new for the next, so
 * it is also distinct from any earlier run, and the row index keeps the rows of one run apart where
 * the generator picks from a short list. A generator with a format of its own (see
 * {@link FORMAT_BOUND_GENERATORS}) cannot take a suffix, so it is drawn again, up to
 * {@link MAX_DISTINCT_DRAWS} times, until the column has not used the value in this run. That makes
 * it distinct within a run only where the generator has enough values: a boolean has two, so its
 * later rows still repeat. `taken` holds what each column has used so far in the run.
 */
function uniqueValue(
  column: string,
  generator: string,
  next: () => unknown,
  index: number,
  token: string,
  taken: Map<string, Set<string>>,
): unknown {
  let used = taken.get(column);
  if (used === undefined) {
    used = new Set();
    taken.set(column, used);
  }
  let value = next();
  if (typeof value === "string" && !FORMAT_BOUND_GENERATORS.has(generator)) {
    if (generator === "email") {
      const at = value.indexOf("@");
      return `${value.slice(0, at)}.${token}${value.slice(at)}`;
    }
    return `${value}-${token}-${index + 1}`;
  }
  for (let draw = 1; draw < MAX_DISTINCT_DRAWS && used.has(JSON.stringify(value)); draw++) value = next();
  used.add(JSON.stringify(value));
  return value;
}

/**
 * Random hex from `crypto.getRandomValues`, which every browser exposes on plain HTTP too. The
 * values are fake, but the run token ends up in unique identifiers, and CodeQL reads `Math.random`
 * behind an identifier as a weak secret (js/insecure-randomness).
 */
function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomUuidV4(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The type a document field is written as. A provider reports a field seen with several types as `mixed(a|b)`; the
 * first that is a value wins, and one seen only as null or absent is null.
 */
function documentFieldType(declared: string): string {
  const type = declared.toLowerCase();
  const mixed = /^mixed\((.*)\)$/.exec(type);
  if (mixed === null) return type;
  return mixed[1].split("|").find((member) => member !== "null" && member !== "undefined") ?? "null";
}

/**
 * The generator for one field of a JSON document (#1468), where a dot in the name is a document path. Name rules read
 * the LEAF, so `address.city` is a city rather than a street address because an ancestor is called `address`, and the
 * type the provider inferred decides the JSON type of the value. Only `_id` is left to the server: it is the one field
 * the engine fills in.
 */
function inferDocumentFakerType(path: string, declared: string): { generator: string; example: string } {
  if (path === "_id") return { generator: "autoIncrement", example: "ObjectId" };
  const type = documentFieldType(declared);
  const leaf = path.slice(path.lastIndexOf(".") + 1);
  const byName = inferFakerType(leaf, type);
  const picked = byName.generator === "autoIncrement" ? { generator: "text", example: "Lorem ipsum" } : byName;
  switch (type) {
    case "object":
      return { generator: "object", example: "{}" };
    case "array":
      return { generator: "array", example: "[]" };
    case "null":
    case "undefined":
      return { generator: "null", example: "null" };
    case "boolean":
      return { generator: "boolean", example: "true" };
    case "date":
      return { generator: "datetime", example: '{"$date": "2024-03-15T14:30:00.000Z"}' };
    case "objectid":
      return { generator: "objectId", example: '{"$oid": "65f1a2b3c4d5e6f708192a3b"}' };
    case "uuid":
      return { generator: "uuid", example: '{"$uuid": "a1b2c3d4-e5f6-4890-abcd-ef1234567890"}' };
    case "number":
    case "int":
    case "long":
    case "double":
    case "decimal":
      if (NUMERIC_GENERATORS.has(picked.generator)) return picked;
      return type === "double" || type === "decimal"
        ? { generator: "decimal", example: "3.14" }
        : { generator: "integer", example: "42" };
    default:
      return picked;
  }
}

/**
 * One generated value for a document field, in the JSON type its inferred type names. The request is read as Extended
 * JSON, so a date, an ObjectId, a UUID, a 64-bit integer and a Decimal128 are written as their `$date`, `$oid`,
 * `$uuid`, `$numberLong` and `$numberDecimal` wrappers and reach the server as those types rather than as strings.
 */
function documentFieldValue(generator: string, declared: string, index: number): unknown {
  const type = documentFieldType(declared);
  switch (generator) {
    case "object":
      return {};
    case "array":
      return [];
    case "null":
      return null;
    case "boolean":
      return Math.random() > 0.5;
    case "objectId":
      return { $oid: randomHex(12) };
    case "uuid":
      return { $uuid: randomUuidV4() };
  }
  // A date. Any other field whose name picked the datetime generator, such as a Timestamp, keeps the text it had: a
  // `$date` would change its type.
  if (type === "date") return { $date: new Date(Date.now() - Math.random() * 365 * 86400000).toISOString() };
  const text = FAKE[generator as keyof typeof FAKE](index);
  if (type === "long") return { $numberLong: String(Math.trunc(Number(text))) };
  if (type === "decimal") return { $numberDecimal: text };
  if (NUMERIC_GENERATORS.has(generator) && (type === "number" || type === "int" || type === "double"))
    return Number(text);
  return text;
}

/** Writes `value` at the dotted `path` of `doc`, each ancestor an object of its own, `__proto__` a field like any other. */
function setNestedValue(doc: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = doc;
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index];
    if (!Object.hasOwn(current, part) || typeof current[part] !== "object" || current[part] === null) {
      current[part] = Object.create(null) as Record<string, unknown>;
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * The request `text` a provider package wrote for Generate Test Data, read as the JSON object the documents are added
 * to, or null where it is no such object: not JSON, not a plain object, or one holding a `documents` member already.
 */
function insertEnvelopeOf(text: string): Readonly<Record<string, unknown>> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  return Object.hasOwn(parsed, "documents") ? null : (parsed as Record<string, unknown>);
}

// Lightweight fake data generators
const FAKE = {
  autoIncrement: (i: number) => String(i + 1),
  email: (i: number) => `user${i + 1}@example.com`,
  phone: () => `+1-555-${String(Math.floor(Math.random() * 9000) + 1000)}`,
  firstName: () =>
    ["John", "Jane", "Alice", "Bob", "Charlie", "Diana", "Eve", "Frank", "Grace", "Henry"][
      Math.floor(Math.random() * 10)
    ],
  lastName: () =>
    ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Wilson", "Taylor"][
      Math.floor(Math.random() * 10)
    ],
  fullName: () => `${FAKE.firstName()} ${FAKE.lastName()}`,
  address: (i: number) =>
    `${(i + 1) * 100} ${["Main", "Oak", "Pine", "Elm", "Maple"][Math.floor(Math.random() * 5)]} St`,
  city: () =>
    ["New York", "Los Angeles", "Chicago", "Houston", "Phoenix", "London", "Paris", "Berlin", "Tokyo", "Sydney"][
      Math.floor(Math.random() * 10)
    ],
  country: () =>
    ["United States", "United Kingdom", "Canada", "Germany", "France", "Japan", "Australia", "Brazil"][
      Math.floor(Math.random() * 8)
    ],
  zipCode: () => String(Math.floor(Math.random() * 90000) + 10000),
  state: () =>
    ["California", "New York", "Texas", "Florida", "Illinois", "Pennsylvania", "Ohio", "Georgia"][
      Math.floor(Math.random() * 8)
    ],
  url: (i: number) => `https://example.com/page/${i + 1}`,
  company: () =>
    ["Acme Corp", "TechStart", "GlobalSync", "NovaTech", "DataFlow", "CloudPeak", "ByteWise", "NetSphere"][
      Math.floor(Math.random() * 8)
    ],
  sentence: () =>
    ["Quick update needed", "New feature request", "Bug fix applied", "Performance review", "System maintenance"][
      Math.floor(Math.random() * 5)
    ],
  paragraph: () =>
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore.",
  imageUrl: (i: number) => `https://picsum.photos/200?id=${i}`,
  color: () =>
    "#" +
    Math.floor(Math.random() * 16777215)
      .toString(16)
      .padStart(6, "0"),
  ip: () =>
    `${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
  username: (i: number) => `user_${String.fromCharCode(97 + (i % 26))}${Math.floor(Math.random() * 100)}`,
  hash: () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(""),
  price: () => (Math.random() * 999 + 0.01).toFixed(2),
  age: () => String(Math.floor(Math.random() * 60) + 18),
  status: () => ["active", "inactive", "pending", "archived"][Math.floor(Math.random() * 4)],
  gender: () => ["male", "female", "non-binary"][Math.floor(Math.random() * 3)],
  boolean: () => (Math.random() > 0.5 ? "true" : "false"),
  integer: () => String(Math.floor(Math.random() * 10000)),
  decimal: () => (Math.random() * 1000).toFixed(2),
  date: () => {
    const d = new Date(Date.now() - Math.random() * 365 * 86400000);
    return d.toISOString().split("T")[0];
  },
  datetime: () => {
    const d = new Date(Date.now() - Math.random() * 365 * 86400000);
    return d.toISOString().replace("T", " ").substring(0, 19);
  },
  uuid: () =>
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    }),
  json: () => "{}",
  text: () =>
    ["Sample text", "Test data", "Example value", "Test content", "Placeholder"][Math.floor(Math.random() * 5)],
};

/**
 * Whether the connected engine's statements are documents of a JSON language: the dialog's one read of the
 * declared language, for the document insert (refused without a package-written request) and the document paths.
 */
function writesDocuments(capabilities: ProviderCapabilities | undefined): boolean {
  if (capabilities?.queryLanguage === "json") {
    return true;
  }
  return false;
}

export function TestDataGenerator({
  isOpen,
  onClose,
  tablePath,
  tableSchema,
  databaseType,
  capabilities,
  writeInsertRequest,
  onExecuteQuery,
}: TestDataGeneratorProps) {
  const queryLanguage = capabilities?.queryLanguage;
  const documentLanguage = writesDocuments(capabilities);
  const tableName = objectPathLabel(tablePath);
  // The comparable spelling of the address, for the memo's dependency list: an array prop is
  // a new identity on every render and would defeat the memo.
  const tablePathKey = pathKey(tablePath);
  // The declaration's content, for the same list: the statement holds random values, so a host that builds an
  // equal declaration in a new object on each render would otherwise regenerate every row. Keyed on its JSON, as
  // `CreateTableModal` keys its draft on the spec's JSON: a declaration arrives as JSON.
  const capabilitiesKey = capabilities === undefined ? undefined : JSON.stringify(capabilities);
  const [rowCount, setRowCount] = useState(10);
  const [refreshKey, setRefreshKey] = useState(0);
  // Why `databaseType` is refused, or null for an engine the page's catalog serves and for no connection at all (FND-1):
  // capabilities without a type are refused too. The statement checks it before any writing rule is read, so a refused
  // value never reaches a per-engine table, and a declaration never reaches a generator without its engine.
  const engineCatalog = useEngineCatalog();
  const typeRefusal = connectionEngineRefusal(engineCatalog, databaseType, capabilities);
  // The served engine whose catalog entry the statement's names are quoted by; undefined for no connection.
  const engine =
    typeRefusal !== null || databaseType === undefined ? undefined : servedEngine(engineCatalog, databaseType);
  // This dialog takes no connection name, so the notice names "This connection".
  const typeNotice = typeRefusal === null ? null : unavailableConnectionNotice({}, typeRefusal.sentence);

  // A JSON engine whose provider package writes Generate Test Data's request on a server (its dialect row names an
  // insert function): the dialog asks the shell for it once per opening and object, and adds the documents to it.
  const writesInsertOnServer = engine !== undefined && documentLanguage && requestFunctionNamed(engine, "insert");
  const insertKey = `${databaseType ?? ""}\u0000${tablePathKey}`;
  const [insertAnswer, setInsertAnswer] = useState<{
    readonly key: string;
    readonly envelope?: Readonly<Record<string, unknown>>;
    readonly sentence?: string;
  } | null>(null);
  useEffect(() => {
    if (!isOpen || !writesInsertOnServer || writeInsertRequest === undefined) return undefined;
    let current = true;
    const columns = (tableSchema?.columns ?? []).map(({ name, type }) => ({ name, type }));
    writeInsertRequest(tablePath, columns).then(
      (text) => {
        if (!current) return;
        const envelope = insertEnvelopeOf(text);
        setInsertAnswer(
          envelope === null
            ? { key: insertKey, sentence: TEST_DATA_REQUEST_UNREADABLE_SENTENCE }
            : { key: insertKey, envelope },
        );
      },
      (error: unknown) => {
        if (!current) return;
        const sentence =
          error instanceof Error && error.message !== "" ? error.message : TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE;
        setInsertAnswer({ key: insertKey, sentence });
      },
    );
    return () => {
      current = false;
    };
    // `tablePath` is read through its key, and the columns through `tableSchema`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, writesInsertOnServer, writeInsertRequest, insertKey, tableSchema]);
  // The answer for this opening's object, or undefined while it is asked for.
  const answered = insertAnswer?.key === insertKey ? insertAnswer : undefined;
  const insertSentence = !writesInsertOnServer
    ? null
    : writeInsertRequest === undefined
      ? TEST_DATA_REQUEST_UNAVAILABLE_SENTENCE
      : (answered?.sentence ?? null);
  const insertEnvelope = writesInsertOnServer ? answered?.envelope : undefined;
  const refusalNotice =
    typeNotice ?? (insertSentence === null ? null : { title: "Test data unavailable", description: insertSentence });
  // Copy and Execute wait for a request to hand over.
  const awaitingRequest = writesInsertOnServer && refusalNotice === null && insertEnvelope === undefined;

  const columnConfigs = useMemo(() => {
    if (!tableSchema?.columns) return [];
    const foreignKeyColumns = new Set(tableSchema.foreignKeys?.map((fk) => fk.columnName));
    return tableSchema.columns.map((col) => {
      // The FAMILY where the provider reports one, and the declaration otherwise (#1033):
      // An engine may report `enum('int','text')` in `type`, and every test below is a
      // substring test, so the declaration alone types an ENUM of two words as a number.
      // A JSON language's dotted name is a document path, and a SQL column's dot is part of
      // its name, so only the JSON arm reads the leaf (#1468).
      const inferred = documentLanguage
        ? inferDocumentFakerType(col.name, col.baseType ?? col.type)
        : inferFakerType(col.name, col.baseType ?? col.type);
      // A foreign key is decided by the catalog, not by its name: `dept_id` and `manager` are both
      // references, and `manager` would otherwise be generated as an age (#1400).
      return { ...col, faker: foreignKeyColumns.has(col.name) ? FOREIGN_KEY_FAKER : inferred };
    });
  }, [tableSchema, documentLanguage]);

  const foreignKeyNames = columnConfigs.filter((c) => c.faker.generator === "foreignKey").map((c) => c.name);

  const generatedQuery = useMemo(() => {
    if (typeRefusal !== null || !tableSchema?.columns || columnConfigs.length === 0) return "";
    // Every value and request is written under the engine's SQL writing from its catalog entry, Studio's no-connection
    // writing with no connection; an entry that states none gets no statement at all.
    const writing = sqlWritingOf(engine);
    if (writing === null) throw new Error("Cannot generate test data: this engine's provider states no SQL writing.");

    // Filter out the columns the engine or the user fills in
    const cols = columnConfigs.filter((c) => !LEFT_OUT_GENERATORS.has(c.faker.generator));

    // The columns under a unique constraint: the primary key and every column of a unique index.
    const uniqueColumns = new Set([
      ...cols.filter((c) => c.isPrimary).map((c) => c.name),
      ...(Array.isArray(tableSchema.indexes)
        ? tableSchema.indexes.filter((index) => index.unique).flatMap((index) => index.columns)
        : []),
    ]);
    // One token per generation, so Regenerate and the next opening give values no earlier run used.
    const runToken = uniqueColumns.size > 0 ? randomHex(3) : "";
    // What each unique column has already written in this run.
    const taken = new Map<string, Set<string>>();

    // Read through `capabilities`; `queryLanguage` is the same field and stays in the deps.
    if (writesDocuments(capabilities)) {
      // A JSON language's insert is a request of the engine's own, which no SQL writing row writes: its provider
      // package writes it on a server where its dialect row names an insert function, and no other is written.
      if (!writesInsertOnServer) {
        throw new Error(`Cannot generate test data: the ${databaseType} writing row declares no document insert.`);
      }
      if (insertEnvelope === undefined) return "";
      // The inferred schema contains parent paths alongside their dotted children.
      // Generate values for leaves and rebuild those paths as nested objects.
      const leafCols = cols.filter(
        (col) => !cols.some((other) => other.name !== col.name && other.name.startsWith(`${col.name}.`)),
      );
      const docs = Array.from({ length: rowCount }, (_, i) => {
        const doc = Object.create(null) as Record<string, unknown>;
        for (const col of leafCols) {
          const next = () => documentFieldValue(col.faker.generator, col.baseType ?? col.type, i);
          setNestedValue(
            doc,
            col.name,
            uniqueColumns.has(col.name) ? uniqueValue(col.name, col.faker.generator, next, i, runToken, taken) : next(),
          );
        }
        return doc;
      });
      // The package's request, its address and operation, with the documents as its last member: the address carries
      // the database as its own key, so the insert lands in the collection the tree drew (#843).
      return JSON.stringify({ ...insertEnvelope, documents: docs }, null, 2);
    }

    // SQL INSERT
    // A served engine here, or no type and no declaration: a refused value returned first, so no generator reads it.
    /*
      What the statement names. With a declaration it is the address quoted per segment, the
      same rule and the same function the query generators use, so a name containing a dot
      cannot become a qualifier. Without one - `provider-meta` has not answered yet - it is the
      dotted spelling, which is what `useTabManager` writes in the same position for the same
      reason: a qualified address is valid wherever the bare label is, and a bare label here
      would write rows into another container's table.
    */
    const target =
      capabilities === undefined ? objectPathLabel(tablePath) : quoteObjectPath(tablePath, engine, capabilities);
    // Quoted by the CONNECTED engine's rule, like the target above: a hardcoded `"`
    // made the two halves of one statement speak different dialects, and an engine that quotes
    // names otherwise reads `"email"` as a string literal rather than a column, so the INSERT did not parse.
    // The fallback is the old spelling, for a caller that has no declaration to read.
    const colNames = cols
      .map((c) => (capabilities === undefined ? `"${c.name}"` : quoteIdentifier(c.name, engine, capabilities)))
      .join(", ");
    const rows = Array.from({ length: rowCount }, (_, i) => {
      const values = cols.map((col) => {
        const gen = FAKE[col.faker.generator as keyof typeof FAKE];
        const next = (): string => (gen ? gen(i) : `value_${i}`);
        const val = uniqueColumns.has(col.name)
          ? String(uniqueValue(col.name, col.faker.generator, next, i, runToken, taken))
          : next();
        // Determine if value should be quoted. The generator is picked by column
        // NAME and this test reads the column TYPE, so the two can disagree —
        // `phone BIGINT` yields `+1-555-…`. The value itself decides, not the
        // type alone: a value written unquoted IS statement grammar, so one that
        // does not look like a number is quoted and the engine gets to object
        // (PR #304 review).
        const type = (col.baseType ?? col.type).toLowerCase();
        if (type.includes("bool") && /^(true|false)$/i.test(val)) return val;
        if (
          (type.includes("int") ||
            type.includes("float") ||
            type.includes("double") ||
            type.includes("decimal") ||
            type.includes("numeric") ||
            type.includes("real") ||
            type.startsWith("number")) &&
          /^-?\d+(\.\d+)?$/.test(val)
        )
          return val;
        // A date or a timestamp in the engine's own literal where its row states one
        // (#1400: one engine reads quoted ISO text through a session date format and refuses
        // it, and another reads a datetime's through the session's date order, so each
        // package states templates); every other engine writes the text as its literal.
        if (col.faker.generator === "date") return writing.temporalLiteral?.(val, "date") ?? writing.escapeLiteral(val);
        if (col.faker.generator === "datetime")
          return writing.temporalLiteral?.(val, "timestamp") ?? writing.escapeLiteral(val);
        // No generator can produce a quote or a backslash today, so the quoting
        // itself is shared rather than a fix: the next generator added inherits a
        // literal the connected engine reads as data (#290).
        return writing.escapeLiteral(val);
      });
      return `(${values.join(", ")})`;
    });

    // One statement per row where an INSERT takes a single row (#1410).
    if (capabilities?.supportsMultiRowInsert === false) {
      return rows.map((row) => `INSERT INTO ${target} (${colNames})\nVALUES\n  ${row};`).join("\n\n");
    }
    return `INSERT INTO ${target} (${colNames})\nVALUES\n  ${rows.join(",\n  ")};`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tableSchema,
    columnConfigs,
    rowCount,
    queryLanguage,
    capabilitiesKey,
    tablePathKey,
    databaseType,
    engine,
    refreshKey,
    typeRefusal,
    writesInsertOnServer,
    insertEnvelope,
  ]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-overlay border border-hairline-strong rounded-xl shadow-2xl w-full max-w-2xl mx-4 max-h-[85vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-hairline">
          <div className="flex items-center gap-2">
            <WandSparkles strokeWidth={1.5} className="w-3.5 h-3.5 text-hue-amber" />
            <span className="text-xs font-medium text-fg">Test Data Generator</span>
            <span className="text-xs text-fg-muted font-mono">{tableName}</span>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="p-1 rounded hover:bg-fill text-fg-muted"
          >
            <X strokeWidth={1.5} className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Controls */}
        <div className="px-5 py-3 border-b border-hairline bg-surface flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-xs text-fg-muted font-medium">Rows:</span>
            <div className="flex items-center gap-1">
              {[5, 10, 25, 50, 100].map((n) => (
                <button
                  key={n}
                  onClick={() => setRowCount(n)}
                  className={cn(
                    "px-2 py-0.5 rounded text-xs font-medium transition-colors",
                    rowCount === n
                      ? "bg-hue-amber-tint/20 text-hue-amber border border-hue-amber-tint/20"
                      : "text-fg-muted hover:text-fg-secondary hover:bg-fill",
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={() => setRefreshKey((k) => k + 1)}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-fg-muted hover:text-fg-secondary hover:bg-fill transition-colors"
            title="Regenerate random data"
          >
            <RefreshCw strokeWidth={1.5} className="w-3 h-3" /> Regenerate
          </button>
        </div>

        {/* Column mapping preview */}
        <div className="px-5 py-2 border-b border-hairline bg-surface">
          <div className="flex flex-wrap gap-1.5">
            {columnConfigs.map((col) => (
              <span
                key={col.name}
                className={cn(
                  "text-xs px-1.5 py-0.5 rounded font-mono",
                  LEFT_OUT_GENERATORS.has(col.faker.generator)
                    ? "bg-overlay text-fg-subtle line-through"
                    : "bg-hue-amber-tint/10 text-hue-amber/80",
                )}
                title={`${col.name} → ${col.faker.generator} (e.g., ${col.faker.example})`}
              >
                {col.name}: {col.faker.generator}
              </span>
            ))}
          </div>
          {foreignKeyNames.length > 0 && (
            <p className="mt-2 text-xs text-fg-subtle">
              Foreign key columns are left out of the INSERT ({foreignKeyNames.join(", ")}). Fill them with ids that
              exist in the table they reference if they are NOT NULL.
            </p>
          )}
        </div>

        {/* Preview */}
        <div className="flex-1 overflow-auto relative">
          {refusalNotice === null ? (
            <pre className="p-5 text-xs font-mono text-hue-blue-alt whitespace-pre-wrap leading-relaxed">
              {generatedQuery}
            </pre>
          ) : (
            <div className="p-5">
              <span className="text-xs font-medium text-warning">{refusalNotice.title}</span>
              <p data-testid="test-data-refusal" className="text-xs text-fg-tertiary mt-0.5 break-words">
                {refusalNotice.description}
              </p>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-hairline bg-surface">
          <p className="text-xs text-fg-subtle">
            {columnConfigs.filter((c) => !LEFT_OUT_GENERATORS.has(c.faker.generator)).length} columns • {rowCount} rows
          </p>
          <div className="flex items-center gap-2">
            {/*
              `CopyButton` rather than a local `copied` flag (B43): the flag flipped in the
              same statement that started the write, which reads "Copied!" over an empty
              clipboard wherever `navigator.clipboard` is absent — plain HTTP off loopback,
              which several distribution channels are. A refused type offers neither: there is no statement.
            */}
            {refusalNotice === null && !awaitingRequest && (
              <>
                <CopyButton
                  text={generatedQuery}
                  testId="test-data-copy"
                  className="gap-1.5 px-3 py-1.5 rounded-lg bg-fill text-xs font-medium hover:bg-fill-strong"
                />
                <button
                  onClick={() => {
                    onExecuteQuery(generatedQuery);
                    onClose();
                  }}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-warning-solid hover:bg-warning-solid-hover text-white text-xs font-medium transition-colors"
                >
                  <Play strokeWidth={1.5} className="w-3 h-3 fill-current" /> Execute
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
