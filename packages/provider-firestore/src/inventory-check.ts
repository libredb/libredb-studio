/**
 * The package's inventory check, the function the manifest names at `/statementLanguageData/agent/request/inventoryCheck`:
 * an fsquery statement, a request the agent's reader admitted or a plan draft, read against the inventory the run
 * captured, before anything is sent.
 *
 * Firestore keeps no empty collection: a collection exists only through its documents, so a count of a collection id
 * that holds no document is a successful aggregation answering 0 (`readCount` in agent-client.ts has no not-found
 * answer), and a query of one answers no document. A misspelled collection id is therefore a silent zero, which a run
 * reports as an answer.
 *
 * The agent's object listing names the root collection ids alone (`agentListObjects` in agent-surface.ts), so the check
 * judges only a query, vector or aggregate statement whose source is a collection path of exactly one segment, read
 * with the console's own parser (`console/parser.ts`). A collection group, a nested collection, a document read and a
 * listing name nothing the inventory lists, and a statement the parser refuses names nothing this check can read: each
 * answers `unread`. Matching is exact, since Firestore ids are case-sensitive, against the object's last path segment
 * or its name. A root collection the inventory does not list is always named, as a plan draft's name check reads it;
 * the request is refused only when the inventory claims to be complete, in a sentence naming the case variant the
 * inventory holds where there is one, and otherwise up to twenty listed ids, as many as fit within the answer form's
 * bound on the sentence.
 *
 * Studio fences the problem sentence as the provider's text, neutralising any fence marker an id holds; the sentence
 * quotes every id it takes from the statement or the inventory (`quoteName`), so no id ends a line in it. Pure, as the
 * slot requires: called synchronously, it reads nothing but its arguments.
 */
import {
  INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS,
  type InventoryCheckAnswer,
  type InventoryCheckInventory,
  type InventoryCheckObject,
} from "@libredb/provider-sdk/calls";
import { parseStatement, type Statement } from "./console/parser";
import { QueryError } from "./kinds";

/** The most listed ids the sentence names. */
const SHOWN_IDS = 20;

/**
 * The most characters of an id's quoted spelling a sentence shows, escapes counted: an id of Firestore's 1500 bytes
 * shows whole, and a sentence quoting two such ids stays within `INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS`.
 */
const SHOWN_ID_MAX = 1_536;

/** The end of every problem sentence, as the request reader's refusals end. */
const NOTHING_SENT = " Nothing was sent.";

/** The room a listing keeps for its last words, `, and N more.`, whatever N is. */
const LISTING_TAIL = 32;

/** A control character, a format character, or a line or paragraph separator. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/**
 * One character of a quoted id: the quote doubled, `\n`, `\r` and `\t` by name, the rest of C0 as `\xNN`, and every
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
 * An id as the sentence writes it: in double quotes, as one line of printable characters. An id whose quoted spelling
 * would pass `SHOWN_ID_MAX` characters is shown in part, whole characters only, and the sentence says how much of it
 * is shown, so no id can carry a sentence past the answer form's bound.
 */
function quoteName(name: string): string {
  let shown = "";
  let read = 0;
  for (const character of name) {
    const escaped = escapeInName(character);
    if (shown.length + escaped.length > SHOWN_ID_MAX) {
      return `"${shown}" (the first ${read} of its ${name.length} characters)`;
    }
    shown += escaped;
    read += character.length;
  }
  return `"${shown}"`;
}

/**
 * The listed ids as a sentence lists them: at most `SHOWN_IDS`, as many as fit whole within `room` characters, and how
 * many more there are. The first always fits, since a quoted id is at most `SHOWN_ID_MAX` characters and the sentence
 * around the listing leaves more room than that.
 */
function listing(ids: readonly string[], room: number): string {
  const shown: string[] = [];
  let length = 0;
  for (const id of ids.slice(0, SHOWN_IDS)) {
    const quoted = quoteName(id);
    const added = (shown.length === 0 ? 0 : 2) + quoted.length;
    if (length + added > room) break;
    shown.push(quoted);
    length += added;
  }
  const rest = ids.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
}

/** The collection id an inventory object lists: its last path segment, or its name where it has no path. */
const listedId = (object: InventoryCheckObject): string => object.path?.at(-1) ?? object.name;

/** The root collection `statement` reads, or null where it reads none: a collection group, a nested path, no query. */
function rootCollectionOf(statement: Statement): string | null {
  if (statement.kind !== "query" && statement.kind !== "vector" && statement.kind !== "aggregate") return null;
  const { source } = statement;
  if (source.kind !== "collection" || source.path.length !== 1) return null;
  return source.path[0] ?? null;
}

/** The sentence for a root collection id the complete inventory does not list. */
function unknownRootSentence(id: string, listed: readonly string[]): string {
  const silent =
    "Firestore keeps no empty collection, so a read of a collection id that holds no document answers nothing rather than an error.";
  const lower = id.toLowerCase();
  const variant = listed.find((candidate) => candidate.toLowerCase() === lower);
  if (variant !== undefined) {
    return `There is no collection ${quoteName(id)}; Firestore collection ids are case-sensitive, and the inventory holds ${quoteName(variant)}. ${silent}${NOTHING_SENT}`;
  }
  const opening = `There is no root collection ${quoteName(id)} in this database. ${silent}`;
  if (listed.length === 0) return `${opening} The inventory lists no root collection.${NOTHING_SENT}`;
  const holds = `${opening} The inventory holds `;
  const room = INVENTORY_CHECK_PROBLEM_MAX_CHARACTERS - holds.length - NOTHING_SENT.length - LISTING_TAIL;
  return `${holds}${listing(listed, room)}.${NOTHING_SENT}`;
}

/**
 * The slot function: `text` read against `inventory`. Answers `unread` where the parser refuses the text or it reads no
 * root collection, and otherwise `checked`, naming the root collection where the inventory does not list it and
 * stating the problem where the inventory is also complete. The id is answered as the statement writes it, whatever
 * characters it holds, since the answer form takes a name of any character (a zero width non-joiner is ordinary in a
 * Persian name); the parser refuses an empty id. An id the form cannot carry, one longer than
 * `INVENTORY_CHECK_NAME_MAX_CHARACTERS` code units, which the parser's 1500 bytes allow, makes the SDK refuse the whole
 * answer, so Studio refuses the request in its own sentence and sends nothing.
 */
export function fsqueryInventoryCheck(text: string, inventory: InventoryCheckInventory): InventoryCheckAnswer {
  let statement: Statement;
  try {
    statement = parseStatement(text);
  } catch (error) {
    // The parser refuses with a QueryError only; anything else is a defect and passes as it is.
    if (!(error instanceof QueryError)) throw error;
    return { kind: "unread" };
  }
  const id = rootCollectionOf(statement);
  if (id === null) return { kind: "unread" };
  const listed = inventory.objects.map(listedId);
  if (listed.includes(id)) return { kind: "checked", notListed: [], problem: null };
  return {
    kind: "checked",
    notListed: [id],
    problem: inventory.complete ? unknownRootSentence(id, listed) : null,
  };
}
