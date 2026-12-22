/**
 * Studio's test data generator: the rules that pick a generator for a column from its name and its type
 * (`inferFakerType`), the generators themselves (`FAKE`), and the distinct value of a column under a unique constraint
 * (`uniqueValue`). The test data dialog writes an SQL INSERT with them in the browser
 * (src/components/TestDataGenerator.tsx), and Studio's server hands them to a provider package that writes Generate Test
 * Data's whole request itself, as its value writer (`testDataValueWriter`, the SDK's `TestDataValueWriter`), so the
 * values of both are picked by one set of rules. Engine-neutral, with no React, safe in the browser and on the server.
 */
import type { DialectRequestColumn, TestDataValueWriter } from "@libredb/provider-sdk/calls";

/**
 * How the test data dialog asks for the request a provider package writes for Generate Test Data, where the engine's
 * dialect row names that function (`requestFunctions.insert`): the package's code never runs in the browser, so the
 * shell asks a server, with the object's path, its columns as names and types, the number of rows and the names of the
 * columns under a unique constraint. Answers the request's text, or rejects with a sentence the dialog draws in its
 * place.
 */
export type TestDataRequestWriter = (
  path: readonly string[],
  columns: readonly DialectRequestColumn[],
  request: { readonly rows: number; readonly unique: readonly string[] },
) => Promise<string>;

/**
 * The name generators each type family accepts besides its own (#3748): a name picks the generator only where its
 * values are of the column type's kind, so `price_cents INTEGER` is written integers rather than the price generator's
 * `701.28`, and `phone BIGINT` a number rather than `+1-555-…`. A family with an empty set accepts no name generator,
 * and one absent here, free text, accepts every one.
 */
const FAMILY_ACCEPTS: Readonly<Record<string, ReadonlySet<string>>> = {
  boolean: new Set(),
  integer: new Set(["age", "zipCode"]),
  decimal: new Set(["price", "age", "zipCode"]),
  date: new Set(),
  datetime: new Set(),
  uuid: new Set(),
  json: new Set(),
  ip: new Set(),
  ipv6: new Set(),
};

/**
 * The generator a column's name picks, or null where no name rule matches: the column's type, not its name, then picks
 * one (`inferFakerType`).
 */
function nameGenerator(name: string): { generator: string; example: string } | null {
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
  return null;
}

/** A type wrapped in one that says only whether it holds null or how it is stored. */
const WRAPPED_TYPE = /^(?:nullable|lowcardinality)\(([\s\S]*)\)$/;

/** An enumeration's declaration, whose parentheses hold its values and no type. */
const ENUMERATION = /^(enum\d*|set)\([\s\S]*\)$/;

/**
 * The type as the family rules read it: lowercased, out of a wrapper (`WRAPPED_TYPE`), and an enumeration without its
 * values, so `enum('int','point')` is an `enum` and not a number.
 */
function readType(declared: string): string {
  let type = declared.toLowerCase().trim();
  let wrapped = WRAPPED_TYPE.exec(type);
  while (wrapped !== null) {
    type = wrapped[1];
    wrapped = WRAPPED_TYPE.exec(type);
  }
  return type.replace(ENUMERATION, "$1");
}

/** The answer for a column whose type Studio generates no value of: the INSERT leaves it out. */
const NO_GENERATOR = { generator: "none", example: "no generated value" };

/**
 * The types Studio generates no value of (#3825): it has none that every engine takes for a point, an interval, a
 * range, an array, a MAC address or a bit string. Each is matched by its whole name, because a type of the user's own
 * can hold the same word (`point_count` over an integer, `price_range` over text) and takes a generated value.
 */
const NO_GENERATOR_TYPE = new RegExp(
  `^(?:${[
    // Types an extension or a system schema adds, which a catalog may report under that schema
    "(?:.+\\.)?(?:(?:st_|sdo_)?geom(?:etry|collection|etrycollection)|geography|vector|halfvec|sparsevec)",
    "(?:.+\\.)?st_(?:multi)?(?:point|linestring|polygon)",
    // Geometric
    "(?:multi)?(?:point|linestring|polygon)|line|lseg|box|path|circle",
    // Spans of time, with the units that may follow
    "interval(?: .*)?",
    // Ranges
    "(?:int[48]|num|ts|tstz|date)(?:multi)?range",
    // An array reported without its element type, MAC addresses, and bit strings
    "array|macaddr8?|bit(?: varying)?",
  ].join("|")})(?:\\(.*\\))?$`,
);

