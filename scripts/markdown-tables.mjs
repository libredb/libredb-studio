/**
 * The one reader of Markdown lines and tables that scripts/readme-check.mjs and scripts/security-check.mjs share, held
 * to GitHub's rendering (`gh api markdown -f mode=gfm`, measured 2026-12-22) by tests/unit/security-check.test.ts and
 * tests/unit/readme-check.test.ts.
 *
 * It reads lines, not the page's block structure, so it can read a table or a row that GitHub does not show: inside a
 * code block or an HTML block, on a line that continues a paragraph of a block quote, a list item or a footnote, and on
 * a line indented as a code block after a table's rows, since a line is read alike at any indentation.
 */

/**
 * The page's lines as GitHub reads them: a leading byte order mark dropped, and a line ended by a line feed, a carriage
 * return or the two together, so each reader of the page numbers its lines alike.
 */
export function pageLines(markdown) {
  return markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
}

/**
 * Splits a markdown row into trimmed cells, dropping the leading and trailing empties. A pipe with a backslash before it
 * is a pipe in its cell, in a code span too, and that backslash is dropped, as GitHub reads a table.
 */
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replaceAll("\\|", "|").trim());
}

/** The block-level tags whose opening or closing tag starts an HTML block on GitHub, whatever follows it on the line. */
const BLOCK_TAGS =
  "address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt " +
  "fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link " +
  "main menu menuitem nav noframes ol optgroup option p param section source summary table tbody td tfoot th thead " +
  "title tr track ul";

/**
 * The lines that are never a row of a table, since GitHub starts another block at each, or ends the table: a blank
 * line, a block quote, a heading, a code fence, a list item, a thematic break, a footnote definition and an HTML block.
 * None is read as a header either, though GitHub reads `2. A | B`, or `# A | B` indented by four, as one when it follows
 * a paragraph's line.
 *
 * GitHub also ends a table at a lone pipe and at a line of a single tag that is not block-level (`<span>`). Both are
 * read as a row here and the lines after them too: GitHub shows those lines as text, their links and commands live, so
 * a guard that stopped there would pass over them.
 */
const NOT_TABLE_LINES = [
  /^[ \t]*$/,
  /^[ \t]*>/,
  /^[ \t]*#{1,6}(?:[ \t]|$)/,
  /^[ \t]*(?:`{3,}[^`]*$|~{3})/,
  /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/,
  /^[ \t]*(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/,
  /^[ \t]*\[\^[^\]\s]+\]:/,
  /^[ \t]*<(?:!--|\?|![A-Z]|!\[CDATA\[)/,
  /^[ \t]*<(?:script|pre|style|textarea)(?:[ \t>]|$)/i,
  new RegExp(`^[ \\t]*</?(?:${BLOCK_TAGS.replaceAll(" ", "|")})(?:[ \\t]|/?>|$)`, "i"),
];

const isTableLine = (line) => !NOT_TABLE_LINES.some((pattern) => pattern.test(line));

/** Whether `line` is the delimiter row of a table whose header has `width` cells. */
function isDelimiter(line, width) {
  if (!line.includes("|") || !isTableLine(line)) return false;
  const row = cells(line);
  return row.length === width && row.every((cell) => /^:?-+:?$/.test(cell));
}

/**
 * Returns every markdown table as { line, header, rows }, `line` being its header's line number: row `i` stands on line
 * `line + 2 + i`. A table is a header line, the delimiter row under it with as many cells, and every line after them up
 * to one of the `NOT_TABLE_LINES`, with or without outer pipes or any pipe at all. A header and its delimiter alone are
 * a table with no rows. A delimiter row that holds no pipe, which makes a table of one column on GitHub, is not read.
 */
export function parseTables(markdown) {
  const lines = pageLines(markdown);
  const tables = [];
  let index = 0;
  while (index + 1 < lines.length) {
    const header = cells(lines[index]);
    if (!isTableLine(lines[index]) || !isDelimiter(lines[index + 1], header.length)) {
      index += 1;
      continue;
    }
    const first = index + 2;
    let end = first;
    while (end < lines.length && isTableLine(lines[end])) end += 1;
    tables.push({ line: index + 1, header, rows: lines.slice(first, end).map(cells) });
    index = end;
  }
  return tables;
}
