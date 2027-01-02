/**
 * A set version as the store holds it (`provider_set_versions`, docs/STORAGE.md), read strictly: the store chooses which
 * packages, it never vouches for them, and anyone with write access to the store database can write a row. So the
 * document is read by the strict reader of both forms (./set.ts) from its UTF-8 bytes and its digest is recomputed; a digest the row
 * states that is not its document's is refused as `set-digest`, and nothing in the row is trusted beyond that. Every
 * package of an admitted set is then verified by the installer exactly as a set from values is.
 * Pure: it reads no file, fetches nothing and runs nothing.
 */
import type { ProviderSetVersion } from "@/lib/storage/types";
import { documentRefusal, type DocumentRefusal } from "./document-forms";
import { providerSetDigest, readSetVersion, type SetRule, type SetVersionContent } from "./set";

/** The rules a stored set is refused under: the set reader's, and `set-digest` for a digest not of its document. */
export type StoredSetRule = SetRule | "set-digest";

export type StoredSetRefusal = DocumentRefusal<StoredSetRule>;

/** Where in a document `refusal` is and what is wrong there: "at /packages/0: missing-key". */
export const refusedPlace = ({ pointer, problem }: StoredSetRefusal): string =>
  `at ${pointer === "" ? "/" : pointer}: ${problem}`;

/** A stored set the reader admitted, with the digest it recomputed, which equals the row's. */
export interface StoredSet {
  readonly set: SetVersionContent;
  readonly digest: string;
}

/**
 * What the start learned of the newest version (./newest-set.ts). It stands here because a module of the published
 * package names it in a type (src/lib/provider-host/engine-choice.ts), and ./newest-set.ts reaches the server store,
 * which the package's declarations may not (tests/unit/governance-package-boundary.test.ts).
 */
export type NewestSet =
  /** The store answered and holds none. */
  | { readonly kind: "none" }
  | { readonly kind: "read"; readonly row: ProviderSetVersion; readonly content: SetVersionContent }
  /** The store answered with a row that cannot be read. `digest` is the row's, null for a row refused before it. */
  | {
      readonly kind: "refused";
      readonly version: number;
      readonly digest: string | null;
      readonly refusals: readonly { readonly rule: string; readonly sentence: string }[];
    }
  /** The store did not answer within the start's wait. */
  | { readonly kind: "unreadable"; readonly attempts: number; readonly sentence: string };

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
