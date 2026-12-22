/**
 * Every relative link in the tracked Markdown resolves to a tracked file or directory, so a change that moves or
 * deletes a file retargets the links to it in the same pull request.
 *
 * What is read: every tracked file whose path ends in `.md`, as `git ls-files` lists it.
 *
 * The reading rules, per line (lines split on `\r?\n`, so a CRLF checkout reads the same links, and a carriage return
 * with no line feed is refused by file and line):
 * - a link is an inline link or image `[text](target ...)` or `![alt](target ...)`, an angle-bracket target
 *   `(<target>)`, a reference definition `[label]: target`, or an HTML `href="..."` or `src="..."` attribute;
 *   an image nested in a link's text, as in a linked badge `[![alt](image)](target)`, is read besides the link;
 * - which lines are prose is read by `markdownBlocks` of `tests/helpers/markdown-anchors.ts`, from comrak's parse of
 *   the whole document, as GitHub renders it: the lines of front matter and of a fenced or indented code block are
 *   not read; in an HTML block only the `href` and `src` attributes of its tags are read, its comments and the text
 *   between its tags left out, as GitHub renders no Markdown link there and renders the HTML tags, inside `<pre>`,
 *   `<script>`, `<style>` and `<textarea>` too;
 *   an unclosed front matter, code fence or HTML comment of an HTML block is refused by file (and the line the fence
 *   or the comment opened on), since it would hide every link after it;
 * - an inline code span and an HTML comment are blanked before a line outside an HTML block is read, whichever opens
 *   first, and a `<!--` in a code span, after a backslash, in a tag's attribute or never closed on its line is text;
 *   a comment that holds a `|` or a `)` it does not open is read as text too, links included, since its `<!--` may
 *   stand in a link's title or target or in a table cell, where GitHub keeps the links after it live;
 * - a link split over two lines, or a code span or a comment that spans lines, is read per line, and a code span
 *   is read across the cells of a table row and from a backtick in a link's title: this is a line reader, not a CommonMark parser;
 * - a target with a URI scheme (`https:`, `mailto:`), a protocol-relative `//` target and an anchor alone are not
 *   relative; a relative target loses its `#anchor` and `?query` for resolution (its anchor is checked apart, below)
 *   and is percent-decoded, and a malformed escape is refused by file and line.
 *
 * A target resolves against its file's directory with `path.posix`, a leading `/` against the repository root (as
 * GitHub reads it), and is live when it names a tracked file or a directory that holds one. Resolution is against the
 * tracked list, never the disk, so a wrong-case name fails on macOS and Windows as on Linux, and an untracked local
 * file never passes. A path that leaves the root is dead.
 *
 * A link to this repository's main branch, `https://github.com/libredb/libredb-studio/blob/main/<path>` or
 * `.../tree/main/<path>`, is read by the same link reader and names a path in the same tree: it loses its anchor and
 * query, is percent-decoded and resolves against the root. The repository's root URL names the root, and its anchor
 * names one of README.md, which GitHub shows there, except `#readme`, GitHub's own anchor of that section. A bare URL
 * that is not a link target is not read here; `tests/helpers/document-citation.ts` reads its anchor.
 *
 * A link's `#anchor` names an anchor of its document, as `tests/helpers/markdown-anchors.ts` computes GitHub's: an
 * anchor alone against its own file, a relative target or a link to this repository's main branch against the
 * tracked Markdown file it names. The anchor is percent-decoded and compared as written, so a wrong-case anchor
 * fails, and so does one that does not decode, which names no anchor. An empty anchor, an anchor into a file that is
 * not Markdown (a `#L10` line anchor) and an anchor of a target that names no tracked file (the dead link tests above
 * refuse that one) are not checked.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { decodedAnchor } from "../helpers/document-citation";
import { markdownAnchors, markdownBlocks } from "../helpers/markdown-anchors";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = path.resolve(import.meta.dir, "../..");

// The bound of the two whole-tree link tests, which parse every tracked Markdown file with comrak: as one of four
// copies of this file on one core with coverage, three times, the relative link test took 1.23 s to 1.27 s and the
// main-branch link test 0.97 s to 1.01 s. 40 s is the bound the other scans that pass platformTimeoutMs set: it leaves
// CI's slower runners a wide margin, and doubled on Windows stays above the 60 s the runner gives every test there.
const WHOLE_TREE_BOUND = platformTimeoutMs(40_000);

interface Link {
  readonly line: number;
  readonly target: string;
}

/**
 * What a prose line holds that is read whole, the first to open winning: an escaped character, an HTML tag, which holds
 * no backtick outside its quoted values, a code span, a run of backticks that no run of its length closes, and an HTML
 * comment. A comment is one only when a `-->` that no hyphen precedes closes it on the line, and it ends where the
 * browser ends it: at `<!-->`, `<!--->`, or the first `-->` or `--!>`. One that holds a `|` or a `)` it does not open is
 * not read as one (the module docblock).
 */
