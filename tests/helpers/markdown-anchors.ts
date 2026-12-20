/**
 * The anchors GitHub generates for a Markdown document, so a link or a citation that names `<document>#<anchor>` can
 * be checked without a network call. `tests/unit/markdown-anchors.test.ts` holds each rule to an anchor GitHub
 * rendered for a file of this repository (`gh api repos/libredb/libredb-studio/contents/<path> -H "Accept:
 * application/vnd.github.html"`, whose headings carry `id="user-content-<anchor>"`).
 *
 * The reading rules, per line (lines split on `\r?\n`, so a CRLF checkout reads the same anchors):
 * - YAML front matter is not read: a first line `---` opens it and the next `---` line closes it (GitHub renders it
 *   as a table, with no anchor, and a `...` line closes nothing); an unclosed one is refused by file;
 * - lines inside a fenced code block are not read, under the fence rule of `tests/unit/doc-links.test.ts`: the fence
 *   opens with three or more backticks or tildes at any indentation and closes with the same character, at least as
 *   long, with nothing after it; a backtick opener whose info string holds a backtick is not a fence; an unclosed
 *   fence is refused by file and line;
 * - a blank line holds only spaces and tabs; a paragraph is open after a line of text that is not blank, a heading,
 *   a thematic break, part of an HTML block, the first line of a list item or block quote, or a line indented four
 *   spaces with no paragraph open (indented code); list items and block quotes are not otherwise tracked;
 * - an HTML block holds no Markdown heading and opens no fence, and its HTML headings and attributes are read. A line
 *   opens one after at most three spaces with `<!--` (type 2, to the line holding `-->`; an unclosed one is refused
 *   by file and line, since it would hide every later heading), with a block-level tag of GFM (type 6: `<div>`,
 *   `<details>`, `<h2>`, `</table>` and the other names of CommonMark 0.29's list, so `<source>` and not `<search>`),
 *   or, with no paragraph open, holding only a complete open or closing tag (type 7: `<img src="x.png">`,
 *   `</span>`); types 6 and 7 run to the next blank line. Types 1, 3, 4 and 5 (`<pre>`, `<script>`, `<style>`, `<?`,
 *   `<!X`, `<![CDATA[`) are not told apart, so a `<pre>` line alone is read as type 7 and an ATX line under one of
 *   the others reads as a heading GitHub does not render;
 * - an HTML comment is not read: its text holds no anchor, and the `-->` that closes it may overlap the `<!--`, so
 *   `<!-->` is a whole comment. A `<!--` inside an HTML block runs to the next `-->` whatever lies between; one in a
 *   line of paragraph text closes only before its paragraph ends (at a blank line or a line opening a heading, a
 *   fence, a thematic break or an HTML block of type 2 or 6), and is text otherwise, as one in a heading line that
 *   does not close there, one in indented code and an escaped `\<!--` are;
 * - a Markdown heading is an ATX heading: at most three spaces, one to six `#`, then a space, a tab or the line end
 *   (CommonMark); trailing spaces and tabs drop, and a closing run of `#` drops only after a space or a tab. An
 *   empty heading (`#` alone) takes no anchor and no number. No tracked document uses a setext heading
 *   (a text line underlined with `=` or `-`; measured 2026-12-20: every such pair is a YAML front matter end or an
 *   empty list item), and a heading nested in a block quote or past a list item's indentation is not read either;
 *   a link to one fails the check rather than passing it;
 * - an HTML heading `<h1>` to `<h6>`, in any case, outside code gets an anchor as a Markdown heading does (GitHub
 *   gives the centred `<h1>` of README.md the anchor `libredb-studio`); one that does not close on its own line is
 *   refused;
 * - an explicit anchor is the value, as written, of the first `id` and the first `name` attribute of an HTML tag
 *   outside code spans, fences, comments and front matter, its name in any case and its value quoted or not (`ID=x`
 *   is read and a later `id="y"` of the same tag is not, as GitHub reads them); an attribute that only ends in one
 *   (`data-id`) is not read.
 *
 * A heading's text is what GitHub renders: a code span keeps its content as written; a link keeps its text and loses
 * its destination; an image contributes nothing, since its alt text is an attribute and not text (so a heading
 * `![logo](x.png) Features` reads ` Features`); emphasis, strong emphasis and strikethrough lose their delimiters,
 * under the CommonMark flanking rules (an intraword `_`, as in `helm_release`, is text), a closing run taking the
 * nearest earlier opening run of its character two delimiters at a time while both hold two (so `__a_ b` reads
 * `_a b`), and a strikethrough run only one of its own length; an HTML tag and an inline
 * comment drop and the text between tags stays; a backslash escape and an entity resolve outside code spans; an
 * autolink is its URL. A named entity outside `ENTITIES` is refused by file and line, since guessing it would invent
 * an anchor; a numeric entity of zero or past U+10FFFF is the replacement character. A reference-style link
 * (`[text][label]`) keeps its brackets and its label, since the reader does not collect link definitions. An emoji
 * shortcode (`:rocket:`) is not resolved. On 2026-12-20 every heading anchor of every tracked
 * Markdown file matched GitHub's rendering of main, in order; no tracked heading held an image, an entity, an
 * autolink or a shortcode and no document held an explicit anchor, so those rules stand on CommonMark and are not
 * yet held to GitHub's own output.
 *
 * The slug is github-slugger's: the text in lower case, every character that is not alphabetic (Unicode's
 * Alphabetic property: the letters, the letter numbers such as `Ⅳ` and the alphabetic symbols such as `Ⓐ`), a mark,
 * a decimal digit, a connector punctuation (`_`), a space or a hyphen removed, each space made a hyphen, hyphens not
 * collapsed; so `x² + y²` gives `x--y`. github-slugger's `regex.js` lists those classes as Unicode 13 assigned them,
 * while GitHub keeps a letter or mark Unicode assigned later (measured 2026-12-20 for Unicode 14, 15 and 15.1), as
 * the runtime's Unicode classes here do. A repeated slug takes `-1`, `-2` and so on in document order, passing over
 * a suffix an earlier heading already holds, so `Foo`, `Foo`, `Foo-1` give `foo`, `foo-1`, `foo-1-1`. A heading
 * whose slug is empty (`## !!!`) takes its place in the numbering and gets no anchor. Explicit anchors stand beside
 * the heading anchors and do not take part in the numbering.
 */

