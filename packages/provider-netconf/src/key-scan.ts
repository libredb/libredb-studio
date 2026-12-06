/**
 * The Keys panel's level page over a device's YANG tree, on the SDK's levels (`keyScan.levels: true`).
 *
 * A KEY IS SELF-ADDRESSING. It reads `running/ietf-interfaces:interfaces/interface=ge-0%2F0%2F1`: the datastore, then
 * the module-qualified node, then one segment per level, with a list entry addressed by its keys after `=`. The key
 * scan's prefix is the only place the datastore can travel, so it is the key path's first segment, which is what the
 * Source tab reads too.
 *
 * ONE LEVEL AT A TIME, AND ONLY THAT. A page is the children of one node, read with one request bounded by depth, and
 * a request for the walk of every key is refused (`NETCONF_WHOLE_WALK_REFUSED`): a device publishes no cursor over
 * its own tree, and the one read that would list everything, an unfiltered read of a datastore, is the one read this
 * provider does not send.
 *
 * WHAT A LEVEL LISTS. MEASURED 2026-10-15 against the Netopeer2 fixture: the level below `interfaces` holds ONE entry,
 * named `interface`, since the entries of a list share one element name and a level folds them by kind and name, and
 * the level below that is the first entry's leaf names, since the read resolves to the first matching element. So no
 * level enumerates a list's entries, and the keyed form above is reachable only by typing it; it answers that one
 * entry. Key-aware paging of a list is its own change.
 *
 * THE PATTERN IS SPLIT AT ITS LAST SEPARATOR. The panel sends a folder's own prefix when a reader opens it, ending with
 * the separator, and the filter box's text verbatim when a reader types in it, with none. Everything up to and
 * including the last separator is the level to read, and the whole pattern is what an entry of that level must begin
 * with, so a half-typed name filters the level above it. A pattern that names only a datastore and a node names the
 * datastore's own top level, which this provider cannot read, and is refused by name.
 *
 * THE CURSOR IS OURS, AND THE SCOPE IS THE REQUEST'S. `"0"` starts a level and `"0"` ends one, the contract's word for
 * both ends. Between them a cursor is `after:` and the base64url, unpadded, of the UTF-8 bytes of the last key the
 * page answered: prefixed, because an entry can itself be named `0`, and encoded, because the SDK's opaque spelling
 * holds letters, digits, `_`, `-` and `:` only. The cursor crossed the browser, so it is read back as untrusted text:
 * one that is not the canonical spelling of UTF-8 text, or that names an entry of another level than the request's
 * pattern names, is refused before anything is sent. The page's scope, its level and its filter, is read from the
 * request's pattern on every page, never from the cursor.
 */
import type { KeyScanAnswer, KeyScanRequest } from "@libredb/provider-sdk/calls";
import { decodeSegment, encodeSegment, levelPage, parseKeyPath, type PathNode } from "./keypath";
import { QueryError } from "./kinds";
import type { DeviceReader } from "./provider";
import type { CallTime } from "./time";

/** The key path's separator, the one the manifest's key scan shape states. */
const SEPARATOR = "/";

/** The contract's start and end of a level. */
const LEVEL_END = "0";

/** The prefix of every cursor this module writes. */
const CURSOR_PREFIX = "after:";

/** The refusal of a request for the walk of keys rather than one level. */
export const NETCONF_WHOLE_WALK_REFUSED =
  "A NETCONF device's tree is browsed one level at a time: this page is asked for with level. There is no walk of " +
  "every key, because a device publishes no cursor over its own tree and this provider sends no unfiltered read of a " +
  "datastore.";

/** The refusal of a pattern that names no level this provider can read. */
const KEY_PREFIX_REFUSED =
  "A key level is named by a prefix that ends with the separator: running/ietf-interfaces:interfaces/ lists that " +
  "node's children, and one more name per level below it. A prefix holding only a datastore and a node names no " +
  "level, because this provider sends no unfiltered read of a datastore.";

/** The refusal of a cursor this module did not write, or one of another level. */
const FOREIGN_CURSOR_REFUSED =
  "This cursor was not written for this level by the NETCONF provider, so nothing was read. Open the folder again to " +
  "start its level from the top.";

