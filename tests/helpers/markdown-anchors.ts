/**
 * The anchors GitHub generates for a Markdown document, so a link or a citation that names `<document>#<anchor>` can
 * be checked without a network call. `tests/unit/markdown-anchors.test.ts` holds each rule to an anchor GitHub
 * rendered for a file of this repository (`gh api repos/libredb/libredb-studio/contents/<path> -H "Accept:
 * application/vnd.github.html"`, whose headings carry `id="user-content-<anchor>"`).
 *
 * The reading rules, per line (lines split on `\r?\n`, so a CRLF checkout reads the same anchors):
 * - lines inside a fenced code block are not read, under the fence rule of `tests/unit/doc-links.test.ts`: the fence
 *   opens with three or more backticks or tildes at any indentation and closes with the same character, at least as
 *   long, with nothing after it; a backtick opener whose info string holds a backtick is not a fence; an unclosed
 *   fence is refused by file and line;
 * - an HTML comment is not read: a line that opens one (`<!--` after at most three spaces) and every line up to the
 *   one that closes it (`-->`) are an HTML block, which holds no Markdown heading, and the comment's own text holds
 *   no anchor;
 * - a Markdown heading is an ATX heading: at most three spaces, one to six `#`, then a space, a tab or the line end
 *   (CommonMark); a closing run of `#` drops only after a space or a tab. No tracked document uses a setext heading
 *   (a text line underlined with `=` or `-`; measured 2026-12-20: every such pair is a YAML front matter end or an
 *   empty list item), and a heading nested in a block quote or past a list item's indentation is not read either;
 *   a link to one fails the check rather than passing it;
 * - an HTML heading `<h1>` to `<h6>` outside code gets an anchor as a Markdown heading does (GitHub gives the
 *   centred `<h1>` of README.md the anchor `libredb-studio`); one that does not close on its own line is refused;
 * - an explicit anchor is the `name` or `id` attribute of an HTML tag outside code and comments, as written.
 *
 * A heading's text is what GitHub renders: a code span keeps its content as written; a link keeps its text and loses
 * its destination; an image contributes nothing, since its alt text is an attribute and not text (so a heading
 * `![logo](x.png) Features` reads ` Features`); emphasis, strong emphasis and strikethrough lose their delimiters,
 * under the CommonMark flanking rules (an intraword `_`, as in `helm_release`, is text); an HTML tag and an inline
 * comment drop and the text between tags stays; a backslash escape and an entity resolve outside code spans; an
 * autolink is its URL. A named entity outside `ENTITIES` is refused by file and line, since guessing it would invent
 * an anchor. An emoji shortcode (`:rocket:`) is not resolved. On 2026-12-20 every heading anchor of every tracked
 * Markdown file matched GitHub's rendering of main, in order; no tracked heading held an image, an entity, an
 * autolink or a shortcode and no document held an explicit anchor, so those rules stand on CommonMark and are not
 * yet held to GitHub's own output.
 *
 * The slug is github-slugger's: the text in lower case, every character that is not a letter, a mark, a number, a
 * connector punctuation (`_`), a space or a hyphen removed, each space made a hyphen, hyphens not collapsed. A
 * repeated slug takes `-1`, `-2` and so on in document order, passing over a suffix an earlier heading already
 * holds, so `Foo`, `Foo`, `Foo-1` give `foo`, `foo-1`, `foo-1-1`. Explicit anchors stand beside the heading anchors
 * and do not take part in the numbering.
 */

