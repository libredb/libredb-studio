/**
 * The matchers of `tests/unit/no-missing-document-citations.test.ts`: which document paths, section titles, anchors
 * and provider contract clause ids a tracked file cites, and which of them name nothing the repository holds.
 *
 * A document path is repository-relative when its first directory is a top-level directory of the repository, or
 * when it opens with `./` or `../`; such a path names a tracked file as written, against the citing file's own
 * directory when it opens with a dot. A path whose first directory is no top-level directory of the repository is an
 * upstream or archive path (an upstream repository's `doc/`, a packed tarball's `package/`, a packed extension's
 * `extension/`) and is not read; a path inside a URL, a glob or a
 * template substitution is not read either. A path pinned at a commit (`<path>@<sha>`, the form the parity ledger
 * records a retired file in) names the file as it stood at that commit, which `git show` reaches, and is not read
 * either. A relative Markdown link is `tests/unit/doc-links.test.ts`'s.
 *
 * A section title cited after a document path, in the forms `docs/<name>.md, "Title"` and `docs/<name>.md ("Title"`,
 * is a heading of that document, word for word as its source writes it after its `#` marks, as `markdownBlocks` of
 * `tests/helpers/markdown-anchors.ts` reads it: a code span keeps its backticks and emphasis its marks, since a title
 * is cited as the heading was written, not as GitHub renders it. The title of a path that names no tracked file is
 * not read again.
 *
 * An anchor cited directly after a document path (`docs/<name>.md#<anchor>`) is an anchor of that document, as
 * `tests/helpers/markdown-anchors.ts` computes GitHub's, percent-decoded and compared as written. So is the anchor of
 * a URL into this repository's tree in any file, Markdown included, linked or not: a Markdown document on main
 * (`https://github.com/libredb/libredb-studio/blob/main/<path>.md#<anchor>`, or `tree/main`), the repository's root
 * (`https://github.com/libredb/libredb-studio#<anchor>`, also with a trailing `/` or a query such as
 * `?tab=readme-ov-file`, an anchor of README.md, which GitHub shows there, except `#readme`, GitHub's own), and a
 * Markdown document under a templated repository and ref
 * (`https://github.com/${REPOSITORY}/blob/${VERSION}/<path>.md#<anchor>`, as a release workflow prints it), read
 * against the tree as it stands, since the release it names is cut from it; any repository variable is taken for
 * this repository (the one such URL outside tests, in `.github/workflows/release-artifacts.yml`, sets it from
 * `github.repository`). A Markdown link of that form is
 * `tests/unit/doc-links.test.ts`'s too, so a broken one fails both tests, as a broken relative link
 * `docs/<name>.md#<anchor>` already does; a URL whose path names no tracked file is that test's or nobody's. An
 * anchor that does not decode is a finding too.
 *
 * The provider contract has no clause ids: it is numbered by its own sections and says where each rule lives, so a
 * clause id (`C-n`, `M-n`, `S-n`, `E-n`, `V-n`) names nothing and the rule its sentence states is written out.
 *
 * Every tracked text file is read whole, code and Markdown alike, since a comment, a docblock, a test title, a YAML
 * or JSON description and a runtime message all cite the same way. A file with a NUL byte is binary and not read.
 */
import { posix } from "node:path";
import { markdownAnchors, markdownBlocks } from "./markdown-anchors";
import { matchesAny } from "./repo-text-scope";

export type DocumentCitationRule = "missing-document" | "missing-heading" | "missing-anchor" | "clause-id";

export interface DocumentCitationFinding {
  readonly path: string;
  /** One-based line of the file. */
  readonly line: number;
  readonly rule: DocumentCitationRule;
  readonly text: string;
}

/** What the matchers know of the repository: its tracked files and the headings and anchors of each document. */
export interface CitationContext {
  readonly tracked: ReadonlySet<string>;
  readonly topLevel: ReadonlySet<string>;
  /** The headings of a tracked Markdown document, as `markdownHeadings` reads them. */
  readonly headings: (document: string) => readonly string[];
  /** The anchors GitHub generates for a tracked Markdown document, as `markdownAnchors` computes them. */
  readonly anchors: (document: string) => ReadonlySet<string>;
}

/**
 * Never read: changelogs (release history quotes what each release said), lockfiles, published static assets,
 * recorded captures (a JSON file under a `tests/fixtures/` directory records what an upstream or a retired Studio
 * file said, word for word, and a test compares against it), and the vendored protocol and grammar sources, which
 * are upstream text.
 */
const EXCLUDED = matchesAny([
  "CHANGELOG.md",
  "**/CHANGELOG.md",
  "**/*.lock",
  "**/package-lock.json",
  "**/bun.lock",
  "public/**",
  "**/tests/fixtures/**/*.json",
  "**/*.proto",
  "**/*.g4",
]);

/** True when the guard reads the tracked file at `path`; a binary file is told by its content, in `readsText`. */
export function citationScope(path: string): boolean {
  return !EXCLUDED(path);
}

/** True when the content is text: a binary file holds a NUL byte. */
export function readsText(content: string): boolean {
  return !content.includes("\0");
}

/**
 * A `.md` path with at least one directory, not inside a URL, a glob, a placeholder or a template substitution: the
 * character before it is none of those a longer path, a URL or a substitution would put there.
 */
export const DOCUMENT_PATH = /(?<![\w./<>*{}$@:\\-])((?:\.\.?\/)*(?:[\w@.-]+\/)+[\w@.-]+\.md)(?![\w/-])/g;

/** A commit after a document path, `@` and seven to forty hex digits: the path names the file at that commit. */
const PINNED = /^@[0-9a-f]{7,40}(?!\w)/;

