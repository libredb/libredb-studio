/**
 * The package's inventory check, the function the manifest names at `/statementLanguageData/agent/request/inventoryCheck`:
 * a MongoDB command read against the inventory the run captured, before anything is sent. Ported from the legacy mongo
 * agent leg (`mongoInventoryProblem` in src/lib/agent/languages/mongo/inventory-check.ts at 99045ca7a).
 *
 * Two mistakes a MongoDB read makes are answered by the server with an empty result rather than an error, so a run
 * that makes either reports zero with evidence and is scored as having answered:
 *
 * - **A collection that does not exist.** The inventory names each collection with its database in front
 *   (`shop.orders`), and a command written that way reads a collection called `shop.orders` inside `shop`, which
 *   does not exist. Measured 2026-10-17: three of ten plan-mode drafts named a collection so, and the editor answered
 *   each with no rows; `queryReadOnly` answered `count: 0` for `shop.customers` and for `Customers`.
 * - **A string compared with a date or an ObjectId.** A read result shows both types as plain strings, and a string
 *   never equals either, so `{"created_at": {"$gte": "2026-03-01T00:00:00Z"}}` matched nothing where
 *   `{"$date": "2026-03-01T00:00:00Z"}` matched 578 orders; runs reported "0 orders" and "the event does not exist".
 *
 * Both are decided from the inventory only, and only where the inventory can decide them: a collection is called
 * missing only when the inventory claims to be complete, and a field is held to a type only when every sampled
 * document agreed on it (`date` or `objectId`, never `mixed(...)`), and only in the filters that address the
 * collection's own documents: a find, findOne, count or distinct filter, and the `$match` stages a pipeline opens
 * with, before any stage reshapes the documents.
 *
 * Studio hands the check the objects a command can name and whether the inventory is complete, and fences the problem
 * sentence as the provider's text, neutralising any fence marker a name holds; the sentence quotes every name it
 * takes from the command or the inventory (`quoteName`), so no name ends a line in it. Pure, as the slot requires:
 * called synchronously, it reads nothing but its arguments.
 */
import {
  INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
  type InventoryCheckAnswer,
  type InventoryCheckInventory,
  type InventoryCheckObject,
} from "@libredb/provider-sdk/calls";

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A control character, a format character, or a line or paragraph separator. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/**
 * One character of a quoted name: the quote doubled, `\n`, `\r` and `\t` by name, the rest of C0 as `\xNN`, and every
 * other control character, format character and line or paragraph separator as `\uNNNN` (`\u{N}` past the basic
 * plane); anything else unchanged. Read by code point, so this file holds no such character of its own.
 */
function escapeInName(character: string): string {
  if (character === '"') return '""';
  if (character === "\n") return "\\n";
  if (character === "\r") return "\\r";
  if (character === "\t") return "\\t";
  if (!UNPRINTABLE.test(character)) return character;
  const code = character.codePointAt(0) ?? 0;
  if (code < 0x20) return `\\x${code.toString(16).padStart(2, "0")}`;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
}

/**
 * The most characters of a name's quoted spelling a sentence shows, escapes counted: more than any MongoDB collection
 * name needs (a namespace holds at most 255 bytes), and few enough that a sentence quoting four such names stays
 * within `INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS`.
 */
const SHOWN_NAME_MAX = 512;

/** The most listed collections the sentence names. */
const SHOWN_NAMES = 20;

/** The end of every problem sentence, as the request reader's refusals end. */
const NOTHING_SENT = " Nothing was sent.";

/** The room a listing keeps for its last words, `, and N more.`, whatever N is. */
const LISTING_TAIL = 32;

/**
 * A name as the sentence writes it: in double quotes, as one line of printable characters. A name whose quoted
 * spelling would pass `SHOWN_NAME_MAX` characters is shown in part, whole characters only, and the sentence says how
 * much of it is shown, so no name can carry a sentence past the answer form's bound.
 */
function quoteName(name: string): string {
  let shown = "";
  let read = 0;
  for (const character of name) {
    const escaped = escapeInName(character);
    if (shown.length + escaped.length > SHOWN_NAME_MAX) {
      return `"${shown}" (the first ${read} of its ${name.length} characters)`;
    }
    shown += escaped;
    read += character.length;
  }
  return `"${shown}"`;
}

/** The collection's own name, the last segment of its path: a MongoDB collection name may itself hold a dot. */
const leafName = (object: InventoryCheckObject): string => object.path?.at(-1) ?? object.name;