interface ProseLine {
  /** One-based line of the file. */
  readonly line: number;
  /** The line as written. */
  readonly raw: string;
  /** The line with its code spans and its HTML comments blanked. */
  readonly visible: string;
  /** True when the line is part of an HTML comment block, which holds no Markdown heading. */
  readonly htmlBlock: boolean;
}

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const CODE_SPAN = /(`+)(?:.*?[^`])?\1(?!`)/g;
const COMMENT = /<!--[\s\S]*?-->/g;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const CLOSING_RUN = /(?:^|[ \t]+)#+[ \t]*$/;
const HTML_HEADING = /<h([1-6])\b[^>]*>/gi;
const TAG = /<[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g;
const ANCHOR_ATTRIBUTE = /(?:^|\s)(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const blank = (text: string): string => " ".repeat(text.length);

/** Every line of `source` outside fenced code, under the reading rules of the module docblock. */
function proseLines(file: string, source: string): ProseLine[] {
  const lines: ProseLine[] = [];
  let fence: { readonly marker: string; readonly line: number } | null = null;
  let comment = false;
  const raws = source.split(/\r?\n/);
  for (let index = 0; index < raws.length; index++) {
    const line = index + 1;
    const raw = raws[index];
    let rest = raw;
    let htmlBlock = comment;
    if (comment) {
      const end = raw.indexOf("-->");
      if (end === -1) {
        lines.push({ line, raw, visible: blank(raw), htmlBlock });
        continue;
      }
      comment = false;
      rest = blank(raw.slice(0, end + 3)) + raw.slice(end + 3);
    } else {
      const opener = FENCE.exec(raw);
      if (fence !== null) {
        const closes =
          opener !== null &&
          opener[1][0] === fence.marker[0] &&
          opener[1].length >= fence.marker.length &&
          opener[2].trim() === "";
        if (closes) fence = null;
        continue;
      }
      if (opener !== null && !(opener[1].startsWith("`") && opener[2].includes("`"))) {
        fence = { marker: opener[1], line };
        continue;
      }
      if (/^ {0,3}<!--/.test(raw)) htmlBlock = true;
    }
    let visible = rest.replace(CODE_SPAN, blank).replace(COMMENT, blank);
    const open = visible.indexOf("<!--");
    if (open !== -1) {
      visible = visible.slice(0, open) + blank(visible.slice(open));
      comment = true;
    }
    lines.push({ line, raw, visible, htmlBlock });
  }
  if (fence !== null) throw new Error(`${file}: the code fence opened on line ${fence.line} is never closed`);
  return lines;
}

/** The named entities a heading may hold; any other is refused rather than guessed. */
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  rarr: "\u2192",
  larr: "\u2190",
};

const ENTITY = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/;

/** The character an entity at the start of `text` stands for, with its length; null when `text` opens no entity. */
function entityAt(text: string, where: string): { readonly value: string; readonly length: number } | null {
  const match = ENTITY.exec(text);
  if (match === null) return null;
  const [whole, decimal, hex, name] = match;
  if (name !== undefined) {
    const value = ENTITIES[name];
    if (value === undefined) throw new Error(`${where} holds the entity ${whole}, which ENTITIES does not name`);
    return { value, length: whole.length };
  }
  const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
  const value = code === 0 || code > 0x10ffff ? "\ufffd" : String.fromCodePoint(code);
  return { value, length: whole.length };
}

/** The HTML text of `html`: its tags and comments dropped and its entities resolved. */
function htmlText(html: string, where: string): string {
  const bare = html.replace(COMMENT, "").replace(/<\/?[A-Za-z][^<>]*>/g, "");
  let text = "";
  for (let index = 0; index < bare.length; ) {
    const entity = bare[index] === "&" ? entityAt(bare.slice(index), where) : null;
    text += entity === null ? bare[index] : entity.value;
    index += entity === null ? 1 : entity.length;
  }
  return text;
}

/** Delimiter characters stand for themselves only while marked; a marked one is text, never a delimiter. */
const MARKED: Readonly<Record<string, string>> = { _: "\ue000", "*": "\ue001", "~": "\ue002" };
const UNMARKED: Readonly<Record<string, string>> = { "\ue000": "_", "\ue001": "*", "\ue002": "~" };
const mark = (text: string): string => text.replace(/[_*~]/g, (char) => MARKED[char]);
const unmark = (text: string): string => text.replace(/[\ue000-\ue002]/g, (char) => UNMARKED[char]);

const ESCAPABLE = /[!-/:-@[-`{-~]/;

/** The index of the bracket or parenthesis that closes the one at `open`, or -1; a backslash escapes one character. */
function closingIndex(text: string, open: number, opener: string, closer: string): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "\\") index++;
    else if (text[index] === opener) depth++;
    else if (text[index] === closer && --depth === 0) return index;
  }
  return -1;
}

/** An inline link `[text](destination)` at `open`: its text and the index after it; null for anything else. */
function inlineLink(text: string, open: number): { readonly text: string; readonly end: number } | null {
  const close = closingIndex(text, open, "[", "]");
  if (close === -1 || text[close + 1] !== "(") return null;
  const end = closingIndex(text, close + 1, "(", ")");
  return end === -1 ? null : { text: text.slice(open + 1, close), end: end + 1 };
}

/** The inline content of a heading as text, with every literal delimiter character marked. */
function inlineText(source: string, where: string): string {
  let text = "";
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const char = source[index];
    if (char === "\\" && ESCAPABLE.test(source[index + 1] ?? "")) {
      text += mark(source[index + 1]);
      index += 2;
      continue;
    }
    if (char === "`") {
      const run = /^`+/.exec(rest)?.[0] ?? "`";
      const close = new RegExp(`(?<!\`)${run}(?!\`)`).exec(source.slice(index + run.length));
      if (close === null) {
        text += mark(run);
        index += run.length;
        continue;
      }
      const content = source.slice(index + run.length, index + run.length + close.index);
      const padded = content.length > 1 && content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "";
      text += mark(padded ? content.slice(1, -1) : content);
      index += run.length + close.index + run.length;
      continue;
    }
    if (char === "&") {
      const entity = entityAt(rest, where);
      if (entity !== null) {
        text += mark(entity.value);
        index += entity.length;
        continue;
      }
    }
    if (char === "<") {
      const autolink = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+)>/.exec(rest);
      const skipped = /^<!--[\s\S]*?-->/.exec(rest) ?? /^<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/.exec(rest);
      if (autolink !== null) {
        text += mark(autolink[1]);
        index += autolink[0].length;
        continue;
      }
      if (skipped !== null) {
        index += skipped[0].length;
        continue;
      }
    }
    const image = char === "!" && source[index + 1] === "[" ? inlineLink(source, index + 1) : null;
    if (image !== null) {
      index = image.end;
      continue;
    }
    const link = char === "[" ? inlineLink(source, index) : null;
    if (link !== null) {
      text += inlineText(link.text, where);
      index = link.end;
      continue;
    }
    text += char;
    index++;
  }
  return text;
}

