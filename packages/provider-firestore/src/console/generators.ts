/**
 * Statement text the package writes itself (spec 5.4): the tree's preview and count, the Source tab's subcollection
 * queries, the dialect's three request functions, and the one example the plan-mode sentence quotes. Pure and
 * browser-safe; every generated statement re-parses to its path.
 */
import { LIMITS } from "../constants";

/** The one example the plan-mode sentence quotes (spec 7), so this module's test can check that it parses. */
export const FIRESTORE_STATEMENT_EXAMPLES: readonly string[] = [
  'db.collection("users").where("age", ">=", 18).orderBy("age").limit(100)',
];

const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};
const unicodeEscape = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;

/** A format character (Unicode category Cf: a zero width character, a bidi mark or override, a tag), drawn as nothing. */
const FORMAT_CHARACTER = /^\p{Cf}$/u;

/**
 * A double-quoted JavaScript string literal the console lexer reads back to exactly `value`. A C0 or C1 control
 * character, DEL, a line or paragraph separator, a lone surrogate and a format character are written as their
 * `\uXXXX` escapes (a format character past U+FFFF as its two halves), so the text shows every character it holds,
 * and a request Studio hands on holds none its request form refuses.
 */
export function jsString(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    const code = value.charCodeAt(index);
    const pair = code >= 0xd800 && code <= 0xdbff && (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00;
    if (char in NAMED_ESCAPES) {
      out += NAMED_ESCAPES[char];
    } else if (pair) {
      const both = value.slice(index, index + 2);
      out += FORMAT_CHARACTER.test(both) ? unicodeEscape(code) + unicodeEscape(value.charCodeAt(index + 1)) : both;
      index++;
    } else if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0xd800 && code <= 0xdfff) ||
      FORMAT_CHARACTER.test(char)
    ) {
      out += unicodeEscape(code);
    } else {
      out += char;
    }
  }
  return `${out}"`;
}

/** The tree's preview of a collection: `db.collection("<path>").limit(100)`. */
export function previewStatement(collectionPath: readonly string[]): string {
  return `db.collection(${jsString(collectionPath.join("/"))}).limit(${LIMITS.defaultQueryLimit})`;
}

/** The tree's count of a collection: `db.collection("<path>").count()`. */
export function countStatement(collectionPath: readonly string[]): string {
  return `db.collection(${jsString(collectionPath.join("/"))}).count()`;
}

/**
 * The collection a path addresses: its last segment, the collection id the tree lists. Studio refuses an empty address
 * before it calls a request function, so an empty path here is a defect of the caller, refused in the legacy row's
 * words.
 */
function collectionOf(path: readonly string[]): string {
  const segment = path[path.length - 1];
  if (segment === undefined) throw new Error("Cannot generate a query: the object address has no segments.");
  return segment;
}

/**
 * The tree click, the request function the manifest names at `editor.dialect.requestFunctions.table`: the 100-document
 * preview of the clicked collection, addressed by the object's own segment. Neither the columns nor the scope is read.
 * Ported from Studio's Firestore row of its query generators (`FIRESTORE_GENERATORS`).
 */
export function firestoreTableQuery(path: readonly string[]): string {
  return previewStatement([collectionOf(path)]);
}

/** Generate Query, at `editor.dialect.requestFunctions.select`: the same preview as the tree click. */
export function firestoreSelectQuery(path: readonly string[]): string {
  return previewStatement([collectionOf(path)]);
}

/**
 * Generate Count Query, at `editor.dialect.requestFunctions.count`: the count() aggregation of the clicked collection,
 * addressed as the tree click is, the legacy row's `count`.
 */
export function firestoreCountQuery(path: readonly string[]): string {
  return countStatement([collectionOf(path)]);
}
