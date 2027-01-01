/**
 * A set version as the store holds it (`provider_set_versions`, docs/STORAGE.md), read strictly: the store chooses which
 * packages, it never vouches for them, and anyone with write access to the store database can write a row. So the
 * document is read by the strict reader of both forms (./set.ts) from its UTF-8 bytes and its digest is recomputed; a digest the row
 * states that is not its document's is refused as `set-digest`, and nothing in the row is trusted beyond that. Every
 * package of an admitted set is then verified by the installer exactly as a set from values is.
 * Pure: it reads no file, fetches nothing and runs nothing.
 */
import { documentRefusal, type DocumentRefusal } from "./document-forms";
import { providerSetDigest, readSetVersion, type SetRule, type SetVersionContent } from "./set";

/** The rules a stored set is refused under: the set reader's, and `set-digest` for a digest not of its document. */
export type StoredSetRule = SetRule | "set-digest";

export type StoredSetRefusal = DocumentRefusal<StoredSetRule>;

/** A stored set the reader admitted, with the digest it recomputed, which equals the row's. */
export interface StoredSet {
  readonly set: SetVersionContent;
  readonly digest: string;
}

/**
 * The set of a stored row, or every refusal. Text that is not well-formed Unicode is refused as `not-json` at the root
 * rather than encoded, since encoding would replace a lone surrogate and read a document the row does not hold.
 */
export function readStoredSet(row: {
  readonly document: string;
  readonly digest: string;
}): StoredSet | StoredSetRefusal[] {
  if (!row.document.isWellFormed()) return [documentRefusal("set-shape", "", "not-json")];
  const set = readSetVersion(new TextEncoder().encode(row.document));
  if (Array.isArray(set)) return set;
  const digest = providerSetDigest(JSON.parse(row.document));
  if (digest !== row.digest) return [documentRefusal("set-digest", "", "value-not-allowed")];
  return Object.freeze({ set, digest });
}