/** Every collection a command reads: its own, and those its pipeline's `$lookup`, `$graphLookup` and `$unionWith` name. */
export function mongoCollectionsNamed(command: unknown): readonly string[] {
  if (!isObject(command)) return [];
  const names: string[] = [];
  if (typeof command.collection === "string") names.push(command.collection);
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if ((key === "$lookup" || key === "$graphLookup") && isObject(value) && typeof value.from === "string") {
        names.push(value.from);
      }
      if (key === "$unionWith") {
        if (typeof value === "string") names.push(value);
        else if (isObject(value) && typeof value.coll === "string") names.push(value.coll);
      }
      walk(value);
    }
  };
  walk(command.pipeline);
  return [...new Set(names)];
}

/**
 * The collections a command names that the inventory does not hold by their own name. Case matters, as it does to
 * MongoDB. Answers nothing when the inventory is incomplete, since a name missing from a partial list may exist.
 */
export function unknownMongoCollections(command: unknown, inventory: InventoryCheckInventory): readonly string[] {
  return inventory.complete ? collectionsNotListed(command, inventory) : [];
}

/**
 * The collections a command names that the inventory does not list by their own name, whether or not the inventory
 * is complete: what a plan draft's name check reports, with the same meaning the SQL check's unknown tables have,
 * that the draft may not run as written.
 */
export function collectionsNotListed(command: unknown, inventory: InventoryCheckInventory): readonly string[] {
  const known = new Set(inventory.objects.map(leafName));
  return mongoCollectionsNamed(command).filter((name) => !known.has(name));
}

/** The sentence for one collection name the inventory does not hold, naming the spelling it does hold where there is one. */
function unknownCollectionSentence(name: string, inventory: InventoryCheckInventory): string {
  const { objects } = inventory;
  const qualified = objects.find((object) => object.name === name);
  if (qualified !== undefined) {
    const leaf = leafName(qualified);
    return `${quoteName(name)} is the inventory's spelling, with the database in front: a command names the collection alone, as in "collection": ${quoteName(leaf)}. Written whole, ${quoteName(name)} is a collection of that full name, which does not exist, and the read would answer nothing.`;
  }
  const lower = name.toLowerCase();
  const sameLetters = objects.find((object) => leafName(object).toLowerCase() === lower);
  if (sameLetters !== undefined) {
    return `There is no collection ${quoteName(name)}; MongoDB names are case-sensitive, and the inventory holds ${quoteName(leafName(sameLetters))}. A read of a collection that does not exist answers nothing rather than an error.`;
  }
  const opening = `There is no collection ${quoteName(name)} in this database: a read of a collection that does not exist answers nothing rather than an error. The inventory holds `;
  if (objects.length === 0) return `${opening}no collection.`;
  const room = INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS - opening.length - NOTHING_SENT.length - LISTING_TAIL;
  return `${opening}${listing(objects.map(leafName), room)}.`;
}

/**
 * The inventory's collections as a sentence lists them: at most `SHOWN_NAMES`, as many as fit whole within `room`
 * characters, and how many more there are. The first always fits, since a quoted name is at most `SHOWN_NAME_MAX`
 * characters and the sentence before the listing leaves more room than that.
 */
function listing(leaves: readonly string[], room: number): string {
  const shown: string[] = [];
  let length = 0;
  for (const leaf of leaves.slice(0, SHOWN_NAMES)) {
    const quoted = quoteName(leaf);
    const added = (shown.length === 0 ? 0 : 2) + quoted.length;
    if (length + added > room) break;
    shown.push(quoted);
    length += added;
  }
  const rest = leaves.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
}

/** The comparison operators whose operand is a value of the field, and the two whose operand is a list of them. */
const VALUE_OPERATORS: ReadonlySet<string> = new Set(["$eq", "$ne", "$gt", "$gte", "$lt", "$lte"]);
const LIST_OPERATORS: ReadonlySet<string> = new Set(["$in", "$nin", "$all"]);

/** The stages that leave the documents as the collection holds them, so a `$match` after them still filters its fields. */
const SHAPE_KEEPING_STAGES: ReadonlySet<string> = new Set(["$match", "$sort", "$limit", "$skip", "$sample"]);

interface TypedStringComparison {
  readonly field: string;
  readonly type: "date" | "objectId";
  readonly value: string;
}