const INLINE_UNIT =
  /\\[!-/:-@[-`{-~]|<\/?[a-z](?:"[^"]*"|'[^']*'|[^'"<>`])*>|(`+)(?!`)(?:.*?[^`])?\1(?!`)|`+|<!--(?:-?>|(?=-->|.*?[^-]-->)(?:[^)|]|\([^()|]*\))*?--!?>)/gi;
const INLINE = /!?\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*(<[^>]*>|[^)\s]+)/g;
const NESTED_IMAGE = /!\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)/g;
const REFERENCE = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/g;
const HTML = /\b(?:href|src)\s*=\s*["']([^"']*)["']/g;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Every link target `text` holds outside code, by line, under the reading rules of the module docblock. */
function readLinks(file: string, text: string): Link[] {
  const links: Link[] = [];
  const blocks = markdownBlocks(file, text);
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    const kind = blocks.lines[index];
    if (kind === "none") continue;
    const push = (raw: string) =>
      links.push({ line, target: raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw });
    if (kind === "html") {
      for (const match of blocks.markup[index].matchAll(HTML)) push(match[1]);
      continue;
    }
    const scanned = lines[index].replace(INLINE_UNIT, (unit, ticks?: string) =>
      ticks !== undefined || unit.startsWith("<!--") ? " ".repeat(unit.length) : unit,
    );
    for (const match of scanned.matchAll(INLINE)) {
      push(match[2]);
      for (const nested of match[1].matchAll(NESTED_IMAGE)) push(nested[1]);
    }
    for (const match of scanned.matchAll(REFERENCE)) push(match[1]);
    for (const match of scanned.matchAll(HTML)) push(match[1]);
  }
  return links;
}

/** The path a relative target names, decoded and without its anchor or query; null for a target that is not relative. */
function relativePath(file: string, link: Link): string | null {
  const { target } = link;
  if (target === "" || target.startsWith("#") || target.startsWith("//") || SCHEME.test(target)) return null;
  const bare = target.split(/[#?]/, 1)[0];
  if (bare === "") return null;
  try {
    return decodeURIComponent(bare);
  } catch {
    throw new Error(`${file}: line ${link.line} ${target} holds a malformed percent escape`);
  }
}

/** The repository path the relative `target` in `file` names, normalized; it starts with `..` when it leaves the root. */
function resolvedPath(file: string, target: string): string {
  const resolved = target.startsWith("/")
    ? path.posix.normalize(target.replace(/^\/+/, "") || ".")
    : path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
  return resolved.replace(/\/$/, "") || ".";
}

/** Whether `target` in `file` names a tracked file, or a directory holding one, of `tracked`. */
function resolvesIn(tracked: readonly string[]): (file: string, target: string) => boolean {
  const files = new Set(tracked);
  const directories = new Set<string>(["."]);
  for (const name of tracked) {
    const parts = name.split("/");
    for (let end = 1; end < parts.length; end++) directories.add(parts.slice(0, end).join("/"));
  }
  return (file, target) => {
    const inside = resolvedPath(file, target);
    if (inside === ".." || inside.startsWith("../")) return false;
    return files.has(inside) || directories.has(inside);
  };
}

const MAIN_BRANCH = /^https:\/\/github\.com\/libredb\/libredb-studio(?:\/(?:blob|tree)\/main\/([^#?]*)|\/?(?=[#?]|$))/;

/**
 * The repository path a link to this repository's main branch names, decoded, and the empty path for the
 * repository's root; null for any other target.
 */
function mainBranchPath(file: string, link: Link): string | null {
  const match = MAIN_BRANCH.exec(link.target);
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    throw new Error(`${file}: line ${link.line} ${link.target} holds a malformed percent escape`);
  }
}

/** Each link of `files` to this repository's main branch that names no tracked path, as `<file>: line <n> <target>`. */
function deadMainBranchLinks(
  files: readonly string[],
  tracked: readonly string[],
  read: (file: string) => string,
): string[] {
  const resolves = resolvesIn(tracked);
  return files.flatMap((file) =>
    readLinks(file, read(file)).flatMap((link) => {
      const target = mainBranchPath(file, link);
      return target === null || resolves(file, `/${target}`) ? [] : [`${file}: line ${link.line} ${link.target}`];
    }),
  );
}

/**
 * The tracked Markdown document a link's anchor points into, and the anchor percent-decoded (null when it does not
 * decode, so it names no anchor of the document); null for a link without an anchor or with an empty one, into a file
 * that is not Markdown, or whose target names no tracked file.
 */
function linkAnchor(
  file: string,
  link: Link,
  tracked: readonly string[],
): { readonly document: string; readonly anchor: string | null } | null {
  const at = link.target.indexOf("#");
  if (at === -1 || at === link.target.length - 1) return null;
  const anchor = decodedAnchor(link.target.slice(at + 1));
  if (link.target.startsWith("#")) return { document: file, anchor };
  const main = mainBranchPath(file, link);
  if (main === "")
    return anchor !== "readme" && tracked.includes("README.md") ? { document: "README.md", anchor } : null;
  const target = main === null ? relativePath(file, link) : `/${main}`;
  if (target === null) return null;
  const document = resolvedPath(file, target);
  return document.endsWith(".md") && tracked.includes(document) ? { document, anchor } : null;
}

/** Each link of `files` whose anchor its tracked Markdown document does not have, as `<file>: line <n> <target>`. */
function missingAnchors(
  files: readonly string[],
  tracked: readonly string[],
  read: (file: string) => string,
): string[] {
  const anchors = new Map<string, ReadonlySet<string>>();
  const anchorsOf = (document: string): ReadonlySet<string> => {
    let found = anchors.get(document);
    if (found === undefined) {
      found = markdownAnchors(document, read(document));
      anchors.set(document, found);
    }
    return found;
  };
  return files.flatMap((file) =>
    readLinks(file, read(file)).flatMap((link) => {
      const target = linkAnchor(file, link, tracked);
      return target === null || (target.anchor !== null && anchorsOf(target.document).has(target.anchor))
        ? []
        : [`${file}: line ${link.line} ${link.target}`];
    }),
  );
}

/** Each dead relative link of `files` as `<file>: line <n> <target>`. */
function deadLinks(files: readonly string[], tracked: readonly string[], read: (file: string) => string): string[] {
  const resolves = resolvesIn(tracked);
  return files.flatMap((file) =>
    readLinks(file, read(file)).flatMap((link) => {
      const target = relativePath(file, link);
      return target === null || resolves(file, target) ? [] : [`${file}: line ${link.line} ${link.target}`];
    }),
  );
}

describe("relative links in the tracked Markdown", () => {
  test(
    "every relative link in the tracked Markdown resolves to a tracked file",
    () => {
      const tracked = trackedFiles(ROOT);
      const markdown = tracked.filter((file) => file.endsWith(".md"));
      const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
      expect(readLinks("AGENTS.md", read("AGENTS.md")).map((link) => link.target)).toContain("docs/DISTRIBUTION.md");

      expect(deadLinks(markdown, tracked, read), "dead relative links: fix or remove each link").toEqual([]);
    },
    WHOLE_TREE_BOUND,
  );
});

describe("absolute links in the tracked Markdown", () => {
  test(
    "every link to this repository's main branch in the tracked Markdown names a tracked file",
    () => {
      const tracked = trackedFiles(ROOT);
      const markdown = tracked.filter((file) => file.endsWith(".md"));
      const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
      expect(
        deadMainBranchLinks(markdown, tracked, read),
        "links to this repository's main branch that name no tracked file: fix or remove each link",
      ).toEqual([]);
    },
    WHOLE_TREE_BOUND,
  );
});

describe("anchors in the tracked Markdown", () => {
  test("every link with an anchor into a tracked Markdown document names an anchor of that document", () => {
    const tracked = trackedFiles(ROOT);
    const markdown = tracked.filter((file) => file.endsWith(".md"));
    const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
    expect(markdown.length, "the tracked Markdown is listed, so the check has files to read").toBeGreaterThan(0);
    const checked = markdown.flatMap((file) =>
      readLinks(file, read(file)).filter((link) => linkAnchor(file, link, tracked) !== null),
    );
    expect(checked.length, "the tracked Markdown holds links with an anchor, so the check reads them").toBeGreaterThan(
      0,
    );
    expect(
      missingAnchors(markdown, tracked, read),
      "links to an anchor their document does not have: point each at the heading the document has now",
    ).toEqual([]);
  }, 60_000);
});

describe("the link reader finds each link form and nothing else", () => {
  test.each([
    ["an inline link", "see [the guide](guide.md) here", "guide.md"],
    ["an image", "![a diagram](img/a.png)", "img/a.png"],
    ["a link with a title", '[x](a.md "A title")', "a.md"],
    ["an angle-bracket target", "[x](<a b.md>)", "a b.md"],
    ["a reference definition", "[label]: ./ref.md", "./ref.md"],
    ["an HTML href", '<a href="docs/a.md">a</a>', "docs/a.md"],
    ["an HTML src", "<img src='logo.png' />", "logo.png"],
  ])("finds %s", (_name, text, target) => {
    expect(readLinks("x.md", text)).toEqual([{ line: 1, target }]);
  });

  test.each([
    ["a percent-encoded path, decoded", "[x](a%20b.md)", "a b.md"],
    ["a target with an anchor, stripped", "[x](a.md#a-heading)", "a.md"],
    ["a target with a query, stripped", "[x](a.md?plain=1)", "a.md"],
  ])("reads %s", (_name, text, target) => {
    const [link] = readLinks("x.md", text);
    expect(relativePath("x.md", link)).toBe(target);
  });

  test.each([
    ["an https target", "[x](https://example.com/a.md)"],
    ["a mailto target", "[x](mailto:someone@example.com)"],
    ["a protocol-relative target", "[x](//example.com/a.md)"],
    ["an anchor alone", "[x](#a-heading)"],
  ])("does not take %s as relative", (_name, text) => {
    const [link] = readLinks("x.md", text);
    expect(relativePath("x.md", link)).toBeNull();
  });

  test.each([
    ["inside a backtick fence", "```md\n[x](gone.md)\n```"],
    ["inside a tilde fence", "~~~\n[x](gone.md)\n~~~"],
    ["inside a fence indented in a list item", "1. item\n\n        ```ts\n        [x](gone.md)\n        ```"],
    ["inside an inline code span", "write `[x](gone.md)` for a link"],
    ["inside front matter", '---\nsee: "[a](gone-front.md)"\n---'],
    ["inside a <pre> block", "<pre>\n[x](gone-pre.md)\n</pre>"],
    ["inside an HTML comment", "<!--\n[x](gone.md) <a href='gone.md'>\n-->"],
    ["inside an HTML comment followed by white space", "<!-- <a href='gone.md'> -->  \n"],
    ["inside an indented code block", "text\n\n    [x](gone.md)"],
    // Held to GitHub's rendering on 2026-12-22.
    ["in escaped tag text inside a <pre> block", '<pre>\n&lt;a href="escaped.md"&gt;\n</pre>'],
  ])("finds no link %s", (_name, text) => {
    expect(readLinks("x.md", text)).toEqual([]);
  });

  test.each([
    [
      "inside a <pre> block, and no Markdown link",
      '<pre>\n<a href="real-in-pre.md">x</a> [m](md-in-pre.md)\n</pre>',
      [{ line: 2, target: "real-in-pre.md" }],
    ],
    [
      "inside a <script> block",
      "<script>\nconst a = \"<a href='gone.md'>\";\n</script>",
      [{ line: 2, target: "gone.md" }],
    ],
    [
      "inside a <style> block",
      "<style>\na { color: red } <a href='in-style.md'>s</a>\n</style>",
      [{ line: 2, target: "in-style.md" }],
    ],
    [
      "inside a <textarea> block, and no Markdown link",
      "<textarea>\n<a href='in-textarea.md'>t</a> [m](md-in-textarea.md)\n</textarea>",
      [{ line: 2, target: "in-textarea.md" }],
    ],
    [
      "after a comment's closing on its line, and no Markdown link",
      '<!-- c --> <a href="after-comment.md">x</a> [t](text-after-comment.md)',
      [{ line: 1, target: "after-comment.md" }],
    ],
    [
      "after a comment of several lines, on its closing line",
      '<!--\nnote\n--> <a href="after-multiline-comment.md">y</a>',
      [{ line: 3, target: "after-multiline-comment.md" }],
    ],
    [
      "between two comments on one line",
      '<!-- a --> <a href="between-comments.md">x</a> <!-- b -->',
      [{ line: 1, target: "between-comments.md" }],
    ],
    // Held to GitHub's rendering on 2026-12-22.
    [
      "beside a comment in an HTML block that holds a tag, and not the href inside the comment",
      '<div>\n<!-- <a href="in-comment.md">x</a> -->\n<a href="real.md">y</a>\n</div>',
      [{ line: 3, target: "real.md" }],
    ],
    [
      "beside a comment in an HTML block in a block quote, and not the href inside the comment",
      '> <div>\n> <!-- <a href="in-quoted-comment.md">x</a>\n> --> <a\n> href="quoted.md">y</a>',
      [{ line: 4, target: "quoted.md" }],
    ],
    [
      "after the comments <!-->, <!---> and one that --!> ends",
      '<!--> <a href="after-abrupt.md">x</a> -->\n\n<!---> <a href="after-abrupt2.md">y</a> -->\n\n<!-- a --!> <a href="after-bang.md">z</a> -->',
      [
        { line: 1, target: "after-abrupt.md" },
        { line: 3, target: "after-abrupt2.md" },
        { line: 5, target: "after-bang.md" },
      ],
    ],
    [
      "after a comment opened inside a comment, which the first --> ends",
      '<!-- a <!-- b --> <a href="after-nested.md">x</a> -->',
      [{ line: 1, target: "after-nested.md" }],
    ],
    [
      "after a processing instruction, a CDATA section and a declaration in an HTML block, which GitHub drops",
      '<div>\n<?xml ?> <a href="after-instruction.md">x</a>\n<![CDATA[ c ]]> <a href="after-cdata.md">y</a>\n<!foo> <a href="after-declaration.md">z</a>\n</div>',
      [
        { line: 2, target: "after-instruction.md" },
        { line: 3, target: "after-cdata.md" },
        { line: 4, target: "after-declaration.md" },
      ],
    ],
    [
      "inside a <pre> block never closed, before a blank line that ends the file",
      'text\n\n<pre>\n<a href="in-open-pre.md">y</a>\n\n',
      [{ line: 4, target: "in-open-pre.md" }],
    ],
    [
      "inside a <pre> block never closed in a block quote, before blank quote lines that end the file",
      '> <pre>\n> <a href="in-open-pre.md">y</a>\n>\n> \n',
      [{ line: 2, target: "in-open-pre.md" }],
    ],
    [
      "inside a <pre> block never closed in a list item, before a blank line and one of white space that end the file",
      '- <pre>\n  <a href="in-open-pre.md">y</a>\n\n  \n',
      [{ line: 2, target: "in-open-pre.md" }],
    ],
    [
      "inside a <pre> block its list item ends, before a blank line and a paragraph, whose link is read too",
      '- <pre>\n  <a href="in-item-pre.md">y</a>\n\npara [z](after-item.md)\n',
      [
        { line: 2, target: "in-item-pre.md" },
        { line: 4, target: "after-item.md" },
      ],
    ],
  ])("reads the href GitHub renders as a link %s", (_name, text, links) => {
    expect(readLinks("x.md", text)).toEqual(links);
  });

  test("finds no link in a block of comments alone, as GitHub drops it", () => {
    expect(readLinks("x.md", '<!-- a --> <!-- <a href="in-second-comment.md">x</a> -->')).toEqual([]);
  });

  // Held to GitHub's rendering on 2026-12-22.
  test.each([
    ["an href inside it", 'text <!-- <a href="x.md">x</a> --> more', []],
    ["a Markdown link inside it", "text <!-- [x](x.md) --> more", []],
    ["a link after it", "text <!-- a --> [y](y.md)", ["y.md"]],
    ["a link whose text holds it", "[a <!-- b --> c](y.md)", ["y.md"]],
    ["a comment that holds a backtick, before a link", "text <!-- ` --> [y](y.md) ` b", ["y.md"]],
    ["a comment opened inside it, which the first --> ends", "t <!-- a <!-- b --> [y](y.md) --> m", ["y.md"]],
    ["the comments <!--> and <!--->", "t <!--> [y](y.md) --> <!---> [z](z.md) -->", ["y.md", "z.md"]],
    ["the comment <!---->", "t <!----> [y](y.md) -->", ["y.md"]],
    ["a comment that --!> ends", 't <!-- a --!> <a href="y.md">y</a> --> m', ["y.md"]],
  ])("reads a comment on a prose line as GitHub does: %s", (_name, text, targets) => {
    expect(readLinks("x.md", text)).toEqual(targets.map((target) => ({ line: 1, target })));
  });

  // Held to GitHub's rendering on 2026-12-22.
  test.each([
    ["in a code span", "write `<!--` then [y](y.md) and `-->` end"],
    ["after a backslash", "text \\<!-- [y](y.md) --> more"],
    ["in a tag's attribute", 'text <b title="<!--">t</b> [y](y.md) -->'],
    ["never closed on its line", "text <!-- [y](y.md) more"],
    ["whose only --> follows a hyphen", "text <!-- [y](y.md) ---> more"],
  ])("a <!-- %s is text, so the link after it is read", (_name, text) => {
    expect(readLinks("x.md", text)).toEqual([{ line: 1, target: "y.md" }]);
  });

  test("a backtick after a backslash opens no code span, so the link after it is read", () => {
    expect(readLinks("x.md", "a \\` [y](y.md) \\` b")).toEqual([{ line: 1, target: "y.md" }]);
  });

  // Held to GitHub's rendering on 2026-12-22: a tag holds no backtick outside its quoted values.
  test.each([
    ["is live before a code span that holds a >", "When n <m, write `a > b`; then [y](y.md) and `c`.", ["y.md"]],
    ["is live after a < and a lone backtick", "Pass <name `x -> y`; see [y](y.md) or `z`.", ["y.md"]],
    ["stands in a code span before a >", "When n <m, write `[x](x.md)` for x > y.", []],
    ["follows a quoted attribute that holds a > and a backtick", "a <b title='> `'> [y](y.md) ` c", ["y.md"]],
    ["follows an upper-case tag that holds a backtick", 'a <B title="`"> [y](y.md) ` c', ["y.md"]],
  ])(
    "a < before a letter opens a tag only when one closes, so a link that %s is read as on GitHub",
    (_n, text, live) => {
      expect(readLinks("x.md", text)).toEqual(live.map((target) => ({ line: 1, target })));
    },
  );

  // Held to GitHub's rendering on 2026-12-22.
  test.each(["Use `` as in [y](y.md) or `x`.", "a ``` b [y](y.md) ` c", "a ` b [y](y.md) `` c"])(
    "a run of backticks with no closing run of its length is text, so the link after it is read: %s",
    (text) => {
      expect(readLinks("x.md", text)).toEqual([{ line: 1, target: "y.md" }]);
    },
  );

  test("known gap: a lone backtick in a link's title opens a code span, which hides a link before the next backtick", () => {
    expect(readLinks("x.md", "[m](m.md '`') and [y](y.md) or ` b")).toEqual([{ line: 1, target: "m.md" }]);
  });

  test("a backtick in a target that opens no code span stays in the target", () => {
    expect(readLinks("x.md", "[y](a`b.md)")).toEqual([{ line: 1, target: "a`b.md" }]);
  });

  // GitHub renders y.md as a live link in each, since the <!-- stands in another link's title or target, or in a cell.
  test.each([
    ["a link's title", 'See [m](m.md "<!--") and [y](y.md), closed by -->.', ["m.md", "y.md"]],
    ["a link's title in parentheses", "See [m](m.md (<!--)) and [y](y.md), closed by -->.", ["m.md", "y.md"]],
    ["a link's target", "See [m](m<!--.md) and [y](y.md), closed by -->.", ["m<!--.md", "y.md"]],
    ["another cell of a row", "| a <!-- | [y](y.md) | --> |", ["y.md"]],
  ])("a <!-- in %s hides no link before the next -->", (_name, text, targets) => {
    expect(readLinks("x.md", text)).toEqual(targets.map((target) => ({ line: 1, target })));
  });

  test("known gap: a link in a comment that also holds a | or a ) it does not open is read, though GitHub hides it", () => {
    expect(readLinks("x.md", "text <!-- a | [x](x.md) --> more")).toEqual([{ line: 1, target: "x.md" }]);
    expect(readLinks("x.md", "text <!-- a) [x](x.md) --> more")).toEqual([{ line: 1, target: "x.md" }]);
  });

  test("known gap: a comment that spans lines on prose lines is read per line, so the link inside it is read", () => {
    expect(readLinks("x.md", "text <!-- a\n[x](x.md)\nb --> [y](y.md)")).toEqual([
      { line: 2, target: "x.md" },
      { line: 3, target: "y.md" },
    ]);
  });

  test("reads the line after front matter and after a <pre> block", () => {
    expect(readLinks("x.md", '---\nsee: "[a](gone-front.md)"\n---\n[x](after.md)')).toEqual([
      { line: 4, target: "after.md" },
    ]);
    expect(readLinks("x.md", "<pre>\n[x](gone-pre.md)\n</pre>\n\n[x](after.md)")).toEqual([
      { line: 5, target: "after.md" },
    ]);
  });

  test("reads only the href and src attributes of any other HTML block, as GitHub renders no Markdown link in one", () => {
    expect(readLinks("x.md", '<p align="center">\n  <a href="a.md">[x](gone.md)</a> <img src="b.png">\n</p>')).toEqual([
      { line: 2, target: "a.md" },
      { line: 2, target: "b.png" },
    ]);
  });

  test("finds an image nested in a link's text as well as the link", () => {
    expect(readLinks("x.md", "[![badge](img/gone.svg)](https://example.com)")).toEqual([
      { line: 1, target: "https://example.com" },
      { line: 1, target: "img/gone.svg" },
    ]);
  });

  test("reads the line after a closed fence, and a backtick line whose info string holds a backtick opens no fence", () => {
    expect(readLinks("x.md", "```\ncode\n```\n[x](after.md)")).toEqual([{ line: 4, target: "after.md" }]);
    expect(readLinks("x.md", "```\n```\n[x](after.md)")).toEqual([{ line: 3, target: "after.md" }]);
    expect(readLinks("x.md", "```a`b\n[x](after.md)")).toEqual([{ line: 2, target: "after.md" }]);
  });

  test("reads a CRLF text as it reads an LF one", () => {
    expect(readLinks("x.md", "a\r\n[x](b.md)\r\n")).toEqual([{ line: 2, target: "b.md" }]);
    expect(readLinks("x.md", "<!-- <a href='gone.md'> -->\r\n\r\n[x](b.md)\r\n")).toEqual([
      { line: 3, target: "b.md" },
    ]);
  });

  test("an unclosed front matter is refused by file", () => {
    expect(() => readLinks("docs/x.md", "---\ntitle: x\n[x](a.md)\n")).toThrow(
      "docs/x.md: the front matter opened on line 1 is never closed",
    );
  });

  test.each([
    ["at the end of a file that ends in a newline", "text\n```ts\n[x](a.md)\n", 2],
    ["at the end of a file with no final newline", "text\n```ts\n[x](gone.md)\n[y](gone2.md)", 2],
    [
      "in a list item that the item ends",
      "1. step\n\n   ```sh\n   # not a heading\n   [x](in-code.md)\n\nAfter [y](ok.md)\n",
      3,
    ],
    // Held to GitHub's rendering on 2026-12-22, which ends each fence with its list item.
    [
      "at the end of a file with no final newline, whose last line holds only the white space its list item strips",
      "1. step\n\n   ```sh\n   [x](in-code.md)\n   ",
      3,
    ],
    ["empty, in a list item that a blank line and a paragraph end", "- ```\n\npara [x](gone.md)\n", 1],
  ])("an unclosed code fence %s is refused by file and the line it opened on", (_name, text, line) => {
    expect(() => readLinks("docs/x.md", text)).toThrow(
      `docs/x.md: the code fence opened on line ${line} is never closed`,
    );
  });

  // GitHub renders an empty code block and then the link (2026-12-22). comrak-wasm 0.0.13 (comrak 0.59.0) writes a
  // `"` of a fence's info string into its XML unescaped, so the rest of the opening tag from the `>` on is read as the
  // block's text and the empty closed fence counts as unclosed.
  test("known gap: an empty closed fence whose info string holds a double quote followed later by > is refused as unclosed", () => {
    expect(() => readLinks("docs/x.md", '```html title="a">\n```\n\n[x](after.md)\n')).toThrow(
      "docs/x.md: the code fence opened on line 1 is never closed",
    );
  });

  // GitHub renders no link after any of these (2026-12-22): it drops what follows `<script/ >` and prints what follows
  // the others as text.
  test.each(["title", "textarea", "style", "xmp", "iframe", "noembed", "noframes", "script", "plaintext"])(
    "known gap: the href after a %s tag followed by a slash and a space in an HTML block is read",
    (name) => {
      expect(readLinks("x.md", `<div><${name}/ >\n<a href="after-slash.md">y</a></div>`)).toEqual([
        { line: 2, target: "after-slash.md" },
      ]);
    },
  );

  // Held to GitHub's rendering on 2026-12-22, which drops everything after each comment's opener.
  test.each([
    [
      "in an HTML block that a blank line ends",
      '<div>\n<!-- open <a href="in-open.md">x</a>\n\n[z](para.md)\n\n--> <a href="after.md">a</a>\n',
      2,
    ],
    ["at the end of a file", 'text\n\n<!-- note\n<a href="in-note.md">x</a>\n', 3],
    ["before a blank line that ends the file", 'text\n\n<!-- note\n<a href="in-note.md">x</a>\n\n', 3],
    ["before a line of white space that ends the file", "<!-- a\n  \n", 1],
    ["in a block quote, before blank quote lines that end the file", "> <!-- a\n>\n> \n", 1],
    ["in a list item, before blank lines that end the file", "- <!-- a\n\n  \n", 1],
  ])("an HTML comment never closed %s is refused by file and the line it opened on", (_name, text, line) => {
    expect(() => readLinks("docs/x.md", text)).toThrow(
      `docs/x.md: the HTML comment opened on line ${line} is never closed`,
    );
  });

  test("a carriage return with no line feed is refused by file and line", () => {
    expect(() => readLinks("docs/x.md", "# A\n\na\rb\n\n```\ncode\n```\n[x](gone.md)\n")).toThrow(
      "docs/x.md: line 3 holds a carriage return with no line feed",
    );
  });

  test("a malformed percent escape is refused by file and line", () => {
    const [link] = readLinks("docs/x.md", "\n[x](a%zz.md)");
    expect(() => relativePath("docs/x.md", link)).toThrow("docs/x.md: line 2 a%zz.md holds a malformed percent escape");
  });
});

