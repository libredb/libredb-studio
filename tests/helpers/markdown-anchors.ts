/**
 * The anchors GitHub generates for a Markdown document, so a link or a citation that names `<document>#<anchor>` can
 * be checked without a network call. `tests/unit/markdown-anchors.test.ts` holds the reading to GitHub's rendering:
 * of a file of this repository for a case that names one (`gh api repos/libredb/libredb-studio/contents/<path> -H
 * "Accept: application/vnd.github.html"`, whose headings carry `id="user-content-<anchor>"`), and of the case's own
 * input (`gh api markdown`) for the others.
 *
 * The document is rendered to HTML by comrak (a Rust port of cmark-gfm, the parser GitHub runs), compiled to
 * WebAssembly by the `comrak-wasm` package and loaded synchronously once per process, with GitHub's extensions on
 * (tables, strikethrough, autolinks, task lists and footnotes) and raw HTML kept. comrak-wasm has no option for the
 * one other, GFM's tag filter, so it is applied to comrak's HTML: a `<title>`, `<textarea>`, `<style>`, `<xmp>`,
 * `<iframe>`, `<noembed>`, `<noframes>`, `<script>` or `<plaintext>` tag is made text, as GitHub prints it, and what
 * follows it is read as usual. YAML front matter is not rendered: a first line `---` opens it and the next `---`
 * line closes it (GitHub renders it as a table, with no anchor, and a `...` line closes nothing); its lines are read
 * as blank lines, and an unclosed one is refused by file.
 *
 * The HTML is then read with htmlparser2 as GitHub's post-processing leaves it. A tag self-closed by `/>` (`<span/>`)
 * closes at once, as on GitHub, so it holds nothing that follows it (measured 2026-12-21). An `&` that opens no numeric
 * reference and no named entity ending in `;` is made text first, as GitHub keeps a legacy entity with no semicolon
 * (`&copy`) as written where htmlparser2 would resolve it, and resolves a numeric one with no semicolon (`&#65`) as
 * htmlparser2 does (measured 2026-12-21). A comment is dropped; an `id` or a `name` attribute is kept only on a tag
 * GitHub keeps it on (`ANCHOR_TAGS`, measured 2026-12-20; it strips `<foo>` and `<abbr>` with their attributes); a
 * table part (`<thead>`, `<tr>`, `<td>` and the others) outside a `table` loses its own, as GitHub drops the tag and
 * keeps its content (measured 2026-12-21, while an `<li>` outside a list keeps its `id`). Each `h1` to `h6` element
 * that holds a child node is a heading, whose text is the text of all its descendants with entities resolved, so an
 * image's alt text, an attribute, contributes nothing; GitHub ends a heading where a `p` opens inside it only when
 * the `p` is reached from the heading through nothing but `p`, `h1` to `h6`, `tt`, `i`, `b`, `u`, `s`, `strike`,
 * `big` and `small`, so its text stops there, and through any other tag the heading goes on (measured 2026-12-21);
 * the `p` htmlparser2 implies for a stray `</p>` ends nothing, as on GitHub. Each kept `id` and `name` that is not
 * empty is an explicit anchor, the first of a repeated attribute counting (`ID=x` is read and a later `id="y"` of
 * the same tag is not), in document order; a footnote's `fn-1` and its reference's `fnref-1` are among them, as
 * GitHub renders them (measured 2026-12-21).
 *
 * Known gaps, held by no tracked document:
 * - GitHub opens an HTML block at the block-level tag names of CommonMark 0.29, comrak at those of 0.31, which swap
 *   `<source>` and `<search>`: a line opening with `<source>` starts an HTML block on GitHub and a paragraph here,
 *   and one opening with `<search>` the other way round, so a heading right under either line is read differently
 *   (measured 2026-12-21);
 * - the numbering of a repeated slug after a heading whose slug is empty (`## !!!`) is held only by the measured
 *   cases, and GitHub's numbering there was not measured further; a heading that holds no child node takes no
 *   anchor and no number here, and GitHub's numbering around one was measured as irregular on 2026-12-21;
 * - comrak counts a Unicode symbol (`€`, an arrow, a math sign) as punctuation for emphasis, as CommonMark 0.31
 *   does, and GitHub does not: `## Cost €_x_ end` is `cost-x-end` here and `cost-_x_-end` on GitHub (measured
 *   2026-12-21);
 * - a heading nested in a heading through an inline tag (`<h2><b>One <h3>Two</h3></b></h2>`) takes an anchor of its
 *   own here, and GitHub anchors only the outer one (measured 2026-12-21);
 * - an emoji shortcode (`:rocket:`) is read as its text and not resolved, which GitHub's anchor of
 *   `## :rocket: Launch` matches (measured 2026-12-21); no other shortcode position was measured;
 * - GitHub resolves only the HTML 4 entity names in raw HTML, so an HTML5-only name (`&check;`, `&gbreve;`) stays
 *   text on GitHub and is resolved here; a legacy name that only starts a longer word (`&copyright;`) and a numeric
 *   reference from 128 to 159 differ too (measured 2026-12-21);
 * - a filtered tag name followed by `/` and an attribute (`<iframe/ src="x">`) inside an HTML block is not printed
 *   as text by GFM's tag filter and is dropped by GitHub, and htmlparser2 reads it as the start of raw text, so the
 *   anchors after it are lost (measured 2026-12-21);
 * - a `/` followed by white space before a tag's `>` (`<span/ >`) is ignored by GitHub and read as self-closing here,
 *   so the tag closes at once here, and `<plaintext/ >`, `<style/ >` and `<script/ >` hide what follows on GitHub
 *   and not here (measured 2026-12-21);
 * - `script` followed by a non-ASCII space (`<script\u00a0x>`) inside an HTML block is a tag on GitHub, which then
 *   drops everything after it, and here the rest is read on (measured 2026-12-21);
 * - a `table` that opens inside an open HTML heading, or an `li` directly inside the heading, ends the heading on
 *   GitHub and not here (measured 2026-12-21).
 *
 * The slug is github-slugger's, but for the lower-casing, which GitHub does one code point at a time (a final `Σ` is
 * `σ`, where github-slugger's whole-string lower-casing gives `ς`): the text in lower case, every character that is
 * not alphabetic (Unicode's Alphabetic property: the letters, the letter numbers such as `Ⅳ` and the alphabetic
 * symbols such as `Ⓐ`), a mark, a decimal digit, a connector punctuation (`_`), a space or a hyphen removed, each
 * space made a hyphen, hyphens not collapsed; so `x² + y²` gives `x--y`. github-slugger's `regex.js` lists those
 * classes as Unicode 13 assigned them, while GitHub keeps a letter or mark Unicode assigned later (measured
 * 2026-12-20 for Unicode 14, 15 and 15.1), as the runtime's Unicode classes here do. A repeated slug takes `-1`,
 * `-2` and so on in document order, passing over a suffix an earlier heading already holds, so `Foo`, `Foo`, `Foo-1`
 * give `foo`, `foo-1`, `foo-1-1`. A heading whose slug is empty (`## !!!`) takes its place in the numbering and gets
 * no anchor. Explicit anchors stand beside the heading anchors and do not take part in the numbering.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initSync, markdownToHtml } from "comrak-wasm";
import { Parser } from "htmlparser2";

initSync({ module: readFileSync(fileURLToPath(import.meta.resolve("comrak-wasm/comrak_wasm_bg.wasm"))) });

/** GitHub's extensions, and raw HTML kept so its headings and attributes are read; no anchor depends on task lists. */
const OPTIONS = {
  extension: { table: true, strikethrough: true, autolink: true, tasklist: true, footnotes: true },
  render: { unsafe: true },
};
/** The tags whose `id` and `name` GitHub keeps (measured 2026-12-20); it strips any other tag with its attributes. */
const ANCHOR_TAGS = new Set(
  (
    "a b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre " +
    "q rp rt ruby s samp section source span strike strong sub summary sup table tbody td tfoot th thead tr tt ul var"
  ).split(" "),
);
const HEADING = /^h[1-6]$/;
const TABLE = new Set(["table"]);
const TABLE_PARTS = new Set(["thead", "tbody", "tfoot", "tr", "td", "th"]);
/** The tags a `p` closes on its way up to a heading it ends (measured 2026-12-21); any other tag stops it. */
const P_CLOSES = new Set("p h1 h2 h3 h4 h5 h6 tt i b u s strike big small".split(" "));
const FRONT_MATTER_END = /^---[ \t]*$/;
/** The opening `<` of a tag GFM's tag filter prints as text. */
const FILTERED_TAG =
  /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[ \t\n\v\f\r>]|\/>))/gi;