/** A section title after a document path: `, "Title"` or ` ("Title"`, past the path's closing backtick. */
const TITLE_AFTER = /^`?(?:,\s*|\s*\(\s*)"([^"\n]+)"/;

/**
 * An anchor directly after a document path: `#`, then the characters a slug keeps (`githubSlug` of
 * `tests/helpers/markdown-anchors.ts`: alphabetic characters, marks, decimal digits and connector punctuation), `-`,
 * and `%` for escapes, and every other number (`²`, `½`, `①`), which a slug drops, so an anchor holding one is
 * missing rather than cut before it.
 */
const ANCHOR_AFTER = /^#([\p{Alphabetic}\p{M}\p{N}\p{Pc}%-]+)/u;

/**
 * A link to this repository's tree, with its anchor: the root, with or without a trailing slash and a query (group 1
 * unset, README.md), a Markdown document on main (group 1), or a Markdown document under a templated repository and
 * ref, `${REPOSITORY}/blob/${VERSION}/` (group 2).
 */
const MAIN_BRANCH_ANCHOR =
  /https:\/\/github\.com\/(?:libredb\/libredb-studio(?:\/(?:blob|tree)\/main\/([^\s#?"'`<>()]+\.md)|\/?(?:\?[^\s#"'`<>()]*)?)|\$\{\w+\}\/(?:blob|tree)\/(?:main|\$\{\w+\})\/([^\s#?"'`<>()]+\.md))#([\p{Alphabetic}\p{M}\p{N}\p{Pc}%-]+)/gu;

/**
 * The anchor as written, percent-decoded; null when it does not decode, which names no anchor of any document, so a
 * caller reports it as an anchor its document does not have, by the file and line that hold it.
 */
export function decodedAnchor(anchor: string): string | null {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return null;
  }
}

/** A provider contract clause id: a family letter, a hyphen and a number, standing alone (a sentence may end after it). */
export const CLAUSE_ID = /(?<![\w./-])[CMSEV]-\d+[a-z]?(?![\w-]|\.\w)/g;

/** The Markdown headings of the document `file`, each as written, as `markdownBlocks` reads them. */
export function markdownHeadings(file: string, source: string): readonly string[] {
  return markdownBlocks(file, source).headings;
}

/** The context of a tracked file list, reading a document's headings through `read` once each. */
export function citationContext(tracked: readonly string[], read: (path: string) => string): CitationContext {
  const files = new Set(tracked);
  const topLevel = new Set(
    tracked.filter((file) => file.includes("/")).map((file) => file.slice(0, file.indexOf("/"))),
  );
  const cache = new Map<string, readonly string[]>();
  const anchorCache = new Map<string, ReadonlySet<string>>();
  return {
    tracked: files,
    topLevel,
    headings: (document) => {
      let headings = cache.get(document);
      if (headings === undefined) {
        headings = markdownHeadings(document, read(document));
        cache.set(document, headings);
      }
      return headings;
    },
    anchors: (document) => {
      let anchors = anchorCache.get(document);
      if (anchors === undefined) {
        anchors = markdownAnchors(document, read(document));
        anchorCache.set(document, anchors);
      }
      return anchors;
    },
  };
}

/**
 * The tracked document a cited path names from the file at `path`, `null` when it names none, or `undefined` when
 * the path is not repository-relative and so not read.
 */
export function resolveDocument(path: string, cited: string, context: CitationContext): string | null | undefined {
  if (cited.startsWith("./") || cited.startsWith("../")) {
    const beside = posix.normalize(posix.join(posix.dirname(path), cited));
    if (context.tracked.has(beside)) return beside;
    const fromRoot = posix.normalize(cited);
    return context.tracked.has(fromRoot) ? fromRoot : null;
  }
  if (context.tracked.has(cited)) return cited;
  const first = cited.slice(0, cited.indexOf("/"));
  if (!context.topLevel.has(first)) return undefined;
  return null;
}

/** The citations in one tracked file that name no document, no heading or anchor of their document, or a clause id. */
export function documentCitationFindings(
  path: string,
  source: string,
  context: CitationContext,
): DocumentCitationFinding[] {
  if (!citationScope(path) || !readsText(source)) return [];
  const found: DocumentCitationFinding[] = [];
  const hasAnchor = (document: string, anchor: string): boolean => {
    const decoded = decodedAnchor(anchor);
    return decoded !== null && context.anchors(document).has(decoded);
  };
  source.split("\n").forEach((text, index) => {
    const add = (rule: DocumentCitationRule, cited: string): void => {
      found.push({ path, line: index + 1, rule, text: cited });
    };
    for (const match of text.matchAll(DOCUMENT_PATH)) {
      const cited = match[1];
      const after = text.slice(match.index + match[0].length);
      if (PINNED.test(after)) continue;
      const document = resolveDocument(path, cited, context);
      if (document === null) add("missing-document", cited);
      if (typeof document !== "string") continue;
      const title = TITLE_AFTER.exec(after);
      if (title !== null && !context.headings(document).includes(title[1]))
        add("missing-heading", `${cited}, "${title[1]}"`);
      const anchor = ANCHOR_AFTER.exec(after);
      if (anchor !== null && !hasAnchor(document, anchor[1])) add("missing-anchor", `${cited}#${anchor[1]}`);
    }
    for (const match of text.matchAll(MAIN_BRANCH_ANCHOR)) {
      const [whole, main, templated, anchor] = match;
      const root = main === undefined && templated === undefined;
      const document = root ? "README.md" : decodedAnchor(main ?? templated);
      if (root && anchor === "readme") continue;
      if (document !== null && context.tracked.has(document) && !hasAnchor(document, anchor))
        add("missing-anchor", whole);
    }
    for (const match of text.matchAll(CLAUSE_ID)) add("clause-id", match[0]);
  });
  return found;
}