describe("a link to this repository's main branch", () => {
  test("names the path after main, without its anchor or query and decoded, and the root as an empty path; any other URL names none", () => {
    const at = (target: string) => mainBranchPath("x.md", { line: 1, target });
    expect(at("https://github.com/libredb/libredb-studio#one-click-deploy")).toBe("");
    expect(at("https://github.com/libredb/libredb-studio/")).toBe("");
    expect(at("https://github.com/libredb/libredb-studio?tab=readme-ov-file#one-click-deploy")).toBe("");
    expect(at("https://github.com/libredb/libredb-studio/issues")).toBeNull();
    expect(at("https://github.com/libredb/libredb-studio-plugins#part")).toBeNull();
    expect(at("https://github.com/libredb/libredb-studio/blob/main/docs/A%20B.md#part")).toBe("docs/A B.md");
    expect(at("https://github.com/libredb/libredb-studio/tree/main/deploy/koyeb?x=1")).toBe("deploy/koyeb");
    expect(at("https://github.com/libredb/libredb-studio/blob/0.9.28/docs/A.md")).toBeNull();
    expect(at("https://github.com/libredb/other/blob/main/docs/A.md")).toBeNull();
    expect(at("docs/A.md")).toBeNull();
  });

  test("names each one that names no tracked file or directory by file, line and target", () => {
    const base = "https://github.com/libredb/libredb-studio";
    const texts: Record<string, string> = {
      "deploy/a.md": `[ok](${base}/blob/main/docs/b.md)\n[dir](${base}/tree/main/docs)\n[gone](${base}/tree/main/docs/gone)`,
    };
    expect(deadMainBranchLinks(["deploy/a.md"], ["deploy/a.md", "docs/b.md"], (file) => texts[file])).toEqual([
      `deploy/a.md: line 3 ${base}/tree/main/docs/gone`,
    ]);
  });
});