/** A type built of members, which its declaration lists: `integer[]`, `array<int>`, `row(a integer)`. */
const MEMBERS = /\[\d*\]|<|^(?:row|tuple|nested|union)\(/;

/**
 * The types built of members that take the generated `{}`: a map and a struct in parentheses, and an array of a JSON
 * type or of a domain named after one. An engine that writes an array in braces reads `{}` as an empty one; an engine
 * that writes it in brackets refuses it, as it did before #3825.
 */
const EMPTY_BRACES = /^(?:map|struct)\([\s\S]*\)$|json[^()[\]]*\[\]$/;

/** A decimal type's word that holds none of the names `typeGenerator` finds inside a longer one. */
const DECIMAL_WORD = /^(?:real|dec|(?:small)?money)$/;

/**
 * The generator a column's type family picks: the kind of value the column holds, `none` where Studio generates no value
 * of that kind, and free text where the type is of no family known here.
 */
function typeGenerator(declared: string): { generator: string; example: string } {
  const type = readType(declared);
  if (EMPTY_BRACES.test(type)) return { generator: "json", example: "{}" };
  if (MEMBERS.test(type) || NO_GENERATOR_TYPE.test(type)) return NO_GENERATOR;
  if (type.includes("bool")) return { generator: "boolean", example: "true" };
  // Anywhere in the name: a domain or a free declaration such as `positive_int` or `LONGINT` is an integer too.
  if (type.includes("int")) return { generator: "integer", example: "42" };
  if (
    type.includes("float") ||
    type.includes("double") ||
    type.includes("decimal") ||
    type.includes("numeric") ||
    type.split(/[^a-z0-9_]+/).some((word) => DECIMAL_WORD.test(word))
  )
    return { generator: "decimal", example: "3.14" };
  // A one-word numeric family (#1400). `NUMBER(10,2)` reaches here as its `baseType`, `NUMBER`,
  // so precision and scale are not in view. An integer avoids a fraction that a scale of 0 would
  // round away, but it is not bounded by the precision: the generator draws up to 9999, which a
  // narrow column such as `NUMBER(1)` or `NUMBER(5,2)` refuses as out of range. Without this arm
  // the column got `Sample text`.
  if (type.startsWith("number")) return { generator: "integer", example: "42" };
  if (type.includes("date") && !type.includes("time")) return { generator: "date", example: "2024-03-15" };
  if (type.includes("time")) return { generator: "datetime", example: "2024-03-15 14:30:00" };
  if (type.includes("uuid") || type === "uniqueidentifier")
    return { generator: "uuid", example: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" };
  if (type.includes("json")) return { generator: "json", example: "{}" };
  if (/^(?:inet4?|cidr|ipv4)$/.test(type)) return { generator: "ip", example: "192.168.1.1" };
  // The IPv4 address in its IPv6 form, because an engine may refuse the plain one here (MariaDB before 11.3 does).
  if (type === "inet6") return { generator: "ipv6", example: "::ffff:192.168.1.1" };
  return { generator: "text", example: "Lorem ipsum" };
}

/** Whether a value of the type is a number, which a statement writes unquoted. */
export function writesUnquotedNumber(type: string): boolean {
  const { generator } = typeGenerator(type);
  return generator === "integer" || generator === "decimal";
}

export function inferFakerType(colName: string, colType: string): { generator: string; example: string } {
  const name = colName.toLowerCase();
  const byName = nameGenerator(name);
  const byType = typeGenerator(colType);
  // No name gives a type a generator it has none of, a key's name included.
  if (byType === NO_GENERATOR) return byType;

  // A name generator where the type's family accepts its values (#3748).
  if (byName !== null && (FAMILY_ACCEPTS[byType.generator]?.has(byName.generator) ?? true)) return byName;

  // An auto-increment key by its type or its name, and otherwise the type's family.
  if (colType.toLowerCase().includes("serial") || name === "id" || name.endsWith("_id"))
    return { generator: "autoIncrement", example: "1" };
  return byType;
}

/** The generators whose text is a number. */
const NUMERIC_GENERATORS: ReadonlySet<string> = new Set(["price", "age", "integer", "decimal", "zipCode"]);

/**
 * The generators whose column is left out of the INSERT: the engine fills in an auto-increment key,
 * a foreign key needs a value that exists in the table it points at, which the generator cannot
 * know (#1400), and a type with no generator (`none`) has no value to write (#3825).
 */
export const LEFT_OUT_GENERATORS: ReadonlySet<string> = new Set(["autoIncrement", "foreignKey", "none"]);

export const FOREIGN_KEY_FAKER = { generator: "foreignKey", example: "an existing id" };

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
  "ipv6",
  "color",
  "phone",
  "hash",
  "json",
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
export function uniqueValue(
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
export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Lightweight fake data generators, by generator name. */
export const FAKE = {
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
  ipv6: () => `::ffff:${FAKE.ip()}`,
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

/** The generator the value writer answers in place of one whose column an INSERT leaves out: free text. */
const LEFT_OUT_ANSWER = "text";

/**
 * Studio's value writer for one Generate Test Data request a provider package writes (the SDK's `TestDataValueWriter`):
 * the text `FAKE` writes for the generator `inferFakerType` picks from the name and the type it is handed, free text in
 * place of a generator whose column an INSERT leaves out, since the package decides what it leaves out. A column of
 * `unique` gets `uniqueValue`'s distinct value, kept by the column it is handed under one run token per writer, so a
 * second writer, a Regenerate, writes no value the first wrote.
 */
export function testDataValueWriter(unique: ReadonlySet<string>): TestDataValueWriter {
  const token = randomHex(3);
  const taken = new Map<string, Set<string>>();
  return (column, name, type, row) => {
    const picked = inferFakerType(name, type).generator;
    const generator = LEFT_OUT_GENERATORS.has(picked) ? LEFT_OUT_ANSWER : picked;
    const next = (): string => FAKE[generator as keyof typeof FAKE](row);
    return unique.has(column) ? String(uniqueValue(column, generator, next, row, token, taken)) : next();
  };
}
