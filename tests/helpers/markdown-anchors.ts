/**
 * The anchors GitHub generates for a Markdown document, so a link or a citation that names `<document>#<anchor>` can
 * be checked without a network call. `tests/unit/markdown-anchors.test.ts` holds the rules below to GitHub's rendering:
 * of a file of this repository for a case that names one (`gh api repos/libredb/libredb-studio/contents/<path> -H
 * "Accept: application/vnd.github.html"`, whose headings carry `id="user-content-<anchor>"`), and of the case's own
 * input (`gh api markdown`) for the others. Two rules have no case: the reference-style link rule, which states what
 * the reader does rather than what GitHub renders, and the rule on a letter or mark Unicode assigned after version
 * 13, which stands on the measurement it names.
 *
 * The reading rules, per line (lines split on `\r?\n`, so a CRLF checkout reads the same anchors):
 * - YAML front matter is not read: a first line `---` opens it and the next `---` line closes it (GitHub renders it
 *   as a table, with no anchor, and a `...` line closes nothing); an unclosed one is refused by file;
 * - lines inside a fenced code block are not read, under the fence rule of `tests/unit/doc-links.test.ts`: the fence
 *   opens with three or more backticks or tildes at any indentation and closes with the same character, at least as
 *   long, with nothing after it; a backtick opener whose info string holds a backtick is not a fence; an unclosed
 *   fence is refused by file and line;
 * - a blank line holds only spaces and tabs; a paragraph is open after a line of text that is not blank, a heading,
 *   a thematic break, part of an HTML block, a list item or block quote line (every `>` line, and a list marker
 *   line; with a paragraph open, outside a list item or in the one whose text column the line reaches, only a
 *   bullet, `1.` or `1)` with text, or a `>`, interrupts it), part of a table, or indented code (a line indented four
 *   spaces past the text column of the list item it is in, or past the line start outside one, with no paragraph
 *   open; its text holds no anchor);
 * - a list item or block quote line opens a container: its marker comes after at most three spaces past the text
 *   column of the innermost list item the line is indented under (so `    - b` under `- a` opens a nested item), and
 *   a thematic break line (`* * *`) opens none. A list item's text column is past its marker and the spaces after
 *   it, or one past the marker when its text is empty or starts with five spaces (a tab advances to a multiple of
 *   four); its container holds the lines indented to that column (across a blank line, except one right after the
 *   marker line of an empty item, which ends the item) and its lazy lines, and a line indented less is outside the
 *   item: inside an outer item whose column it reaches, or outside the list. A block quote's container holds its lazy
 *   lines and ends at a blank line. A marker line opens a paragraph in its container only when its text, read
 *   through a marker nested on the line, is not blank and opens no heading, thematic break, fence, HTML block or
 *   comment; a `>` line under a paragraph of its block quote keeps it open unless its text interrupts it. A lazy line
 *   is a text line outside the item, or after a `>` line, while a paragraph is open in the container. A paragraph
 *   inside a container is not open for a line outside it, so a lone tag after a lazy line, or indented less than the
 *   item's text column, opens an HTML block of type 7, as GitHub's parser does;
 * - a table opens at a delimiter row (cells of hyphens with optional colons, not hyphens alone) under a paragraph
 *   line with as many cells, counted at the unescaped pipes, and runs to a blank line or a line that opens another
 *   block; it holds no paragraph;
 * - an HTML block holds no Markdown heading and opens no fence, and its HTML headings and attributes are read. A line
 *   opens one after at most three spaces with `<!--` (type 2, to the line holding `-->`; an unclosed one is refused
 *   by file and line, since it would hide every later heading), with a block-level tag of GFM (type 6: `<div>`,
 *   `<details>`, `<h2>`, `</table>` and the other names of CommonMark 0.29's list, so `<source>` and not `<search>`),
 *   or, with no paragraph open, holding only a complete open or closing tag (type 7: `<img src="x.png">`,
 *   `</span>`); types 6 and 7 run to the next blank line, or, opened in a list item, to a line indented less than its
 *   text column. Types 1, 3, 4 and 5 (`<pre>`, `<script>`, `<style>`, `<?`, `<!X`, `<![CDATA[`) are not told apart,
 *   so a `<pre>` line alone is read as type 7 and an ATX line under one of the others reads as a heading GitHub does
 *   not render;
 * - an HTML comment is not read: its text holds no anchor, and the `-->` that closes it may overlap the `<!--`, so
 *   `<!-->` is a whole comment. A `<!--` inside an HTML block runs to the next `-->` whatever lies between, and one
 *   that a blank line reaches while the HTML block of type 6 or 7 it opened in ends there is refused by file and
 *   line, since GitHub's HTML then hides the rest of the document up to a `-->` the reader cannot place; one in a
 *   line of paragraph text closes only before its paragraph ends (at a blank line or a line opening a heading, a
 *   fence, a thematic break, a list item or block quote that interrupts a paragraph, or an HTML block of type 2 or
 *   6), and is text otherwise, as one in a heading line that does not close there, one in indented code and an
 *   escaped `\<!--` are;
 * - a Markdown heading is an ATX heading: at most three spaces, one to six `#`, then a space, a tab or the line end
 *   (CommonMark); trailing spaces and tabs drop, and a closing run of `#` drops only after a space or a tab. An
 *   empty heading (`#` alone) takes no anchor and no number. An HTML heading on an ATX line ends the ATX heading's
 *   text where it opens (`# One <h2>Two</h2>` gives `one-` and `two`, and text after the HTML heading belongs to
 *   neither), and an ATX heading with no text before one is refused by file and line, since GitHub then numbers an
 *   empty slug it gives no other heading. No tracked document uses a setext heading
 *   (a text line underlined with `=` or `-`; measured 2026-12-20: every such pair is a YAML front matter end or an
 *   empty list item);
 * - an HTML heading `<h1>` to `<h6>`, in any case, outside code gets an anchor as a Markdown heading does (GitHub
 *   gives the centred `<h1>` of README.md the anchor `libredb-studio`), and only a close of its own level closes it;
 *   one that does not close on its own line is refused;
 * - an explicit anchor is the value, as written and not empty, of the first `id` and the first `name` attribute of an
 *   HTML tag GitHub keeps (`ANCHOR_TAGS`, measured 2026-12-20; it strips `<foo>` and `<abbr>` with their attributes)
 *   outside code spans, indented code, fences, comments and front matter, its name in any case and its value quoted
 *   or not (`ID=x` is read and a later `id="y"` of the same tag is not, as GitHub reads them); an attribute that only
 *   ends in one (`data-id`) is not read.
 *
 * Known gaps, each measured on GitHub on 2026-12-20 or 2026-12-21 and held by no tracked document. The reader misses
 * an anchor GitHub renders, so a link to it fails the check rather than passing it, for a setext heading, a heading
 * nested in a block quote, past a list item's indentation or on a list item's first line (`- # h`), an `id` on a tag
 * split over lines, a heading right after a `<pre>` or `<script>` block that closes on its next line, which it reads
 * to the next blank line, a heading between two fence lines indented four spaces outside a list item, which GitHub
 * reads as indented code, and an ATX heading holding a backslash-escaped tag (`# One \<h2>Two</h2>` is `one-h2two`
 * to GitHub). It reports an anchor GitHub does not render, so a broken link passes, for an ATX line under an HTML
 * block of type 1, 3, 4 or 5 or under `<textarea>`, an HTML heading or an `id` after a backslash (`\<h2>`,
 * `\<a id="x">`), which GitHub renders as text (so `# One \<h2>Two</h2>` gives `one-` and `two`), an `id` in a fenced
 * block inside a block quote, a heading after a lone tag line, or an `id` in indented code, under a setext underline,
 * in a block quote too, which ends GitHub's paragraph, an `id` in indented code after a table in a block quote, which
 * it reads as a lazy line, a heading in a list item after a first line that opens an HTML block (`- <div>`), or after
 * a lone tag line under a first line that opens a block quote or a nested list item (`- > q`, `- - a`), a heading in
 * a list item after a block-level tag indented four spaces or more from the line start, which GitHub reads as an HTML
 * block, a heading or an `id` after a fence closer indented four spaces or more, which GitHub reads as fence content,
 * a heading after a fence in a list item that an unindented fence line closes, which GitHub reads as opening a new
 * fence, an `id` on a table part (`<td>`, `<tr>`) outside a table, where GitHub drops it, and a heading after a line
 * `<div` whose `>` never comes, which GitHub's HTML swallows.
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
 * shortcode (`:rocket:`) is not resolved. On 2026-12-20 every heading anchor of every tracked Markdown file matched
 * GitHub's rendering of main, in order, and no tracked document held an explicit anchor; the image, entity, autolink,
 * shortcode and explicit anchor rules, which no tracked heading exercised, are held by cases checked against GitHub's
 * rendering of their own input.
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
const ATX_OPENING = /^ {0,3}#{1,6}[ \t]*/;
const HTML_HEADING = /<h([1-6])\b[^>]*>/gi;
const TAG = /<([A-Za-z][\w-]*)(?:\s[^<>]*)?\/?>/g;
/** The tags whose `id` and `name` GitHub keeps (measured 2026-12-20); it strips any other tag with its attributes. */
const ANCHOR_TAGS = new Set(
  (
    "a b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre " +
    "q rp rt ruby s samp section source span strike strong sub summary sup table tbody td tfoot th thead tr tt ul var"
  ).split(" "),
);
const ANCHOR_ATTRIBUTE = /(?:^|\s)(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const FRONT_MATTER_END = /^---[ \t]*$/;
const BLANK = /^[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM_OR_QUOTE = /^ {0,3}(>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$))(.*)$/;
/** A list item or block quote line that may interrupt a paragraph: a bullet or `1` with content, or any `>`. */
const INTERRUPTING_ITEM_OR_QUOTE = /^ {0,3}(>|(?:[-+*]|1[.)])(?=[ \t]+\S))(.*)$/;
/** A line of hyphens alone underlines a setext heading rather than delimiting a table. */
const SETEXT_DASHES = /^ {0,3}-+[ \t]*$/;
const DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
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