/** The first comparison in `filter` of a date or ObjectId field with a plain string. */
function typedStringComparison(
  filter: unknown,
  types: ReadonlyMap<string, "date" | "objectId">,
): TypedStringComparison | null {
  if (!isObject(filter)) return null;
  for (const [key, value] of Object.entries(filter)) {
    if (key === "$and" || key === "$or" || key === "$nor") {
      for (const clause of Array.isArray(value) ? value : []) {
        const found = typedStringComparison(clause, types);
        if (found !== null) return found;
      }
      continue;
    }
    const type = types.get(key);
    if (type === undefined) continue;
    if (typeof value === "string") return { field: key, type, value };
    if (!isObject(value)) continue;
    for (const [operator, operand] of Object.entries(value)) {
      if (VALUE_OPERATORS.has(operator) && typeof operand === "string") return { field: key, type, value: operand };
      if (LIST_OPERATORS.has(operator) && Array.isArray(operand)) {
        const text = operand.find((item): item is string => typeof item === "string");
        if (text !== undefined) return { field: key, type, value: text };
      }
    }
  }
  return null;
}

/** The filters of `command` that address its collection's own documents, in order. */
function documentFilters(command: JsonObject): readonly unknown[] {
  if (command.operation === "aggregate") {
    const filters: unknown[] = [];
    for (const stage of Array.isArray(command.pipeline) ? command.pipeline : []) {
      if (!isObject(stage)) break;
      const [name] = Object.keys(stage);
      if (name === undefined || !SHAPE_KEEPING_STAGES.has(name)) break;
      if (name === "$match") filters.push(stage.$match);
    }
    return filters;
  }
  return [command.filter];
}

/** The fields of `object` every sampled document typed as a date or an ObjectId. */
function typedFields(object: InventoryCheckObject): ReadonlyMap<string, "date" | "objectId"> {
  const types = new Map<string, "date" | "objectId">();
  for (const column of object.columns) {
    if (column.type === "date" || column.type === "objectId") types.set(column.name, column.type);
  }
  return types;
}

const literalFor = (comparison: TypedStringComparison): string =>
  comparison.type === "date" ? `{"$date": ${quoteName(comparison.value)}}` : `{"$oid": ${quoteName(comparison.value)}}`;

/**
 * Why `command` would read nothing for a reason the inventory already shows, or `null`. The sentence is the model's to
 * act on and ends as the request reader's refusals end, so a run can tell it was refused before anything was sent.
 */
export function mongoInventoryProblem(command: unknown, inventory: InventoryCheckInventory): string | null {
  if (!isObject(command)) return null;
  const unknown = unknownMongoCollections(command, inventory);
  if (unknown.length > 0) return `${unknownCollectionSentence(unknown[0], inventory)}${NOTHING_SENT}`;
  const target = inventory.objects.find((object) => leafName(object) === command.collection);
  if (target === undefined) return null;
  const types = typedFields(target);
  if (types.size === 0) return null;
  for (const filter of documentFilters(command)) {
    const found = typedStringComparison(filter, types);
    if (found === null) continue;
    const kind = found.type === "date" ? "a date" : "an ObjectId";
    return `${quoteName(found.field)} holds ${kind} in every sampled document, and this command compares it with the string ${quoteName(found.value)}: a string never equals ${kind}, so the read would match nothing. Write the value as ${literalFor(found)}.${NOTHING_SENT}`;
  }
  return null;
}

/**
 * The slot function: `text`, a request the request reader admitted or a plan draft, read against `inventory`. Text
 * that is not JSON names nothing this check can read and answers `unread`; any JSON is checked, as the legacy check
 * read it, answering every collection the inventory does not list and the problem, where there is one. A collection
 * name is answered as the command writes it, whatever characters it holds, since the answer form takes a name of any
 * character (a zero width non-joiner is ordinary in a Persian name); a name the form cannot carry, an empty one or one
 * longer than `INVENTORY_CHECK_NAME_MAX_CHARACTERS`, makes the SDK refuse the whole answer, so Studio refuses the
 * request in its own sentence and sends nothing.
 */
export function mongoInventoryCheck(text: string, inventory: InventoryCheckInventory): InventoryCheckAnswer {
  let command: unknown;
  try {
    command = JSON.parse(text);
  } catch {
    return { kind: "unread" };
  }
  return {
    kind: "checked",
    notListed: collectionsNotListed(command, inventory),
    problem: mongoInventoryProblem(command, inventory),
  };
}