/** An `&` that opens no decimal or hexadecimal reference and no named entity ending in `;`. */
const BARE_AMPERSAND = /&(?!#[0-9]|#[xX][0-9a-fA-F]|[A-Za-z][A-Za-z0-9]*;)/g;

/** `source` with the lines of its YAML front matter made blank. */
function withoutFrontMatter(file: string, source: string): string {
  const lines = source.split(/\r?\n/);
  if (lines[0] !== "---") return source;
  const close = lines.findIndex((line, index) => index > 0 && FRONT_MATTER_END.test(line));
  if (close === -1) throw new Error(`${file}: the front matter opened on line 1 is never closed`);
  return "\n".repeat(close + 1) + lines.slice(close + 1).join("\n");
}

interface Heading {
  /** The text so far, every descendant text node joined until a `p` that ends the heading opens. */
  text: string;
  /** True once a `p` that ends the heading has opened. */
  ended: boolean;
  /** The child nodes seen so far. */
  children: number;
}

interface OpenElement {
  readonly name: string;
  /** The heading this element is; null for any other element. */
  readonly heading: Heading | null;
}

/** The text of each heading of `source` that holds a child node, and its explicit anchors, in document order. */
function read(file: string, source: string): { readonly texts: string[]; readonly explicit: string[] } {
  const open: OpenElement[] = [];
  const headings: Heading[] = [];
  const explicit: string[] = [];
  const inside = (names: ReadonlySet<string>): boolean => open.some((element) => names.has(element.name));
  const parser = new Parser(
    {
      onopentag(name, attributes, implied) {
        const parent = open.at(-1)?.heading;
        if (parent != null) parent.children++;
        if (name === "p" && !implied)
          for (let index = open.length - 1; index >= 0 && P_CLOSES.has(open[index].name); index--) {
            const closed = open[index].heading;
            if (closed !== null) closed.ended = true;
          }
        const kept = !(TABLE_PARTS.has(name) && !inside(TABLE));
        if (kept && ANCHOR_TAGS.has(name))
          for (const [attribute, value] of Object.entries(attributes))
            if ((attribute === "id" || attribute === "name") && value !== "") explicit.push(value);
        const heading = HEADING.test(name) ? { text: "", ended: false, children: 0 } : null;
        if (heading !== null) headings.push(heading);
        open.push({ name, heading });
      },
      ontext(text) {
        const parent = open.at(-1)?.heading;
        if (parent != null) parent.children++;
        for (const element of open)
          if (element.heading !== null && !element.heading.ended) element.heading.text += text;
      },
      onclosetag() {
        open.pop();
      },
    },
    { recognizeSelfClosing: true },
  );
  parser.end(
    markdownToHtml(withoutFrontMatter(file, source), OPTIONS)
      .replace(FILTERED_TAG, "&lt;")
      .replace(BARE_AMPERSAND, "&amp;"),
  );
  return {
    texts: headings.flatMap((heading) => (heading.children === 0 ? [] : [heading.text])),
    explicit,
  };
}

/** The rendered text of each heading of `source`, Markdown and HTML, in document order. */
export function headingTexts(file: string, source: string): string[] {
  return read(file, source).texts;
}

const REMOVED = /[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc} -]/gu;

/** github-slugger's slug of one heading text, before any repeat is numbered. */
export function githubSlug(text: string): string {
  return Array.from(text, (character) => character.toLowerCase())
    .join("")
    .replace(REMOVED, "")
    .replaceAll(" ", "-");
}

/** The anchor of each text, a repeat numbered as the module docblock states. */
function numbered(texts: readonly string[]): string[] {
  const occurrences = new Map<string, number>();
  return texts.flatMap((text) => {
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

/** The anchor of each heading of `source` in document order, a repeat numbered as the module docblock states. */
export function headingAnchors(file: string, source: string): string[] {
  return numbered(headingTexts(file, source));
}

/** The `id` and `name` attributes GitHub keeps on the HTML tags of `source`, as written. */
export function explicitAnchors(file: string, source: string): string[] {
  return read(file, source).explicit;
}

/** Every anchor of `source`: its heading anchors in document order, then its explicit anchors. */
export function markdownAnchors(file: string, source: string): ReadonlySet<string> {
  const { texts, explicit } = read(file, source);
  return new Set([...numbered(texts), ...explicit]);
}
