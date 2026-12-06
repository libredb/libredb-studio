/**
 * What a tree click and Generate Command write for a LibreDB key grouping or key: the dialect's request functions the
 * manifest names (`editor.dialect.requestFunctions`), which Studio calls on its server with the object's path and its
 * columns as `{ name, type }` records. Ported from Studio's legacy LibreDB generator row
 * (src/lib/db/providers/embedded/libredb-generators.ts at 1689df5c3) and the shared pieces it read
 * (src/lib/db/query-generators/shared.ts at 1689df5c3: `objectSegment`, `commentName`, `prefixGroup`), its texts kept.
 *
 * LibreDB speaks its own command grammar (get, put, delete, prefix, range), not SQL and not MongoDB JSON. The tree click
 * lists everything under the group's prefix, and it runs what it writes. Generate Command writes an explanatory
 * cheatsheet, a use-case comment above each command and every command line a concrete, directly runnable example; the
 * console skips `#` comment and blank lines, so running the whole buffer runs its first real command.
 *
 * A text holds no character the SDK refuses in a request: a control character other than a line feed, a format
 * character, a line or paragraph separator. A comment names the object with each such character as a `\u` escape, and
 * a key holding one gets a note and no command line, since LibreDB has no command form that escapes it. The legacy row
 * wrote such a key raw, a line break excepted.
 */
import type { DialectRequestColumn, DialectRequestFunction } from "@libredb/provider-sdk/calls";

/** A character no request may hold as itself: a control character, a format character, a line or paragraph separator. */
const UNWRITABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/** The characters of `UNWRITABLE` that JSON's quoting leaves raw: every one but the C0 controls, which it escapes. */
const RAW_IN_JSON = /[\u007f-\u009f\p{Cf}\u2028\u2029]/gu;

/**
 * The object's own segment, which is the LAST one. An empty path is refused rather than rendered: it is a caller that
 * lost the address, and `get ` would spell it silently.
 */
function objectSegment(path: readonly string[]): string {
  const segment = path[path.length - 1];
  if (segment === undefined) throw new Error("Cannot generate a query: the object address has no segments.");
  return segment;
}

/**
 * A node name for a `#` comment line. A LibreDB key is an arbitrary string, so a name holding a line break would end the
 * header comment and turn its own remainder into the first runnable line of the cheatsheet. JSON quoting escapes CR, LF
 * and the quote character in one lossless step, and renders an ordinary name as the `"name"` the header writes; the
 * characters JSON leaves raw that no request may hold are written as their `\u` escapes, which JSON reads back as them.
 */