const isSpace = (char: string | undefined): boolean => char === undefined || /\s/u.test(char);
const isPunctuation = (char: string | undefined): boolean => char !== undefined && /[\p{P}\p{S}]/u.test(char);

/** The text with each matched emphasis, strong emphasis and strikethrough delimiter run dropped (CommonMark flanking). */
function dropEmphasis(text: string): string {
  const runs = [...text.matchAll(/(\*+|_+|~+)/g)].map((match) => {
    const start = match.index;
    const end = start + match[0].length;
    const before = text[start - 1];
    const after = text[end];
    const left = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before));
    const right = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after));
    const underscore = match[0][0] === "_";
    return {
      start,
      end,
      run: match[0],
      opens: underscore ? left && (!right || isPunctuation(before)) : left,
      closes: underscore ? right && (!left || isPunctuation(after)) : right,
    };
  });
  const dropped = new Set<number>();
  const openers: (typeof runs)[number][] = [];
  for (const run of runs) {
    const opener = run.closes
      ? openers.findLast(
          (candidate) =>
            candidate.run[0] === run.run[0] && (run.run[0] !== "~" || candidate.run.length === run.run.length),
        )
      : undefined;
    if (opener !== undefined) {
      openers.splice(openers.indexOf(opener));
      dropped.add(opener.start);
      dropped.add(run.start);
    } else if (run.opens) openers.push(run);
  }
  return runs
    .filter((run) => dropped.has(run.start))
    .reduceRight((kept, run) => kept.slice(0, run.start) + kept.slice(run.end), text);
}

/** The rendered text of an ATX heading's raw content, under the rules of the module docblock. */
function markdownHeadingText(content: string, where: string): string {
  return unmark(dropEmphasis(inlineText(content.replace(CLOSING_RUN, "").trim(), where)));
}

/** The rendered text of each heading of `source`, Markdown and HTML, in document order. */
export function headingTexts(file: string, source: string): string[] {
  const texts: string[] = [];
  for (const { line, raw, visible, htmlBlock } of proseLines(file, source)) {
    const where = `${file}: line ${line}`;
    const atx = htmlBlock ? null : ATX.exec(raw);
    if (atx !== null) {
      texts.push(markdownHeadingText(atx[2] ?? "", where));
      continue;
    }
    for (const open of visible.matchAll(HTML_HEADING)) {
      const from = open.index + open[0].length;
      const close = new RegExp(`</h${open[1]}\\s*>`, "i").exec(visible.slice(from));
      if (close === null) throw new Error(`${where} opens an HTML heading it does not close`);
      texts.push(htmlText(raw.slice(from, from + close.index), where));
    }
  }
  return texts;
}

const REMOVED = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu;

/** github-slugger's slug of one heading text, before any repeat is numbered. */
export function githubSlug(text: string): string {
  return text.toLowerCase().replace(REMOVED, "").replaceAll(" ", "-");
}

/** The anchor of each heading of `source` in document order, a repeat numbered as github-slugger numbers it. */
export function headingAnchors(file: string, source: string): string[] {
  const occurrences = new Map<string, number>();
  return headingTexts(file, source).map((text) => {
    const original = githubSlug(text);
    let anchor = original;
    while (occurrences.has(anchor)) {
      const count = (occurrences.get(original) ?? 0) + 1;
      occurrences.set(original, count);
      anchor = `${original}-${count}`;
    }
    occurrences.set(anchor, 0);
    return anchor;
  });
}

/** The `name` and `id` attributes of the HTML tags of `source` outside code and comments, as written. */
export function explicitAnchors(file: string, source: string): string[] {
  return proseLines(file, source).flatMap(({ visible }) =>
    [...visible.matchAll(TAG)].flatMap((tag) =>
      [...tag[0].matchAll(ANCHOR_ATTRIBUTE)].map((attribute) => attribute[1] ?? attribute[2]),
    ),
  );
}

/** Every anchor of `source`: its heading anchors in document order, then its explicit anchors. */
export function markdownAnchors(file: string, source: string): ReadonlySet<string> {
  return new Set([...headingAnchors(file, source), ...explicitAnchors(file, source)]);
}