/** The column `text` reaches from `column` past its leading spaces and tabs, a tab advancing to a multiple of four. */
function columnPast(text: string, column: number): number {
  let reached = column;
  for (const char of text) {
    if (char === " ") reached++;
    else if (char === "\t") reached += 4 - (reached % 4);
    else break;
  }
  return reached;
}

/**
 * The text column of the list item `raw` opens with `marker` and `text`: past the marker and the spaces after it, or
 * one past the marker when the text is empty or starts with indented code (five spaces or more).
 */
function itemColumn(raw: string, marker: string, text: string): number {
  const marked = columnPast(raw, 0) + marker.length;
  const column = columnPast(text, marked);
  return text.trim() === "" || column - marked > 4 ? marked + 1 : column;
}

/**
 * True when a paragraph is open after the text that follows a list or quote marker, read through a marker nested on
 * the same line: the text is not blank and opens no heading, thematic break, fence, HTML block or comment. With
 * `open`, a paragraph is open before the text, which a lone tag or a list item that cannot interrupt it continues.
 */
function holdsParagraph(text: string, open: boolean): boolean {
  if (BLANK.test(text) || THEMATIC_BREAK.test(text)) return false;
  const nested = (open ? INTERRUPTING_ITEM_OR_QUOTE : LIST_ITEM_OR_QUOTE).exec(text);
  if (nested !== null) return holdsParagraph(nested[2], false);
  return !(
    ATX.test(text) ||
    opensFence(FENCE.exec(text)) ||
    BLOCK_TAG.test(text) ||
    (!open && LONE_TAG.test(text)) ||
    COMMENT_BLOCK.test(text)
  );
}