function commentName(name: string): string {
  return JSON.stringify(name).replace(RAW_IN_JSON, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * A key grouping's name resolved to its command shape: a `prefix:*` grouping, whose keys live under `prefix:`, or a
 * bare key. The `*` is stripped so the base is the literal prefix used in commands (`users:*` to `users:`).
 */
function prefixGroup(name: string): { readonly isPrefixGroup: boolean; readonly base: string } {
  if (name.endsWith(":*")) return { isPrefixGroup: true, base: name.slice(0, -1) };
  return { isPrefixGroup: false, base: name };
}

/**
 * A concrete example JSON scalar for a catalog column type (LibreDB column types are `string`, `number`, `boolean` and
 * `object`; unknowns read as text).
 */
function libredbExampleForType(type: string): unknown {
  switch (type.toLowerCase()) {
    case "number":
      return 1;
    case "boolean":
      return true;
    case "object":
      return {};
    default:
      return "example";
  }
}

/**
 * A concrete, runnable example VALUE for a `put` against a group, shaped by the group's columns so the generated
 * command works as it is when selected and run:
 *  - raw kv (`key`/`value` columns): a plain string value
 *  - document collection (`id`/`document`): a small JSON object
 *  - relational table: a JSON object built from the declared columns
 */
function libredbExampleValue(columns: readonly DialectRequestColumn[]): string {
  if (columns.length === 2 && columns[0]?.name === "key" && columns[1]?.name === "value") {
    return "example";
  }
  if (columns.length === 2 && columns[1]?.name === "document") {
    return `'{"name":"example"}'`;
  }
  const obj: Record<string, unknown> = {};
  for (const c of columns) obj[c.name] = libredbExampleForType(c.type);
  return `'${JSON.stringify(obj)}'`;
}

/**
 * The one refusal both request functions give for a name they cannot address: a `#` note and no command line. A
 * schema-tree node name is a real key name, LibreDB keys are arbitrary strings, and every LibreDB command is
 * line-oriented: `get`, `put`, `delete` and `prefix` interpolate the name raw, so a key named
 * `x\ndelete billing:2024` would render its own second half as a runnable `delete billing:2024` line. LibreDB has no
 * lossless JSON command form to fall back to the way Redis does, so emit no command line at all and say why. Both
 * callers go through here so the two branches cannot drift (#427, U11).
 *
 * No "write it by hand" advice for a line break: the console splits the buffer on LF before tokenizing
 * (`firstLibreDBCommandLine`), so a key whose name contains a LINE FEED cannot be reached from the editor at all,
 * quoted or not. A carriage return survives inside quotes and could be typed by hand, but one note covers both
 * characters, and promising an action that fails for half of them is worse than promising none. Any other character no
 * request may hold gets a note of its own, since the host refuses a request holding one.
 */
function libredbUnaddressableNote(base: string): string | null {
  if (/[\r\n]/.test(base)) {
    return "# This key's name contains a line break. LibreDB commands are line-oriented, so no generated line can address it.";
  }
  if (UNWRITABLE.test(base)) {
    return "# This key's name holds a character a request cannot hold, so no generated line can address it.";
  }
  return null;
}

/**
 * The LibreDB cheatsheet: a use-case comment over each command, where every command line is a concrete,
 * directly-runnable example (so Run Selected on any line works as it is). The console skips `#` comment and blank
 * lines, so running the whole buffer runs its first real command.
 */
function libredbCheatsheet(tableName: string, columns: readonly DialectRequestColumn[]): string {
  const { isPrefixGroup, base } = prefixGroup(tableName);
  const value = libredbExampleValue(columns);
  const header = `# LibreDB commands for ${commentName(tableName)} \u2014 select a line and Run Selected.`;
  // The header is JSON-quoted so a newline in a name cannot end it; the command lines have no such protection, so a
  // name carrying one gets the shared refusal.
  const note = libredbUnaddressableNote(base);
  if (note !== null) {
    return [header, "", note].join("\n");
  }
  if (isPrefixGroup) {
    const key = `${base}1`; // a concrete example key (e.g. users:1)
    return [
      header,
      "",
      "# List every key under this prefix",
      `prefix ${base}`,
      "",
      "# Read one entry by key",
      `get ${key}`,
      "",
      "# Create or update an entry",
      `put ${key} ${value}`,
      "",
      "# Delete an entry",
      `delete ${key}`,
    ].join("\n");
  }
  return [
    header,
    "",
    "# Read the value",
    `get ${base}`,
    "",
    "# Create or update it",
    `put ${base} ${value}`,
    "",
    "# Delete it",
    `delete ${base}`,
  ].join("\n");
}

/**
 * A tree click (run): a `prefix:*` grouping lists its prefix, a bare key reads with `get`, and a name no command can
 * address gets the shared note (U11).
 */
export const libredbTableQuery: DialectRequestFunction = (path) => {
  const { isPrefixGroup, base } = prefixGroup(objectSegment(path));
  const note = libredbUnaddressableNote(base);
  if (note !== null) return note;
  return isPrefixGroup ? `prefix ${base}` : `get ${base}`;
};

/** Generate Command (written, not run): the commented cheatsheet of the grouping or key. */
export const libredbSelectQuery: DialectRequestFunction = (path, columns) =>
  libredbCheatsheet(objectSegment(path), columns);