describe("a link target resolves", () => {
  test("against its file's directory, a leading slash against the root, and a directory when a tracked file lies under it; a path that leaves the root, an untracked file and a wrong-case name do not", () => {
    const resolves = resolvesIn(["README.md", "docs/GUIDE.md", "docs/sub/deep.md", "packages/p/docs/p.md"]);
    expect(resolves("docs/GUIDE.md", "sub/deep.md")).toBe(true);
    expect(resolves("docs/GUIDE.md", "../packages/p/docs/p.md")).toBe(true);
    expect(resolves("docs/sub/deep.md", "/README.md")).toBe(true);
    expect(resolves("docs/GUIDE.md", "sub/")).toBe(true);
    expect(resolves("docs/GUIDE.md", "../packages/p")).toBe(true);
    expect(resolves("README.md", "./")).toBe(true);
    expect(resolves("docs/GUIDE.md", "../../outside.md")).toBe(false);
    expect(resolves("docs/GUIDE.md", "untracked.md")).toBe(false);
    expect(resolves("docs/GUIDE.md", "guide.md")).toBe(false);
    expect(resolves("README.md", "docs/empty/")).toBe(false);
  });

  test("names each dead link by file, line and target", () => {
    const texts: Record<string, string> = { "docs/a.md": "[ok](b.md)\n\n[gone](./c.md#part)", "docs/b.md": "" };
    expect(deadLinks(["docs/a.md"], ["docs/a.md", "docs/b.md"], (file) => texts[file])).toEqual([
      "docs/a.md: line 3 ./c.md#part",
    ]);
  });
});