interface ProseLine {
  /** One-based line of the file. */
  readonly line: number;
  /** The line as written. */
  readonly raw: string;
  /** The line with its code spans and its HTML comments blanked. */
  readonly visible: string;
  /** True when the line is part of an HTML block (a comment or a block-level tag), which holds no Markdown heading. */
  readonly htmlBlock: boolean;
}

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const CODE_SPAN = /(`+)(?:.*?[^`])?\1(?!`)/g;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const CLOSING_RUN = /(?:^|[ \t]+)#+[ \t]*$/;
const HTML_HEADING = /<h([1-6])\b[^>]*>/gi;
const TAG = /<[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g;
const ANCHOR_ATTRIBUTE = /(?:^|\s)(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const FRONT_MATTER_END = /^---[ \t]*$/;
const BLANK = /^[ \t]*$/;
const INDENTED = /^(?: {4}| {0,3}\t)/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM_OR_QUOTE = /^ {0,3}(?:>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$))/;
const COMMENT_BLOCK = /^ {0,3}<!--/;

/** The tag names that open an HTML block of type 6 in GFM (CommonMark 0.29), which runs to the next blank line. */
const BLOCK_TAG_NAMES =
  "address article aside base basefont blockquote body caption center col colgroup dd details dialog " +
  "dir div dl dt fieldset figcaption figure footer form frame frameset h[1-6] head header hr html " +
  "iframe legend li link main menu menuitem nav noframes ol optgroup option p param section source " +
  "summary table tbody td tfoot th thead title tr track ul";
const BLOCK_TAG = new RegExp(`^ {0,3}</?(?:${BLOCK_TAG_NAMES.split(" ").join("|")})(?:[ \t>]|/>|$)`, "i");

/** A line holding only a complete open or closing tag, which opens an HTML block of type 7 outside a paragraph. */
const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*"))?`;
const LONE_TAG = new RegExp(
  String.raw`^ {0,3}<(?:[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>[ \t]*$`,
);

const blank = (text: string): string => " ".repeat(text.length);

/** True when a fence line opens a fence: a backtick opener whose info string holds a backtick opens none. */
const opensFence = (opener: RegExpExecArray | null): opener is RegExpExecArray =>
  opener !== null && !(opener[1].startsWith("`") && opener[2].includes("`"));

/** True when `raw` ends an open paragraph: a blank line, or one that opens a heading, a fence, a break or an HTML block. */
const endsParagraph = (raw: string): boolean =>
  BLANK.test(raw) ||
  ATX.test(raw) ||
  opensFence(FENCE.exec(raw)) ||
  THEMATIC_BREAK.test(raw) ||
  COMMENT_BLOCK.test(raw) ||
  BLOCK_TAG.test(raw);

/** True when a `-->` closes the inline comment opened on `raws[from]` before its paragraph ends. */
function closesInParagraph(raws: readonly string[], from: number): boolean {
  for (const raw of raws.slice(from + 1)) {
    if (endsParagraph(raw)) return false;
    if (raw.includes("-->")) return true;
  }
  return false;
}

/**
 * `text` with each HTML comment blanked, read in one pass, and the index of its last comment when that one is still
 * open at its end (-1 when none is); a `<!--` after a backslash opens none, and the `-->` may overlap the `<!--`.
 */
function blankComments(text: string): { readonly visible: string; readonly open: number } {
  let visible = "";
  let index = 0;
  for (;;) {
    const open = text.indexOf("<!--", index);
    if (open === -1) return { visible: visible + text.slice(index), open: -1 };
    if (text[open - 1] === "\\") {
      visible += text.slice(index, open + 4);
      index = open + 4;
      continue;
    }
    const close = text.indexOf("-->", open + 2);
    if (close === -1) return { visible: visible + text.slice(index, open) + blank(text.slice(open)), open };
    visible += text.slice(index, open) + blank(text.slice(open, close + 3));
    index = close + 3;
  }
}

/** Every line of `source` outside front matter and fenced code, under the reading rules of the module docblock. */
function proseLines(file: string, source: string): ProseLine[] {
  const lines: ProseLine[] = [];
  const raws = source.split(/\r?\n/);
  let first = 0;
  if (raws[0] === "---") {
    const close = raws.findIndex((raw, index) => index > 0 && FRONT_MATTER_END.test(raw));
    if (close === -1) throw new Error(`${file}: the front matter opened on line 1 is never closed`);
    first = close + 1;
  }
  let fence: { readonly marker: string; readonly line: number } | null = null;
  let comment: { readonly line: number; readonly block: boolean } | null = null;
  let block = false;
  let paragraph = false;
  for (let index = first; index < raws.length; index++) {
    const line = index + 1;
    const raw = raws[index];
    let prefix = "";
    let rest = raw;
    let htmlBlock: boolean = block;
    if (comment !== null) {
      const end = raw.indexOf("-->");
      if (end === -1) {
        lines.push({ line, raw, visible: blank(raw), htmlBlock: comment.block });
        continue;
      }
      prefix = blank(raw.slice(0, end + 3));
      rest = raw.slice(end + 3);
      htmlBlock = block || comment.block;
    } else if (block) {
      block = !BLANK.test(raw);
      htmlBlock = block;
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
      if (opensFence(opener)) {
        fence = { marker: opener[1], line };
        paragraph = false;
        continue;
      }
      block = BLOCK_TAG.test(raw) || (!paragraph && LONE_TAG.test(raw));
      htmlBlock = block || COMMENT_BLOCK.test(raw);
    }
    const atx: boolean = !htmlBlock && ATX.test(raw);
    const text: boolean = paragraph || !INDENTED.test(raw);
    const code = rest.replace(CODE_SPAN, blank);
    const scanned = blankComments(code);
    let visible = scanned.visible;
    if (scanned.open === -1) comment = null;
    else if (htmlBlock) comment = { line, block: true };
    else if (!atx && text && closesInParagraph(raws, index)) comment = { line, block: false };
    else {
      comment = null;
      visible = visible.slice(0, scanned.open) + code.slice(scanned.open);
    }
    paragraph =
      !htmlBlock && !atx && text && !BLANK.test(raw) && !THEMATIC_BREAK.test(raw) && !LIST_ITEM_OR_QUOTE.test(raw);
    lines.push({ line, raw, visible: prefix + visible, htmlBlock });
  }
  if (fence !== null) throw new Error(`${file}: the code fence opened on line ${fence.line} is never closed`);
  if (comment !== null) throw new Error(`${file}: the HTML comment opened on line ${comment.line} is never closed`);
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

const HTML_SKIPPED = /^(?:<!--[\s\S]*?-->|<\/?[A-Za-z][^<>]*>)/;

/** The HTML text of `html`, read in one pass: its tags and comments dropped and its entities resolved. */
function htmlText(html: string, where: string): string {
  let text = "";
  for (let index = 0; index < html.length; ) {
    const rest = html.slice(index);
    const skipped = html[index] === "<" ? HTML_SKIPPED.exec(rest) : null;
    const entity = html[index] === "&" ? entityAt(rest, where) : null;
    if (skipped !== null) index += skipped[0].length;
    else if (entity !== null) {
      text += entity.value;
      index += entity.length;
    } else text += html[index++];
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

/** The text with each matched emphasis, strong emphasis and strikethrough delimiter dropped, as the docblock pairs them. */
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
      count: match[0].length,
      opens: underscore ? left && (!right || isPunctuation(before)) : left,
      closes: underscore ? right && (!left || isPunctuation(after)) : right,
    };
  });
  const openers: (typeof runs)[number][] = [];
  for (const run of runs) {
    while (run.closes && run.count > 0) {
      const at = openers.findLastIndex(
        (candidate) =>
          candidate.run[0] === run.run[0] && (run.run[0] !== "~" || candidate.run.length === run.run.length),
      );
      if (at === -1) break;
      const opener = openers[at];
      const used = run.run[0] === "~" ? run.count : Math.min(opener.count, run.count) >= 2 ? 2 : 1;
      opener.count -= used;
      run.count -= used;
      openers.splice(opener.count === 0 ? at : at + 1);
    }
    if (run.opens && run.count > 0) openers.push(run);
  }
  return runs.reduceRight(
    (kept, run) => kept.slice(0, run.start) + run.run.slice(0, run.count) + kept.slice(run.end),
    text,
  );
}