/** The number of cells of a table row: split at each unescaped pipe, past one leading and one trailing pipe. */
function cellCount(row: string): number {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/).length;
}

/** True when a fence line opens a fence: a backtick opener whose info string holds a backtick opens none. */
const opensFence = (opener: RegExpExecArray | null): opener is RegExpExecArray =>
  opener !== null && !(opener[1].startsWith("`") && opener[2].includes("`"));

/**
 * True when `raw` ends an open paragraph: a blank line, or one that opens a heading, a fence, a break, a list item or
 * block quote that may interrupt a paragraph, or an HTML block of type 2 or 6.
 */
const endsParagraph = (raw: string): boolean =>
  BLANK.test(raw) ||
  ATX.test(raw) ||
  opensFence(FENCE.exec(raw)) ||
  THEMATIC_BREAK.test(raw) ||
  INTERRUPTING_ITEM_OR_QUOTE.test(raw) ||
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
  let comment: { readonly line: number; readonly block: boolean; readonly cut: boolean } | null = null;
  let block = false;
  let paragraph = false;
  /** The list item or block quote the last lines belong to, and whether a paragraph is open inside it. */
  let container: "list" | "quote" | null = null;
  let inner = false;
  /** The text columns of the open list items, outermost first. */
  let columns: number[] = [];
  /** The text column of the list item the open HTML block is in, or 0 outside a list item. */
  let blockColumn = 0;
  /** True after a list item or block quote line with no text past its marker: a blank line next ends an empty item. */
  let empty = false;
  let table = false;
  for (let index = first; index < raws.length; index++) {
    const line = index + 1;
    const raw = raws[index];
    const indent = columnPast(raw, 0);
    /** The text columns of the open list items the line is indented under. */
    const inside: number[] = container === "list" ? columns.filter((column) => column <= indent) : [];
    /** True when the line reaches the innermost open list item while a paragraph is open in it. */
    const continuesInner: boolean = inner && inside.length > 0 && inside.length === columns.length;
    let prefix = "";
    let rest = raw;
    let htmlBlock: boolean = block;
    if (comment !== null) {
      const end = raw.indexOf("-->");
      if (end === -1) {
        if (comment.cut && BLANK.test(raw))
          throw new Error(
            `${file}: the HTML comment opened on line ${comment.line} outlives its HTML block, which ends on line ${line}`,
          );
        lines.push({ line, raw, visible: blank(raw), htmlBlock: comment.block });
        continue;
      }
      prefix = blank(raw.slice(0, end + 3));
      rest = raw.slice(end + 3);
      htmlBlock = block || comment.block;
    } else if (block && (BLANK.test(raw) || indent >= blockColumn)) {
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
        block = false;
        paragraph = false;
        table = false;
        inner = false;
        columns = inside;
        if (inside.length === 0) container = null;
        continue;
      }
      block = BLOCK_TAG.test(raw) || (!paragraph && !continuesInner && LONE_TAG.test(raw));
      blockColumn = inside.at(-1) ?? 0;
      htmlBlock = block || COMMENT_BLOCK.test(raw);
    }
    const atx: boolean = !htmlBlock && ATX.test(raw);
    const text: boolean = paragraph || inner || indent - (inside.at(-1) ?? 0) < 4;
    const code = rest.replace(CODE_SPAN, blank);
    const scanned = blankComments(code);
    let visible = scanned.visible;
    if (scanned.open === -1) comment = null;
    else if (htmlBlock) comment = { line, block: true, cut: block };
    else if (!atx && text && closesInParagraph(raws, index)) comment = { line, block: false, cut: false };
    else {
      comment = null;
      visible = visible.slice(0, scanned.open) + code.slice(scanned.open);
    }
    if (prefix === "" && !htmlBlock && !text) visible = blank(raw);
    const textLine: boolean = !htmlBlock && !atx && text && !BLANK.test(raw) && !THEMATIC_BREAK.test(raw);
    /** The line with its indentation counted from the text column of the innermost list item it is indented under. */
    const relative = " ".repeat(indent - (inside.at(-1) ?? 0)) + raw.replace(/^[ \t]*/, "");
    const item: RegExpExecArray | null =
      htmlBlock || THEMATIC_BREAK.test(raw)
        ? null
        : (paragraph || continuesInner ? INTERRUPTING_ITEM_OR_QUOTE : LIST_ITEM_OR_QUOTE).exec(relative);
    if (BLANK.test(raw)) {
      inner = false;
      if (empty) columns = columns.slice(0, -1);
      empty = false;
    } else if (item !== null) {
      inner = holdsParagraph(item[2], item[1] === ">" && container === "quote" && inner);
      container = item[1] === ">" ? "quote" : "list";
      empty = BLANK.test(item[2]);
      columns = container === "list" ? [...inside, itemColumn(raw, item[1], item[2])] : [];
    } else if (inside.length > 0 && inside.length === columns.length) {
      inner = textLine;
      empty = false;
    } else if (!(container !== null && inner && textLine)) {
      empty = false;
      columns = inside;
      container = inside.length > 0 ? container : null;
      inner = inside.length > 0 && textLine;
    }
    if (table) table = textLine && item === null;
    else
      table =
        paragraph &&
        DELIMITER_ROW.test(raw) &&
        !SETEXT_DASHES.test(raw) &&
        cellCount(raw) === cellCount(raws[index - 1]);
    paragraph = textLine && item === null && container === null && !table;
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
      const start = ATX_OPENING.exec(raw)?.[0].length ?? 0;
      const nested = new RegExp(HTML_HEADING.source, "i").exec(visible.slice(start));
      if (nested === null) {
        const content = (atx[2] ?? "").replace(CLOSING_RUN, "");
        if (content !== "") texts.push(markdownHeadingText(content, where));
        continue;
      }
      if (nested.index === 0) throw new Error(`${where} holds an ATX heading with no text before an HTML heading`);
      texts.push(markdownHeadingText(raw.slice(start, start + nested.index), where));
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
      if (!ANCHOR_TAGS.has(tag[1].toLowerCase())) return [];
      const named = new Set<string>();
      return [...tag[0].matchAll(ANCHOR_ATTRIBUTE)].flatMap(([, attribute, double, single, bare]) => {
        if (named.has(attribute.toLowerCase())) return [];
        named.add(attribute.toLowerCase());
        const value = double ?? single ?? bare;
        return value === "" ? [] : [value];
      });
    }),
  );
}

/** Every anchor of `source`: its heading anchors in document order, then its explicit anchors. */
export function markdownAnchors(file: string, source: string): ReadonlySet<string> {
  return new Set([...headingAnchors(file, source), ...explicitAnchors(file, source)]);
}