describe("a link's anchor", () => {
  const base = "https://github.com/libredb/libredb-studio";

  test("names its own file alone, a tracked Markdown file relative or on this repository's main branch, decoded", () => {
    const tracked = ["README.md", "docs/a.md", "docs/b.md", "src/x.ts"];
    const at = (target: string) => linkAnchor("docs/a.md", { line: 1, target }, tracked);
    expect(at("#part")).toEqual({ document: "docs/a.md", anchor: "part" });
    expect(at(`${base}#one-click-deploy`)).toEqual({ document: "README.md", anchor: "one-click-deploy" });
    expect(at(`${base}/#one-click-deploy`)).toEqual({ document: "README.md", anchor: "one-click-deploy" });
    expect(at(`${base}?tab=readme-ov-file#one-click-deploy`)).toEqual({
      document: "README.md",
      anchor: "one-click-deploy",
    });
    expect(at("b.md#part-two")).toEqual({ document: "docs/b.md", anchor: "part-two" });
    expect(at("./b.md?plain=1#part")).toEqual({ document: "docs/b.md", anchor: "part" });
    expect(at(`${base}/blob/main/docs/b.md#%E5%BF%AB%E9%80%9F`)).toEqual({ document: "docs/b.md", anchor: "快速" });
  });

  test("names nothing for no anchor, an empty one, GitHub's own readme anchor, a non-Markdown file, an untracked file or any other URL", () => {
    const tracked = ["README.md", "docs/a.md", "src/x.ts"];
    const at = (target: string) => linkAnchor("docs/a.md", { line: 1, target }, tracked);
    expect(at(`${base}#readme`)).toBeNull();
    expect(linkAnchor("docs/a.md", { line: 1, target: `${base}#part` }, ["docs/a.md"])).toBeNull();
    expect(at("b.md")).toBeNull();
    expect(at("#")).toBeNull();
    expect(at("../src/x.ts#L10")).toBeNull();
    expect(at("gone.md#part")).toBeNull();
    expect(at(`${base}/blob/0.9.28/docs/a.md#part`)).toBeNull();
    expect(at("https://example.com/a.md#part")).toBeNull();
  });

  test("an anchor that does not decode names no anchor of its document", () => {
    expect(linkAnchor("docs/a.md", { line: 3, target: "#a%zz" }, ["docs/a.md"])).toEqual({
      document: "docs/a.md",
      anchor: null,
    });
  });

  test("names each link to an anchor its document does not have by file, line and target", () => {
    const texts: Record<string, string> = {
      "docs/a.md":
        "# Intro\n\n[ok](#intro)\n[gone](#outro)\n[ok](b.md#setup--run)\n[gone](b.md#Setup--run)\n[bad](#intro%zz)",
      "docs/b.md": `## Setup & run\n[ok](${base}/blob/main/docs/a.md#intro)\n[gone](${base}/blob/main/docs/a.md#intro-1)`,
    };
    expect(missingAnchors(["docs/a.md", "docs/b.md"], ["docs/a.md", "docs/b.md"], (file) => texts[file])).toEqual([
      "docs/a.md: line 4 #outro",
      "docs/a.md: line 6 b.md#Setup--run",
      "docs/a.md: line 7 #intro%zz",
      `docs/b.md: line 3 ${base}/blob/main/docs/a.md#intro-1`,
    ]);
  });
});