/** The rendered text of an ATX heading's raw content, its closing run dropped, under the rules of the module docblock. */
function markdownHeadingText(content: string, where: string): string {
  return unmark(dropEmphasis(inlineText(content, where)));
}

/** The rendered text of each heading of `source`, Markdown and HTML, in document order. */
export function headingTexts(file: string, source: string): string[] {
  const texts: string[] = [];
  for (const { line, raw, visible, htmlBlock } of proseLines(file, source)) {
    const where = `${file}: line ${line}`;
    const atx = htmlBlock ? null : ATX.exec(raw);
    if (atx !== null) {
      const content = (atx[2] ?? "").replace(CLOSING_RUN, "");
      if (content !== "") texts.push(markdownHeadingText(content, where));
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

const REMOVED = /[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc} -]/gu;

/** github-slugger's slug of one heading text, before any repeat is numbered. */
export function githubSlug(text: string): string {
  return text.toLowerCase().replace(REMOVED, "").replaceAll(" ", "-");
}

/** The anchor of each heading of `source` in document order, a repeat numbered as the module docblock states. */
export function headingAnchors(file: string, source: string): string[] {
  const occurrences = new Map<string, number>();
  return headingTexts(file, source).flatMap((text) => {
    const original = githubSlug(text);
    let anchor = original;
    while (occurrences.has(anchor)) {
      const count = (occurrences.get(original) ?? 0) + 1;
      occurrences.set(original, count);
      anchor = `${original}-${count}`;
    }
    occurrences.set(anchor, 0);
    return anchor === "" ? [] : [anchor];
  });
}

/** The `name` and `id` attributes of the HTML tags of `source` outside code and comments, as written. */
export function explicitAnchors(file: string, source: string): string[] {
  return proseLines(file, source).flatMap(({ visible }) =>
    [...visible.matchAll(TAG)].flatMap((tag) => {
      const named = new Set<string>();
      return [...tag[0].matchAll(ANCHOR_ATTRIBUTE)].flatMap(([, attribute, double, single, bare]) => {
        if (named.has(attribute.toLowerCase())) return [];
        named.add(attribute.toLowerCase());
        return [double ?? single ?? bare];
      });
    }),
  );
}

/** Every anchor of `source`: its heading anchors in document order, then its explicit anchors. */
export function markdownAnchors(file: string, source: string): ReadonlySet<string> {
  return new Set([...headingAnchors(file, source), ...explicitAnchors(file, source)]);
}