/** The level a pattern names: the text every key of it begins with, its datastore, and the node path below it. */
interface LevelScope {
  readonly head: string;
  readonly datastore: string;
  readonly nodes: readonly PathNode[];
}

/** The level `pattern` names, split at its last separator, or its refusal. */
function levelScope(pattern: string): LevelScope {
  const cut = pattern.lastIndexOf(SEPARATOR);
  if (cut === -1) throw new QueryError(KEY_PREFIX_REFUSED);
  const [datastore, ...rest] = pattern.slice(0, cut).split(SEPARATOR);
  if (datastore === undefined || datastore === "") throw new QueryError(KEY_PREFIX_REFUSED);
  const nodes = parseKeyPath(rest.join(SEPARATOR));
  if (nodes.length === 0) throw new QueryError(KEY_PREFIX_REFUSED);
  return { head: pattern.slice(0, cut + 1), datastore, nodes };
}

/** The cursor of a page that ends on `key`: `after:` and the base64url of the key's UTF-8 bytes, unpadded. */
function cursorAfter(key: string): string {
  return `${CURSOR_PREFIX}${Buffer.from(key, "utf8").toString("base64url")}`;
}

/**
 * The decoded entry name a cursor names on the level `head` begins, or undefined for one this module did not write:
 * `after:` and the canonical base64url of UTF-8 text, a key of exactly one segment below `head`. Node's decoder skips
 * a character outside the alphabet and accepts padding and stray trailing bits, so the text is written back and
 * compared, and the bytes are decoded strictly.
 */
function cursorEntry(cursor: string, head: string): string | undefined {
  if (!cursor.startsWith(CURSOR_PREFIX)) return undefined;
  const spelled = cursor.slice(CURSOR_PREFIX.length);
  if (spelled === "") return undefined;
  const bytes = Buffer.from(spelled, "base64url");
  if (bytes.toString("base64url") !== spelled) return undefined;
  let key: string;
  try {
    key = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (!key.startsWith(head)) return undefined;
  const segment = key.slice(head.length);
  if (segment === "" || segment.includes(SEPARATOR)) return undefined;
  try {
    return decodeSegment(segment);
  } catch {
    return undefined;
  }
}

/**
 * One level page: the children of the node the request's pattern names, those that begin with the pattern, in UTF-8
 * byte order on the decoded name, from the entry after the cursor, at most `count` of them. A folder is answered in
 * `prefixes`, ending with the separator, and a leaf in `keys`; each name is escaped into its key, as the path grammar
 * requires of every segment. A level publishes no type and no total, so `types` is empty and `total` is 0, which
 * `totalScope: "none"` means.
 *
 * @throws {QueryError} Before anything is sent: a request for the walk of keys, a pattern that names no level, and a
 *   cursor this module did not write for this level.
 */
export async function keyScanPage(
  reader: DeviceReader,
  request: KeyScanRequest,
  time: CallTime,
): Promise<KeyScanAnswer> {
  if (request.level !== true) throw new QueryError(NETCONF_WHOLE_WALK_REFUSED);
  const pattern = request.pattern ?? "";
  const scope = levelScope(pattern);
  let after: string | null = null;
  if (request.cursor !== LEVEL_END) {
    const entry = cursorEntry(request.cursor, scope.head);
    if (entry === undefined) throw new QueryError(FOREIGN_CURSOR_REFUSED);
    after = entry;
  }
  const children = await reader.children(scope.datastore, scope.nodes, time);
  // Every entry after the cursor, deduplicated and in order, then the ones the pattern keeps.
  const remaining = levelPage(children, after, Math.max(children.length, 1)).entries.filter((entry) =>
    `${scope.head}${encodeSegment(entry.name)}`.startsWith(pattern),
  );
  const page = remaining.slice(0, request.count);
  const keys: string[] = [];
  const prefixes: string[] = [];
  for (const entry of page) {
    const key = `${scope.head}${encodeSegment(entry.name)}`;
    if (entry.kind === "folder") prefixes.push(`${key}${SEPARATOR}`);
    else keys.push(key);
  }
  const last = page.at(-1);
  return {
    keys,
    prefixes,
    types: {},
    total: 0,
    cursor:
      last === undefined || page.length === remaining.length
        ? LEVEL_END
        : cursorAfter(`${scope.head}${encodeSegment(last.name)}`),
  };
}
