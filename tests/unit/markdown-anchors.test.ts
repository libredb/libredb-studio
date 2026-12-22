/**
 * The Markdown anchor reader (tests/helpers/markdown-anchors.ts), held to the anchors GitHub generated for this
 * repository's own documents.
 *
 * Each expected anchor of a case that names a file was read from GitHub's rendering of that file on main
 * (`gh api repos/libredb/libredb-studio/contents/<path> -H "Accept: application/vnd.github.html"`, the
 * `id="user-content-..."` of each heading), so the test pins GitHub's behaviour without a network call. Each other
 * case but the known gaps, whose comments state GitHub's answers, holds the helper's reading to GitHub's rendering of
 * the case's own input (`gh api markdown -f mode=markdown -f text=<input>`) on 2026-12-20, or on the date a comment
 * above it names; the slug cases that name no file, and the repeated headings, were held to it on 2026-12-21. That
 * endpoint reads no front matter, so of the front matter cases a `----` first line and a `---` after a blank first
 * line, which open none, are held to it; that a `...` line closes nothing stands on GitHub's rendering of a public
 * file whose front matter closes with `...`; and that a `--- x` line closes nothing, and that CRLF front matter
 * reads as LF front matter does, stand on the rule alone, not yet confirmed on GitHub.
 */
import { describe, expect, test } from "bun:test";
import {
  explicitAnchors,
  githubSlug,
  headingAnchors,
  headingTexts,
  markdownAnchors,
  markdownBlocks,
} from "../helpers/markdown-anchors";

describe("githubSlug and headingAnchors, against GitHub's rendering", () => {
  test.each([
    [
      "an ampersand between spaces (docs/DISTRIBUTION.md)",
      "# Distribution & Install Guide",
      "distribution--install-guide",
    ],
    ["a colon and an ampersand", "# Part 1: Setup & Configuration", "part-1-setup--configuration"],
    ["parentheses (docs/DISTRIBUTION.md)", "## Network exposure (bind address)", "network-exposure-bind-address"],
    [
      "a number and a slash (docs/HELM_CHART.md)",
      "### 6. ConfigMap / Environment Variables",
      "6-configmap--environment-variables",
    ],
    ["a dot inside a number", "### Adding SAML 2.0", "adding-saml-20"],
    [
      "a code span keeping its underscores",
      "### A Named Schema (`STORAGE_POSTGRES_SCHEMA`)",
      "a-named-schema-storage_postgres_schema",
    ],
    ["a code span with an asterisk", "### Why Not `NEXT_PUBLIC_*`?", "why-not-next_public_"],
    ["an intraword underscore", "### Terraform (helm_release)", "terraform-helm_release"],
    [
      "quotes and a colon",
      '### Store Outage: 503 "ACCOUNT_STORE_UNAVAILABLE"',
      "store-outage-503-account_store_unavailable",
    ],
    ["an em dash", '## Act 1 \u2014 "it knows my database" (2 minutes)', "act-1--it-knows-my-database-2-minutes"],
    [
      "an em dash, a period and a sentence end",
      "### Door 1 \u2014 You created the database. The editor is already beside it.",
      "door-1--you-created-the-database-the-editor-is-already-beside-it",
    ],
    [
      "strong emphasis and a plus (deploy/railway/PUBLISH.md)",
      '### Optional variables (add via "+ New Variable" and mark **Optional**)',
      "optional-variables-add-via--new-variable-and-mark-optional",
    ],
    ["CJK with a full-width question mark", "### 为什么选择 LibreDB Studio？", "为什么选择-libredb-studio"],
    [
      "CJK with full-width parentheses around a code span",
      "### 嵌入到你自己的应用中（`@libredb/studio`）",
      "嵌入到你自己的应用中libredbstudio",
    ],
    ["Hangul", "### LibreDB Studio가 필요한 이유", "libredb-studio가-필요한-이유"],
    [
      "RTL text inside an HTML span",
      '## <span dir="rtl">ایک اور database tool کیوں؟</span>',
      "ایک-اور-database-tool-کیوں",
    ],
    [
      "nested HTML spans",
      '### <span dir="rtl"><span dir="ltr">Database agent (read-only)</span></span>',
      "database-agent-read-only",
    ],
    ["an HTML heading (README.md)", '<h1 align="center">LibreDB Studio</h1>', "libredb-studio"],
    // Held to GitHub's rendering on 2026-12-21.
    ["an emoji shortcode, kept as written", "## :rocket: Launch", "rocket-launch"],
    [
      "capitals lower-cased one by one, a final sigma as σ",
      "## \u0130stanbul \u0130\u00c7\u0130N \u039f\u0394\u039f\u03a3 \u1e9e \u01c4",
      "i\u0307stanbul-i\u0307\u00e7i\u0307n-\u03bf\u03b4\u03bf\u03c3-\u00df-\u01c6",
    ],
  ])("%s", (_name, source, anchor) => {
    expect(headingAnchors("x.md", source)).toEqual([anchor]);
  });

  test("numbers a repeated heading in document order", () => {
    const source = [
      "### What Happens Automatically",
      "### Verify",
      "### Manual Table Creation (Optional)",
      "### What Happens Automatically",
      "### Verify",
      "### Manual Table Creation (Optional)",
    ].join("\n\n");
    expect(headingAnchors("x.md", source)).toEqual([
      "what-happens-automatically",
      "verify",
      "manual-table-creation-optional",
      "what-happens-automatically-1",
      "verify-1",
      "manual-table-creation-optional-1",
    ]);
  });

  test("a suffix that collides with a literal heading is passed over, as many times as it takes, as github-slugger does", () => {
    expect(headingAnchors("x.md", "# Foo-1\n# Foo\n# Foo")).toEqual(["foo-1", "foo", "foo-2"]);
    expect(headingAnchors("x.md", "# Foo\n# Foo\n# Foo-1\n# Foo")).toEqual(["foo", "foo-1", "foo-1-1", "foo-2"]);
  });

  test.each([
    ["a tab after the marks", "##\tTab", ["tab"]],
    ["trailing whitespace", "## Title  ", ["title"]],
    ["three leading spaces", "   ### three", ["three"]],
    ["an HTML heading after the end of a comment", "<!--\n--> <h2>Title</h2>", ["title"]],
    ["a symbol before an underscore, which can open", "## a+_b_", ["ab"]],
    ["an opener between a pair, which pairs no more", "## *a _b* c_", ["a-_b-c_"]],
    ["a closer that takes the nearest opener", "## _a _b_ c_", ["a-b-c"]],
    ["a code span padded on one side only, kept", "## x` a`", ["x-a"]],
    ["an empty heading, which takes no anchor and no number", "#\n\n## ##\n\n# x", ["x"]],
    ["a heading whose slug is empty, which takes no anchor but a number", "## !!!\n\n# -1\n\n## !!!", ["-1", "-2"]],
    ["an underscore run longer than the run that closes it", "## __a_ b", ["_a-b"]],
    ["a fence past three spaces in a list item", "1. item\n\n     ```\n   # Not a heading\n     ```\n\n# A", ["a"]],
    ["a block-level tag past three spaces, which is code", "    <div>\n# A", ["a"]],
    ["a closing block-level tag", "</table> text\n# A\n\n# B", ["b"]],
    ["a block-level tag that interrupts a paragraph", "text\n<div> x\n# A\n\n# B", ["b"]],
    ["a block-level tag with a tab before its attributes", '<div\tclass="x"> text\n# A\n\n# B', ["b"]],
    ["a self-closed block-level tag", "<div/> text\n# A\n\n# B", ["b"]],
    ["the block-level tags p, summary and h3", "<p> text\n# A\n\n<summary> text\n# B\n\n</h3> text\n# C\n\n# D", ["d"]],
    ["a line of spaces and tabs, which ends an HTML block", "<div>\n \t \n# A", ["a"]],
    ["a line of a no-break space, which does not end an HTML block", "<div>\n\u00a0\n# A\n\n# B", ["b"]],
    ["a line holding only some other tag", "<divider>\n# One", []],
    ["a line holding only a tag with attributes", "<img src=\"x.png\" alt='a b' width=10 />\n# A\n\n# B", ["b"]],
    ["a line holding only a closing tag", "</span>\n# A\n\n# B", ["b"]],
    ["a line holding only a tag, after a heading", '# Top\n<img src="x.png">\n# A\n\n# B', ["top", "b"]],
    ["a line holding only a tag, after an empty heading", '#\n<img src="x.png">\n# A\n\n# B', ["b"]],
    ["a line holding only a tag, after a list item's first line", '- item\n<img src="x.png">\n# A', []],
    ["a line holding only a tag, inside a paragraph it cannot interrupt", 'text\n<img src="x.png">\n# A', ["a"]],
    ["a line holding only a tag, after a blank line", 'text\n\n<img src="x.png">\n# A\n\n# B', ["b"]],
    ["a line holding only a tag, after a thematic break", '***\n<img src="x.png">\n# A\n\n# B', ["b"]],
    ["a line holding only a tag, after a comment", '<!-- x -->\n<img src="x.png">\n# A\n\n# B', ["b"]],
    ["a line holding only a tag, after indented code", '    code\n<img src="x.png">\n# A\n\n# B', ["b"]],
    [
      "a comment opened inside a paragraph that a heading ends",
      "text <!-- note\n# Two\n-->\n\n# Three",
      ["two", "three"],
    ],
    [
      "a comment opened inside a paragraph that a heading holding its end ends",
      "text <!-- a\n# Two -->\n# Three",
      ["two---", "three"],
    ],
    ["a comment opened in a heading", "# One <!-- open\n# Two\n-->\n\n# Three", ["one----open", "two", "three"]],
    ["the comment <!-->", "<!-->\n# A\n\n# B", ["a", "b"]],
    ["the comment <!--->", "<!--->\n# A\n\n# B", ["a", "b"]],
    ["a comment opener in indented code", "text\n\n    <!--\n\n# A\n\n-->\n\n# B", ["a", "b"]],
    ["a comment opener in a fence", "```\n<!--\n```\n# A", ["a"]],
    ["a block-level tag after three spaces", "   <div> x\n# A\n\n# B", ["b"]],
    ["a line holding only a tag after three spaces", '   <img src="x.png">\n# A\n\n# B', ["b"]],
    ["a comment opener after three spaces", "   <!--\n# A\n-->\n\n# B", ["b"]],
    ["a line holding only a tag, after a block quote's first line", '> quote\n<img src="x.png">\n# A', []],
    ["a line holding only a tag, after an ordered list item's first line", '1. item\n<img src="x.png">\n# A', []],
    [
      "a line holding only a tag, after a line indented inside a paragraph",
      'text\n    more\n<img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag, after a fence that ended a paragraph",
      'text\n```\nx\n```\n<img src="x.png">\n# A\n\n# B',
      ["b"],
    ],
    ["a line holding an incomplete tag", '<img src="x.png"\n# A', ["a"]],
    ["a line holding only a tag with an attribute that has no value", "<input disabled>\n# A\n\n# B", ["b"]],
    ["a tilde fence whose info string holds a backtick", "~~~ a`b\n# Not\n~~~\n# A", ["a"]],
    ["two spaces after the marks", "##  Two  spaces", ["two--spaces"]],
    ["an HTML heading in a code span", "`<h2>x</h2>`\n\n# A", ["a"]],
    ["an HTML heading in indented code", "    <h2>x</h2>\n\n# A", ["a"]],
    ["an HTML heading that only a close of its own level closes", "<h2>a</h3> b</h2>", ["a-b"]],
    ["an HTML heading inside an ATX heading, which ends the ATX heading's text", "# One <h2>Two</h2>", ["one-", "two"]],
    ["an HTML heading inside an ATX heading after two spaces", "#  One <h2>Two</h2>", ["one-", "two"]],
    ["text after an HTML heading inside an ATX heading", "## One <h3>Two</h3> three\n\n# B", ["one-", "two", "b"]],
    ["a line holding only a tag, after a list item's continuation line", '- item\n  more\n<img src="x.png">\n# A', []],
    ["a line holding only a tag, after a lazy line of a list item", '- item\nmore\n<img src="x.png">\n# A', []],
    ["a line holding only a tag, after a lazy line of a block quote", '> q\nmore\n<img src="x.png">\n# A', []],
    [
      "a line holding only a tag, after a list item's paragraph past a blank line",
      '- item\n\n  para\n<img src="x.png">\n# A',
      [],
    ],
    ["a line holding only a tag, indented inside a list item's paragraph", '- item\n  <img src="x.png">\n# A', ["a"]],
    [
      "a line holding only a tag, after a paragraph past a block quote and a blank line",
      '> q\n\n  text\n<img src="x.png">\n# A',
      ["a"],
    ],
    ["a line holding only a tag, after a paragraph under an empty list item", '-\nmore\n<img src="x.png">\n# A', ["a"]],
    [
      "a line holding only a tag, after an item numbered 2, which cannot interrupt a paragraph",
      'text\n2. item\n<img src="x.png">\n# A',
      ["a"],
    ],
    ["a line holding only a tag, after a table row", '| a |\n|---|\n| b |\n<img src="x.png">\n# A', []],
    [
      "a line holding only a tag, after a table row without a pipe",
      '| a |\n|---|\n| b |\ntext\n<img src="x.png">\n# A',
      [],
    ],
    [
      "a line holding only a tag, after a table whose header ends a paragraph",
      'text\n| a |\n|---|\n<img src="x.png">\n# A',
      [],
    ],
    ["a line holding only a tag, after a table of no outer pipes", 'a | b\n--|--\n<img src="x.png">\n# A', []],
    [
      "a line holding only a tag, after a table whose header holds an escaped pipe",
      '| a \\| b |\n|---|\n<img src="x.png">\n# A',
      [],
    ],
    [
      "a line holding only a tag, after a delimiter row of another cell count",
      '| a | b |\n|---|\n<img src="x.png">\n# A',
      ["a"],
    ],
    ["a line holding only a tag, after a table of no pipes", 'a\n:-:\n<img src="x.png">\n# A', []],
    [
      "a line holding only a tag, after a paragraph under a line of hyphens alone",
      '!!!\n--\nmore\n<img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag, after a table and a blank line",
      '| a |\n|---|\n\ntext\n<img src="x.png">\n# A',
      ["a"],
    ],
    // Held to GitHub's rendering on 2026-12-21.
    [
      "a line holding only a tag, indented less than the text of an item holding a thematic break",
      '-   ***\n  <img src="x.png">\n# A',
      [],
    ],
    ["a line holding only a tag, indented less than a bullet item's text", '- item\n <img src="x.png">\n# A', []],
    [
      "a line holding only a tag, indented less than the text a tab after the marker starts",
      '-\titem\n  <img src="x.png">\n# A',
      [],
    ],
    [
      "a line holding only a tag, indented inside an item whose text starts with indented code",
      '-     code\n  <img src="x.png">\n# A',
      ["a"],
    ],
    ["a line holding only a tag, indented less than an ordered item's text", '1. item\n  <img src="x.png">\n# A', []],
    [
      "a line indented less than a list item's text past a blank line, which ends the item",
      '- item\n\n text\n<img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a fence indented less than a list item's text, which ends the item",
      '- item\n ```\n x\n ```\n  more\n<img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag in an outer list item, which an unindented heading ends",
      '- a\n  - b\n  <img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag in an outer list item, which an indented heading does not end",
      '- a\n  - b\n  <img src="x.png">\n  # A',
      [],
    ],
    [
      "a line holding only a tag in a list item past a blank line, which an unindented heading ends",
      '- item\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    ["a block-level tag in a list item, which an unindented heading ends", "- item\n  <div>\n# A", ["a"]],
    ["a line holding only a tag under an empty list item", '-\n  <img src="x.png">\n# A', ["a"]],
    ["a delimiter row under a heading, which opens no table", '# H\n|---|\ntext\n<img src="x.png">\n# A', ["h", "a"]],
    ["a table that a heading ends", '| a |\n|---|\n# H\ntext\n<img src="x.png">\n# A', ["h", "a"]],
    ["a table that a fence ends", '| a |\n|---|\n```\nx\n```\ntext\n<img src="x.png">\n# A', ["a"]],
    ["a table that an empty list item ends", '| a |\n|---|\n-\ntext\n<img src="x.png">\n# A', ["a"]],
    ["a line opening with a hyphen and no space, which is text", '-x\n<img src="x.png">\n# A', ["a"]],
    ["a line opening with strong emphasis, which is text", '**bold** text\n<img src="x.png">\n# A', ["a"]],
    [
      "a fence indented under a list item, which keeps the item",
      '- item\n  ```\n  x\n  ```\n  more\n<img src="x.png">\n# A',
      [],
    ],
    [
      "an unindented fence under a list item, which ends the item",
      '- item\n```\nx\n```\n  more\n<img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a lone tag indented in a list item after a blank line, with an indented heading",
      '- item\n\n  <img src="x.png">\n  # A',
      [],
    ],
    [
      "an unindented line after a heading indented in a list item, which is not lazy",
      '- item\n  # H\nmore\n<img src="x.png">\n# A',
      ["h", "a"],
    ],
    [
      "an indented line after a block quote, which is no lazy text line for the tag",
      '> q\n    more\n<img src="x.png">\n# A',
      [],
    ],
    ["a lone tag under an empty list item past a blank line, which ends the item", '-\n\n  <img src="x.png">\n# A', []],
    ["a block-level tag under an empty list item past a blank line", "-\n\n  <div>\n# A", []],
    ["a lone tag under an empty ordered item past a blank line", '1.\n\n   <img src="x.png">\n# A', []],
    ["a lone tag under an empty list item past two blank lines", '-\n\n\n  <img src="x.png">\n# A', []],
    ["a block-level tag indented under a spaced thematic break, which opens no item", "* * *\n  <div>\n# A", []],
    ["a block-level tag past a blank line under a spaced thematic break", "- - -\n\n  <div>\n# A", []],
    ["a block-level tag under a spaced thematic break after a paragraph", "text\n\n* * *\n  <div>\n# A", []],
    ["a block-level tag after a lazy line under an item holding a thematic break", "- ***\nmore\n  <div>\n# A", []],
    ["a block-level tag after a lazy line under an item holding a heading", "- # h\nmore\n  <div>\n# A", ["h"]],
    [
      "a line holding only a tag after an unindented line under an item holding a heading, which is not lazy",
      '- # h\nmore\n<img src="x.png">\n# A',
      ["h", "a"],
    ],
    [
      "a line holding only a tag, indented to the column a tab after the marker reaches",
      '- \titem\n   <img src="x.png">\n# A',
      [],
    ],
    [
      "a fence after a block-level tag in a list item, which ends the HTML block",
      "- item\n  <div>\n```\nx\n```\n  # B",
      ["b"],
    ],
    [
      "a line holding only a tag in a list item that follows a nested one",
      '- a\n  - b\n- c\n  <img src="x.png">\n  # A',
      ["a"],
    ],
    [
      "a line holding only a tag after a paragraph that returns from a nested item",
      '- a\n  - b\n\n  text\n  <img src="x.png">\n  # A',
      ["a"],
    ],
    [
      "a line holding only a tag after an item numbered 2, which cannot interrupt a list item's paragraph",
      '- a\n  2. b\n  <img src="x.png">\n  # A',
      ["a"],
    ],
    [
      "a line holding only a tag after a paragraph under an empty list item past a blank line",
      '-\n  more\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag after a line that ends an empty nested list item",
      '- a\n\n  -\n  b\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag after a paragraph that follows a list item holding only a tag",
      '- a\n- <img src="x.png">\nmore\n<img src="x.png">\n# A',
      ["a"],
    ],
  ])("reads %s as GitHub does", (_name, source, anchors) => {
    expect(headingAnchors("x.md", source)).toEqual(anchors);
  });

  test("the slug keeps letters, marks, numbers, connector punctuation and hyphens, and does not collapse hyphens", () => {
    expect(githubSlug("A  -- B_c ¿Ñ? 9")).toBe("a-----b_c-ñ-9");
    expect(githubSlug("नमस्ते")).toBe("नमस्ते");
  });

  test("the slug keeps an alphabetic symbol and a letter number, and drops any other number that is not a digit", () => {
    expect(githubSlug("x² + y²")).toBe("x--y");
    expect(githubSlug("H₂O")).toBe("ho");
    expect(githubSlug("½ cup")).toBe("-cup");
    expect(githubSlug("Ⓐ and Ⅳ")).toBe("ⓐ-and-ⅳ");
  });
});

describe("headingTexts", () => {
  test.each([
    ["a closing run of marks", "## Title ##", "Title"],
    ["a closing run after a tab", "## foo\t##", "foo"],
    ["a hash that closes nothing", "## C# and F#", "C# and F#"],
    ["a code span", "## Run `bun run test` now", "Run bun run test now"],
    ["a link", "## See [the guide](guide.md#part) here", "See the guide here"],
    ["an image, which contributes nothing", "## ![logo](logo.png) Features", " Features"],
    ["emphasis", "## *one* **two** _three_ ~~four~~", "one two three four"],
    ["an underscore run longer than the run that closes it", "## __a_ b", "_a b"],
    ["a backslash escape", "## a\\_b\\*", "a_b*"],
    ["an entity", "## a &lt; b &#8212; c", "a < b \u2014 c"],
    ["an entity inside a code span, kept as written", "## `&lt;`", "&lt;"],
    ["an HTML tag and a comment", "## a <sup>2</sup><!-- note --> b", "a 2 b"],
    ["an autolink", "## <https://example.com>", "https://example.com"],
    ["an email autolink", "## <a@b.co> x", "a@b.co x"],
    ["brackets and parentheses that are no link", "## [a] b (c)", "[a] b (c)"],
    ["a backslash before a character it does not escape, kept", "## a\\b c", "a\\b c"],
    ["a hex entity", "## a &#x2014; b &#X41;", "a \u2014 b A"],
    ["a NUL or out-of-range numeric entity as the replacement character", "## a&#0;b&#1114112;", "a\ufffdb\ufffd"],
    ["an entity that stands for a delimiter, kept as text", "## &#42;a&#42;", "*a*"],
    ["an escaped delimiter, kept as text", "## \\*a\\* \\_b\\_", "*a* _b_"],
    ["a delimiter inside a code span, kept as text", "## `*a*` `_b_`", "*a* _b_"],
    ["a code span padded by one space on each side, unpadded", "## ` a ` `  b  `", "a  b "],
    ["a code span of spaces only, kept as written", "## x`  `y", "x  y"],
    ["a backtick run that closes nothing, as text", "## a ` b", "a ` b"],
    ["an intraword underscore pair", "## snake_case_name", "snake_case_name"],
    ["an intraword underscore that cannot open", "## a_b c_", "a_b c_"],
    ["an intraword underscore that cannot close", "## _a b_c", "_a b_c"],
    ["strikethrough runs of different length, which do not pair", "## ~~a~ b", "~~a~ b"],
    ["delimiters of different kinds, which do not pair", "## *a_ b", "*a_ b"],
    ["an escaped bracket in a link's text", "## [a\\]b](x.md) c", "a]b c"],
    ["a bracket pair nested in a link's text", "## [a [b] c](x.md) d", "a [b] c d"],
    ["an HTML heading's tags and comment, dropped", "<h2><b>a</b><!-- x --> c</h2>", "a c"],
    ["an HTML heading's entities, resolved", "<h2>a &amp; b &#x41;</h2>", "a & b A"],
    ["an HTML heading written in upper case", "<H2>Title</H2>", "Title"],
    ["a no-break space around the content, kept as CommonMark keeps it", "## \u00a0a\u00a0", "\u00a0a\u00a0"],
  ])("renders %s", (_name, source, text) => {
    expect(headingTexts("x.md", source)).toEqual([text]);
  });

  test.each([
    ["a fenced line", "```md\n# Not a heading\n```"],
    ["a line indented four spaces", "    # Not a heading"],
    ["a hash with no space after it", "#Not a heading"],
    ["a line inside a tilde fence of a list item", "1. item\n\n   ~~~\n   # Not a heading\n   ~~~"],
    ["a fence that a fence of the other character does not close", "```\n~~~\n# Not a heading\n```"],
    ["a fence that a shorter run does not close", "````\n```\n# Not a heading\n````"],
    ["a fence that a run with text after it does not close", "```\n``` x\n# Not a heading\n```"],
    ["seven marks", "####### Not a heading"],
    ["an empty heading of a closing run only", "## ##"],
    ["a line inside an HTML comment block", "<!--\n# Not a heading\n-->"],
    ["the line that closes an HTML comment", "<!--\n# Not a heading -->"],
    ["a line inside an HTML block opened by a block-level tag", "<div>\n## Not a heading\n</div>"],
    ["an upper-case block-level tag with attributes", "<DETAILS open> text\n# Not a heading"],
    ["YAML front matter", "---\nname: x\n# a comment\n---"],
    ["a seventh-level HTML heading", "<h7>Not a heading</h7>"],
    ["a tag whose name only starts with h2", "<h2x>Not a heading</h2x>"],
  ])("reads no heading in %s", (_name, source) => {
    expect(headingTexts("x.md", source)).toEqual([]);
  });

  test("a backtick line whose info string holds a backtick opens no fence, and a CRLF text reads as LF", () => {
    expect(headingTexts("x.md", "```a`b\n# One\r\n# Two\r\n")).toEqual(["One", "Two"]);
  });

  test("an HTML block ends at a blank line, and a block-level tag is read by its whole name", () => {
    expect(headingTexts("x.md", "<div>\n# Not a heading\n\n# One\n</div>")).toEqual(["One"]);
    expect(headingTexts("x.md", "<divider> text\n# One")).toEqual(["One"]);
  });

  test("front matter opens on a first line `---` alone and closes only at the next `---` line, in LF or CRLF", () => {
    expect(headingTexts("x.md", "---\nx: 1\n...\n# One\n---\n# Two")).toEqual(["Two"]);
    expect(headingTexts("x.md", "---\n--- x\n# One\n---\n# Two")).toEqual(["Two"]);
    expect(headingTexts("x.md", "----\n# One\n----")).toEqual(["One"]);
    expect(headingTexts("x.md", "\n---\n# One\n---")).toEqual(["One"]);
    expect(headingTexts("x.md", "---\r\ntitle: x\r\n# One\r\n---\r\n# Two\r\n")).toEqual(["Two"]);
  });

  test("a fence inside an HTML block is HTML text, and does not open", () => {
    expect(headingTexts("x.md", "<div>\n```\n\n# One")).toEqual(["One"]);
  });

  test("an unclosed front matter block is refused by file", () => {
    expect(() => headingTexts("x.md", "---\nname: x\n# a comment\n")).toThrow(
      "x.md: the front matter opened on line 1 is never closed",
    );
  });
});

describe("explicitAnchors and markdownAnchors", () => {
  test("reads a name or id attribute of an HTML tag outside code", () => {
    const source =
      '<a name="install"></a>\n<div id=\'top\' class="x">\n\n`<a id="in-code">`\n```\n<a id="fenced">\n```';
    expect(explicitAnchors("x.md", source)).toEqual(["install", "top"]);
  });

  test("leaves out an attribute inside an HTML comment, and reads one after the comment closes", () => {
    expect(explicitAnchors("x.md", '<!-- <a name="gone"></a> -->\n<!--\n<a id="gone-too">\n-->')).toEqual([]);
    expect(explicitAnchors("x.md", '<!-- <a id="gone"> --> <a id="one">\n<!--\nx\n--> <a id="two">')).toEqual([
      "one",
      "two",
    ]);
    expect(explicitAnchors("x.md", '<a id="one"> <!-- <a id="gone">\n-->')).toEqual(["one"]);
  });

  test("reads an attribute after a comment opener that is text: unclosed in its paragraph, or escaped", () => {
    expect(explicitAnchors("x.md", 'text <!-- <a id="gone"></a>\nmore --> <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", 'text <!-- <a id="gone"></a>\nmore\nthird --> <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", 'text <!-- <a id="kept"></a>\n\n--> <a id="y"></a>')).toEqual(["kept", "y"]);
    expect(explicitAnchors("x.md", '\\<!-- <a id="x"></a>\n-->')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '# One <!-- <a id="a"></a>\ntext -->')).toEqual(["a"]);
  });

  test.each([
    ["a heading", 'text <!-- <a id="a"></a>\n# Two\n-->'],
    ["a fence", 'text <!-- <a id="a"></a>\n```\n-->\n```'],
    ["a thematic break", 'text <!-- <a id="a"></a>\n***\n-->'],
    ["a comment block", 'text <!-- <a id="a"></a>\n<!-- b -->'],
    ["a block-level tag", 'text <!-- <a id="a"></a>\n<div> -->'],
  ])("reads an attribute past a comment opener whose paragraph %s ends", (_name, source) => {
    expect(explicitAnchors("x.md", source)).toEqual(["a"]);
  });

  test.each([
    ["a bullet list item", 'text <!-- <a id="a"></a>\n- item --> <a id="b"></a>', ["a", "b"]],
    ["a plus list item", 'text <!-- <a id="a"></a>\n+ item --> <a id="b"></a>', ["a", "b"]],
    ["an ordered list item numbered 1", 'text <!-- <a id="a"></a>\n1. item --> <a id="b"></a>', ["a", "b"]],
    [
      "an ordered list item numbered 1 with a parenthesis",
      'text <!-- <a id="a"></a>\n1) item --> <a id="b"></a>',
      ["a", "b"],
    ],
    ["a block quote", 'text <!-- <a id="a"></a>\n> q --> <a id="b"></a>', ["a", "b"]],
    [
      "an ordered list item numbered 2, which does not end it",
      'text <!-- <a id="a"></a>\n2. item --> <a id="b"></a>',
      ["b"],
    ],
    // Held to GitHub's rendering on 2026-12-21.
    ["an empty bullet, which does not end it", 'text <!-- <a id="a"></a>\n*\n--> <a id="b"></a>', ["b"]],
  ])("reads the attributes around a comment opener whose paragraph %s may end", (_name, source, anchors) => {
    expect(explicitAnchors("x.md", source)).toEqual(anchors);
  });

  test("leaves out an attribute in indented code, and reads one indented inside a list item", () => {
    expect(explicitAnchors("x.md", '    <a id="x"></a>\n\n# A')).toEqual([]);
    expect(explicitAnchors("x.md", '- item\n\n    <a id="x"></a>')).toEqual(["x"]);
  });

  // Held to GitHub's rendering on 2026-12-21.
  test("reads an attribute indented under a list item's text column, and leaves out one in code past it or past the item", () => {
    expect(explicitAnchors("x.md", '- item\n\n      <a id="x"></a>')).toEqual([]);
    expect(explicitAnchors("x.md", '-\n     <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '-\n      <a id="x"></a>')).toEqual([]);
    expect(explicitAnchors("x.md", '- a\n  - b\n\n  text\n\n     <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '1.   item\n\n    <a id="x"></a>')).toEqual([]);
    expect(explicitAnchors("x.md", '- item\n\n text\n\n    <a id="x"></a>')).toEqual([]);
  });

  // Held to GitHub's rendering on 2026-12-21.
  test("leaves out an attribute in indented code after a table", () => {
    expect(explicitAnchors("x.md", '| a |\n|---|\n    <a id="x"></a>')).toEqual([]);
  });

  // Held to GitHub's rendering on 2026-12-21.
  test("reads an attribute indented under a nested list item's text column, and leaves out one in code past it", () => {
    expect(explicitAnchors("x.md", '-    item\n\n      <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '- a\n  - b\n\n      <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '- a\n  - b\n\n  text\n\n      <a id="x"></a>')).toEqual([]);
    expect(explicitAnchors("x.md", '- a\n    - b\n\n      <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '- a\n\n    - b\n\n        <a id="x"></a>')).toEqual(["x"]);
  });

  // Held to GitHub's rendering on 2026-12-21.
  test("reads an attribute on an indented lazy line of a block quote", () => {
    expect(explicitAnchors("x.md", '> q\n    <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '> - item\n    <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '> q\n> <img src="x.png">\n    <a id="x"></a>')).toEqual(["x"]);
    expect(explicitAnchors("x.md", '> q\n> 2. # h\n    <a id="x"></a>')).toEqual(["x"]);
  });

  // Held to GitHub's rendering on 2026-12-21.
  test.each([
    ["an empty quote line", '>\n    <a id="x"></a>'],
    ["a blank line", '> q\n\n    <a id="x"></a>'],
    ["a thematic break", '> ***\n    <a id="x"></a>'],
    ["a block-level tag", '> <div>\n    <a id="x"></a>'],
    ["a block-level tag before text", '> <div> text\n    <a id="x"></a>'],
    ["only a tag", '> <img src="x.png">\n    <a id="x"></a>'],
    ["a comment", '> <!-- c -->\n    <a id="x"></a>'],
    ["a fence", '> ```\n> x\n> ```\n    <a id="x"></a>'],
    ["a heading", '> # h\n    <a id="x"></a>'],
    ["a heading in a list item", '- a\n  > # h\n      <a id="x"></a>'],
    ["a list item holding a heading", '> - # h\n    <a id="x"></a>'],
  ])("leaves out an attribute in indented code after a block quote line holding %s", (_name, source) => {
    expect(explicitAnchors("x.md", source)).toEqual([]);
  });

  test("reads an attribute only of a tag GitHub keeps, and leaves out an empty one", () => {
    expect(
      explicitAnchors(
        "x.md",
        '<foo id="f1">\n\n<span id="s1">x</span> <abbr id="ab">y</abbr> <section name="se">z</section>',
      ),
    ).toEqual(["s1", "se"]);
    expect(
      explicitAnchors(
        "x.md",
        '<table id="t"><thead id="h"><tr id="r"><th id="c">x</th></tr></thead><tbody id="b"><tr><td id="d">y</td></tr></tbody></table>',
      ),
    ).toEqual(["t", "h", "r", "c", "b", "d"]);
    expect(explicitAnchors("x.md", '<a id="">x</a> <a id="z">')).toEqual(["z"]);
  });

  test("reads the first attribute named id and the first named name, in any case and quoted or not, not one that ends in it", () => {
    expect(explicitAnchors("x.md", '<a data-id="no" data-name="no" ID="up" id="dup">')).toEqual(["up"]);
    expect(explicitAnchors("x.md", '<a NAME="Up"></a> <a name=plain></a> <a id=first id="second"></a>')).toEqual([
      "Up",
      "plain",
      "first",
    ]);
    expect(explicitAnchors("x.md", '<a name="n" id="i"></a> <a id = "spaced"></a>')).toEqual(["n", "i", "spaced"]);
  });

  test("reads an attribute inside an HTML block and leaves out one in front matter", () => {
    expect(explicitAnchors("x.md", '---\nx: <a id="no">\n---\n<div id="top">\n<a name="in-block">')).toEqual([
      "top",
      "in-block",
    ]);
  });

  test("holds every heading anchor and every explicit anchor", () => {
    expect([...markdownAnchors("x.md", '# Intro\n<a id="here"></a>\n## Intro')]).toEqual(["intro", "intro-1", "here"]);
  });
});

describe("markdownAnchors, against GitHub's rendering of the input", () => {
  // Held to GitHub's rendering on 2026-12-21.
  test.each([
    [
      "a whitespace-only line indented to an empty item's text column, which keeps the item",
      '-\n  \n  text\n<img src="x.png">\n# A',
      [],
    ],
    ["a tab-only line under an empty item, which keeps the item", '-\n\t\n  text\n<img src="x.png">\n# A', []],
    [
      "a whitespace-only line indented to a nested empty item's text column",
      '- a\n\n  -\n    \n    text\n  <img src="x.png">\n  # A',
      [],
    ],
    ["a line of one space under an empty item, which ends the item", '-\n \n  text\n<img src="x.png">\n# A', ["a"]],
    ["an id indented under an empty item past a whitespace-only line", '-\n  \n     <a id="x"></a>', ["x"]],
    [
      "a lone hyphen under a list item's paragraph, which underlines a setext heading",
      '- t\n  -\n  <img src="x.png">\n  # A',
      ["t"],
    ],
    ["an id indented past a setext underline in a list item", '- t\n  -\n        <a id="x"></a>', ["t"]],
    [
      "a line after a setext underline in an ordered item, then a blank line",
      '1. a\n   -\nmore\n\n    <a id="x"></a>',
      ["a"],
    ],
    [
      "a line after a setext underline in an ordered item, then a thematic break",
      '1. a\n   -\nmore\n   ***\n    <a id="x"></a>',
      ["a"],
    ],
    ["a heading four spaces past a block quote marker", '>    # h\n    <a id="x"></a>', ["h"]],
    ["a heading a tab past a block quote marker", '>\t# h\n    <a id="x"></a>', ["h"]],
    ["a thematic break four spaces past a block quote marker", '>    ***\n    <a id="x"></a>', []],
    ["a thematic break a tab past a block quote marker", '>\t***\n    <a id="x"></a>', []],
    ["indented code in a block quote", '>     code\n    <a id="x"></a>', []],
    [
      "a line holding only a tag after a list item in a block quote",
      '> - a\n> <img src="x.png">\n    <a id="x"></a>',
      [],
    ],
    ["an empty list item after a list item in a block quote", '> - a\n> -\n    <a id="x"></a>', []],
    ["a heading in an ordered item numbered 2 in a block quote", '> 1. a\n> 2. # h\n    <a id="x"></a>', ["h"]],
    [
      "a block-level tag after a line under an item whose text starts with indented code",
      "-     code\nmore\n  <div>\n# A",
      [],
    ],
    [
      "a block-level tag on a block quote line, then another block quote line",
      '> <div> t\n> q\n     <a id="x"></a>',
      [],
    ],
    [
      "a spaced thematic break indented under a list item past a blank line",
      '- a\n\n    * * *\n\n      <a id="x"></a>',
      [],
    ],
    ["a spaced thematic break indented under a list item's first line", '- a\n    - - -\n\n      <a id="x"></a>', []],
    [
      "an HTML heading after a spaced thematic break in an ordered item",
      "1. a\n\n     - - -\n\n         <h2>T</h2>",
      [],
    ],
    ["a heading in a nested ordered item numbered 2", '- a\n\n    2. c\n\n       # H\n      <a id="x"></a>', ["h"]],
    [
      "an HTML heading in a nested item marked with a parenthesis",
      '- a\n     1) c\n\n         <h2>T</h2>\n       <a id="x"></a>',
      ["t"],
    ],
    ["an empty item after a block quote on an item's first line", '- > q\n  -\n         <a id="x"></a>', []],
    ["an empty item after an ordered item on an item's first line", '- 1. a\n   -\n         <a id="x"></a>', []],
    [
      "an item numbered 2 after an ordered item on an item's first line",
      '- 1. a\n  2. b\n  <img src="x.png">\n  # A',
      [],
    ],
    ["an item numbered 2 under an item's paragraph", '- a\n  2. b\n  <img src="x.png">\n  # A', ["a"]],
    [
      "a block-level tag after a fence under an empty item and a blank line",
      '-\n  ```\n  x\n  ```\n\n  <div>\n***\n    <a id="x"></a>',
      [],
    ],
    [
      "a line holding only a tag after a fence under an empty item and a blank line",
      '-\n  ```\n  x\n  ```\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    ["a line holding only a tag in a list item in a block quote", '> q\n> - <img src="x.png">\n    <a id="x"></a>', []],
    ["an empty list item in a block quote", '> -\n    <a id="x"></a>', []],
    [
      "a list item holding only a tag after a block quote",
      '> q\n- <img src="x.png">\nmore\n<img src="x.png">\n# A',
      ["a"],
    ],
    ["a block quote line holding only a tag after a list item", '- a\n> <img src="x.png">\n    <a id="x"></a>', []],
    [
      "a line holding only a tag after an empty nested item and a blank line",
      '- a\n\n  -\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    [
      "a line holding only a tag after an empty nested item and two blank lines",
      '- a\n\n  -\n\n\n  <img src="x.png">\n# A',
      ["a"],
    ],
    [
      "an id indented under a nested item past a blank line",
      '- a\n    - b\n\n      - c\n\n          <a id="x"></a>',
      ["x"],
    ],
    [
      "a line holding only a tag after an item of trailing spaces and a blank line",
      '-  \n\n  <img src="x.png">\n# A',
      [],
    ],
    ["a line holding only a tag after a setext underline of hyphens", 't\n-\n<img src="x.png">\n# A', ["t"]],
    ["an id indented four spaces after a setext underline of hyphens", 't\n-\n    <a id="x"></a>', ["t"]],
    [
      "a line holding only a tag after a setext underline of equals signs in a list item",
      '- t\n  ===\n  <img src="x.png">\n  # A',
      ["t"],
    ],
    ["a whitespace-only line and a blank line under an empty item", '-\n  \n\n  text\n<img src="x.png">\n# A', ["a"]],
    ["a thematic break indented under a list item past a blank line", '- a\n\n    ***\n\n      <a id="x"></a>', []],
    [
      "a heading in a nested item and an id indented less than its text",
      '- a\n\n    - c\n\n      # H\n     <a id="x"></a>',
      ["h", "x"],
    ],
    ["a heading after a block-level tag on a list item's first line", "- <div>\n  # A", []],
    [
      "a heading after a line holding only a tag under an item opening a block quote",
      '- > q\n  <img src="x.png">\n  # A',
      [],
    ],
    [
      "a heading after a line holding only a tag under an item opening a nested item",
      '- - a\n  <img src="x.png">\n  # A',
      [],
    ],
    ["a heading after a block-level tag indented four spaces in a list item", "- item\n\n    <div>\n  # A", []],
    ["a heading after a block-level tag in a nested item numbered 2", "- a\n  2. b\n     <div>\n  # A", []],
    ["a fence closer indented four spaces, which is fence content", "```\n    ```\n# A\n```\n```", []],
    [
      "an unindented fence line under a fence in a list item, which opens a new fence",
      "- item\n  ```\n  x\n```\n# A\n```\n```",
      [],
    ],
    ["an id indented four spaces after a setext heading", 't\n===\n    <a id="x"></a>', ["t"]],
    ["an id indented four spaces after a setext heading in a block quote", '> t\n> ===\n    <a id="x"></a>', ["t"]],
    ["an id indented four spaces after a table in a block quote", '> | a |\n> |---|\n    <a id="x"></a>', []],
    ["a comment that outlives the HTML block it opened in", "<div>\n<!-- x\n\n# A\n\n-->\n\n# B", []],
    [
      "a comment opened in a paragraph line of an HTML block that it outlives",
      '<span>\ntext <!-- <a id="a"></a>\n\n# A\n\n-->\n\n# B',
      [],
    ],
    ["an HTML heading split over lines", "\n<h2>\nTitle\n</h2>", ["title"]],
    ["an unknown named entity, which is text", "\n## a &bogus; b", ["a-bogus-b"]],
    ["an unclosed HTML comment, which runs to the end of the document", "# One\n<!-- note\n# Two\n", ["one"]],
    ["an unclosed fence, which runs to the end of the document", "text\n```ts\n# a\n", []],
    ["an ATX heading holding only an HTML heading", "\n# <h2>x</h2>", ["x"]],
    ["a heading after a textarea line and a blank line", "<textarea>\n\n# A", []],
    [
      "an id on a list item outside a list, kept, and on a table cell outside a table, dropped",
      '<li id="x">a</li>\n\n<td id="y">b</td>\n\n<ul><li id="z">c</li></ul>',
      ["x", "z"],
    ],
    ["a footnote and its reference", "A[^1]\n\n[^1]: note", ["fnref-1", "fn-1"]],
    [
      "a tag GitHub's tag filter prints as text, named in prose",
      'Set the <title> of the page.\n\n## After Title Tag\n\n<a id="after-title-id"></a>\n\nUse a <script> tag or a <style> tag.\n\n## After Script Word\n\nA <textarea> is a form control.\n\n## After Textarea Word\n\nEmbed: <iframe src="https://example.com" />\n\n## After Iframe\n\ntext <plaintext> more\n\n## After Plaintext',
      [
        "after-title-tag",
        "after-script-word",
        "after-textarea-word",
        "after-iframe",
        "after-plaintext",
        "after-title-id",
      ],
    ],
    [
      "an id inside each tag GitHub's tag filter prints as text",
      '<xmp><a id="inxmp"></a></xmp> <iframe><a id="iniframe"></a></iframe> <noembed><a id="innoembed"></a></noembed> <noframes><a id="innoframes"></a></noframes>\n\n<script><a id="inscript"></a></script>\n\n<style><a id="instyle"></a></style>\n\n<title><a id="intitle"></a></title>\n\n<textarea><a id="intextarea"></a></textarea>\n\n## After Raw Text Tags',
      [
        "after-raw-text-tags",
        "inxmp",
        "iniframe",
        "innoembed",
        "innoframes",
        "inscript",
        "instyle",
        "intitle",
        "intextarea",
      ],
    ],
    [
      "an HTML heading holding a legacy entity with no semicolon, which is text",
      '<h2><em>Nested</em> <code>code</code> &amp; <a href="#x">link</a> &copy; R&D &copy 2024&nbsp;x</h2>',
      ["nested-code--link--rd-copy-2024x"],
    ],
    [
      "attribute values, a legacy entity with no semicolon kept as text",
      '<a id="a&amp;b"></a> <a name="c&copy"></a> <a id="x y"></a> <a id=" pad "></a> <a id="\u00dcn\u00ef-c\u00f4d\u00e9"></a> <a id=\'sq"q\'></a> <a id=bare&amp;v></a> <a\nid="multi-line"\nname="second"></a> <a id></a> <a id="dup" id="dup2" name="nm"></a>\n\n## After Attributes',
      [
        "after-attributes",
        "a&b",
        "c&copy",
        "x y",
        " pad ",
        "\u00dcn\u00ef-c\u00f4d\u00e9",
        'sq"q',
        "bare&v",
        "multi-line",
        "second",
        "dup",
        "nm",
      ],
    ],
    [
      "a p inside an HTML heading, where GitHub ends the heading, and other block children, which it keeps",
      "<h2>Block child<p>para in heading</p> tail</h2>\n\n<h3><div>Div In Heading</div></h3>\n\n<h4>List<ul><li>item</li></ul></h4>\n\n<h5><span>Span In Heading</span></h5>\n\n## After Block Children",
      ["block-child", "div-in-heading", "listitem", "span-in-heading", "after-block-children"],
    ],
    [
      "an unclosed HTML heading followed by a paragraph, which ends the heading",
      "<h4>Unclosed four\n\ntext after\n\n# Next Heading",
      ["unclosed-four", "next-heading"],
    ],
    [
      "a p inside an HTML heading through an inline or block tag, which does not end the heading, and through b or i, which does",
      '<h2><span>Span <p>para one</p></span> tail one</h2>\n\n<h2><div>Div <p>para two</p></div> tail two</h2>\n\n<h2><b>Bold <p>para three</p></b> tail three</h2>\n\n<h2><em>Em <p>para four</p></em> tail four</h2>\n\n<h2>Outer<p>para five <h3>Inner</h3></p> tail five</h2>\n\n<h2><a href="#x">Link <p>para six</p></a> tail six</h2>\n\n<h2>Stray </p> tail seven</h2>\n\n<h2><i>Italic <p>para eight</p></i> tail eight</h2>\n\n<h2><strong>Strong <p>para nine</p></strong> tail nine</h2>\n\n## After P Rows',
      [
        "span-para-one-tail-one",
        "div-para-two-tail-two",
        "bold-",
        "em-para-four-tail-four",
        "outer",
        "inner",
        "link-para-six-tail-six",
        "stray--tail-seven",
        "italic-",
        "strong-para-nine-tail-nine",
        "after-p-rows",
      ],
    ],
    [
      "a p inside an HTML heading through a chain of tags, which ends the heading only when every tag of the chain is one a p closes",
      '<h2><u>U <s>S <p>para</p></s></u> tail a</h2>\n\n<h2><b><span>Mixed <p>para</p></span></b> tail b</h2>\n\n<h2><span><b>Mixed2 <p>para</p></b></span> tail c</h2>\n\n<h2><tt>Tt <p>para</p></tt> tail d</h2>\n\n<h2><strike>Strike <p>para</p></strike> tail e</h2>\n\n<h2><big>Big <p>para</p></big> tail f</h2>\n\n<h2><small>Small <p>para</p></small> tail g</h2>\n\n<h2><code>Code <p>para</p></code> tail h</h2>\n\n<h2><font color="red">Font <p>para</p></font> tail i</h2>\n\n<h2><del>Del <p>para</p></del> tail j</h2>\n\n<h2><sub>Sub <p>para</p></sub> tail k</h2>\n\n<h2><kbd>Kbd <p>para</p></kbd> tail l</h2>\n\n## After Chain Rows',
      [
        "u-s-",
        "mixed-para-tail-b",
        "mixed2-para-tail-c",
        "tt-",
        "strike-",
        "big-",
        "small-",
        "code-para-tail-h",
        "font-para-tail-i",
        "del-para-tail-j",
        "sub-para-tail-k",
        "kbd-para-tail-l",
        "after-chain-rows",
      ],
    ],
    [
      "a Markdown paragraph wrapped in a tag inside an HTML heading, which ends the heading only through b",
      '<h1 align="center">\n<a href="https://example.com">\n\nLinked Title\n\n</a>\n</h1>\n\n<h2>\n<div align="center">\n\nCentered Title\n\n</div>\n</h2>\n\n<h3>\n<span>\n\nSpanned Title\n\n</span>\n</h3>\n\n<h4>\n<b>\n\nBold Title\n\n</b>\n</h4>\n\n- [ ] Task Title\n  ===\n\n- [x] Done Title\n  ---\n\n## After Wrapped Paragraphs',
      ["linked-title", "centered-title", "spanned-title", "--task-title", "x-done-title", "after-wrapped-paragraphs"],
    ],
    [
      "an unclosed HTML heading followed by a list or a block quote, which the heading holds",
      "<h4>Unclosed list\n\n- item one\n\n- item two\n\n# Next One\n\n<h4>Unclosed quote\n\n> quoted\n\n# Next Two\n\n<h4>Unclosed tight\n\n- tight one\n- tight two\n\n# Next Three",
      [
        "unclosed-listitem-oneitem-two",
        "next-one",
        "unclosed-quotequoted",
        "next-two",
        "unclosed-tighttight-onetight-two",
        "next-three",
      ],
    ],
    [
      "a p directly inside an HTML heading of each level, which ends the heading",
      "<h1>One<p>para one</p> tail one</h1>\n\n<h3>Three<p>para three</p> tail three</h3>\n\n<h5>Five<p>para five</p> tail five</h5>\n\n<h6>Six<p>para six</p> tail six</h6>\n\n## After Direct Rows",
      ["one", "three", "five", "six", "after-direct-rows"],
    ],
    [
      "a Markdown paragraph directly inside an HTML heading through blank lines, which ends the heading",
      '<h1 align="center">\n\nTitle With Blank Lines\n\n</h1>\n\n<h2 align="center">\n\n![logo](x.png) Project Name\n\n</h2>\n\n<h3>\n\n- listed\n\n</h3>\n\n## After Blank Line Headings',
      ["-1", "listed", "after-blank-line-headings"],
    ],
    [
      "a self-closed tag in an HTML heading, which closes at once, so a p after it ends the heading",
      '<h2><span/>Self <p>para one</p> tail one</h2>\n\n<h2><a name="selfa"/>Anchor <p>para two</p> tail two</h2>\n\n<h1 align="center">\n<a name="top"/>\n\nSelf Closed Title\n\n</h1>\n\n<h2><div/>Divv <p>para three</p> tail three</h2>\n\n## After Self Rows',
      ["self-", "anchor-", "divv-", "after-self-rows", "selfa", "top"],
    ],
    ["a self-closed tag GitHub's tag filter prints as text", "## a <script/> b", ["a-script-b"]],
    // Held to GitHub's rendering on 2026-12-22.
    [
      "a title, textarea, xmp, iframe, noembed or noframes tag followed by a slash and a space, which GitHub drops",
      "<div>U <title/ > v</div>\n\n<div>U <textarea/ > v</div>\n\n<div>U <xmp/ > v</div>\n\n<div>U <iframe/ > v</div>\n\n<div>U <noembed/ > v</div>\n\n<div>U <noframes/ > v</div>\n\n## After Slash Title",
      ["after-slash-title"],
    ],
    ["a filtered tag name followed by a space and an attribute", '## A <SCRIPT SRC="x.js"> b', ["a-script-srcxjs-b"]],
    ["a filtered tag name followed by a tab", "## K <title\tx> l", ["k-titlex-l"]],
    ["a filtered tag name followed by a newline", '<h2>G <IFRAME\nSRC="x"></IFRAME> h</h2>', ["g-iframesrcxiframe-h"]],
    [
      "a filtered tag name followed by a no-break space, which GitHub's tag filter leaves a tag",
      "<h2>Q <title\u00a0x> r</h2>",
      ["q--r"],
    ],
    ["an upper-case tag GitHub's tag filter prints as text", "## e <TITLE> f", ["e-title-f"]],
    ["a closing tag GitHub's tag filter prints as text", "## g </style> h", ["g-style-h"]],
    ["a tag whose name only starts with a filtered one, which is dropped", "## c <titlefoo>d</titlefoo>", ["c-d"]],
    ["a decimal entity in an HTML heading, resolved", "<h2>i &#65; j</h2>", ["i-a-j"]],
    [
      "a numeric entity with no semicolon in an HTML heading and an attribute, resolved",
      '<h2>V &#65 W &#x42 X</h2>\n\n<a id="n&#65x"></a>',
      ["v-a-w-b-x", "nAx"],
    ],
    ["an autolink holding underscores", "## See https://example.com/_foo_ now", ["see-httpsexamplecom_foo_-now"]],
    ["a www autolink holding underscores", "## Visit www.example.com/_bar_ x", ["visit-wwwexamplecom_bar_-x"]],
    [
      "an email autolink holding underscores",
      "## Mail first_last_@example.com done",
      ["mail-first_last_examplecom-done"],
    ],
    // Held to GitHub's rendering on 2026-12-22.
    [
      "an upper-case hexadecimal reference in an HTML heading and an attribute, resolved",
      '<h2>Hex &#X42; and &#x42; z</h2>\n\n<a id="up&#X42;x"></a>',
      ["hex-b-and-b-z", "upBx"],
    ],
    [
      "a filtered tag name followed by a carriage return, which GitHub's tag filter prints as text",
      "<h2>E <title\rx> f</h2>\n\n## After Return",
      ["e-titlex-f", "after-return"],
    ],
    [
      "a filtered tag name followed by a vertical tab, which GitHub's tag filter leaves a tag",
      "<h2>A <title\vx> b</h2>\n\n<h2>T <textarea\vx> u</h2>",
      ["a--b", "t--u"],
    ],
    [
      "a p inside a list, or a table part outside a table, inside an HTML heading, which does not end the heading",
      "<h2>U <ul><p>para</p></ul> tail one</h2>\n\n<h2>O <ol><p>para</p></ol> tail two</h2>\n\n<h2>D <td><p>para</p></td> tail three</h2>\n\n<h2>R <tr><p>para</p></tr> tail four</h2>\n\n<h2>H <thead><p>para</p></thead> tail five</h2>\n\n<h2>E <th><p>para</p></th> tail six</h2>\n\n## After List Rows",
      [
        "u-para-tail-one",
        "o-para-tail-two",
        "d-para-tail-three",
        "r-para-tail-four",
        "h-para-tail-five",
        "e-para-tail-six",
        "after-list-rows",
      ],
    ],
    ["a byte-order mark before a heading", "\ufeff# Bom Title\n\n## Second", ["bom-title", "second"]],
  ])("reads %s as GitHub does", (_name, source, anchors) => {
    expect([...markdownAnchors("x.md", source)]).toEqual(anchors);
  });

  // GitHub renders a task list item's marker as a checkbox in a file (.github/PULL_REQUEST_TEMPLATE.md, measured
  // 2026-12-22) and in `gh api markdown -f mode=gfm`, and as the text `[ ]` in `-f mode=markdown`, which renders no
  // task list. No endpoint renders both a task list and an anchor, so the anchor below is github-slugger's slug of
  // the heading text the gfm mode rendered on 2026-12-22: `Unclosed task`, then each item's text after its checkbox.
  test("a task list item inside an unclosed HTML heading gives the heading its text without the marker", () => {
    expect(headingAnchors("x.md", "<h4>Unclosed task\n\n- [ ] item one\n- [x] item two\n\n# Next")).toEqual([
      "unclosed-task-item-one-item-two",
      "next",
    ]);
  });

  // GitHub gives ["b"] for the first input and ["a", "b"] for the second (2026-12-21): it opens an HTML block at the
  // block-level tag names of CommonMark 0.29, where `source` is one and `search` is not, and comrak at those of 0.31.
  test("known gap: a line opening with <source> or <search> is read by CommonMark 0.31's block-level tags", () => {
    expect(headingAnchors("x.md", '<source src="x"> text\n# A\n\n# B')).toEqual(["a", "b"]);
    expect(headingAnchors("x.md", "<search> text\n# A\n\n# B")).toEqual(["b"]);
  });

  // GitHub gives ["cost-_x_-end"] (2026-12-21): comrak counts a Unicode symbol as punctuation for emphasis, as
  // CommonMark 0.31 does, so `€_x_` opens emphasis here, and GitHub does not.
  test("known gap: a Unicode symbol counts as punctuation for emphasis", () => {
    expect(headingAnchors("x.md", "## Cost \u20ac_x_ end")).toEqual(["cost-x-end"]);
  });

  // GitHub gives ["one-two"] for each input (2026-12-21): it anchors only the outer heading of a heading nested in a
  // heading through an inline tag, and a `p` in the inner heading ends both, as it does here.
  test("known gap: a heading nested in a heading through an inline tag takes an anchor of its own", () => {
    expect(headingAnchors("x.md", "<h2><b>One <h3>Two</h3></b></h2>")).toEqual(["one-two", "two"]);
    expect(headingAnchors("x.md", "<h2><b>One <h3>Two<p>para</p> tail</h3></b> end</h2>")).toEqual(["one-two", "two"]);
  });

  // GitHub gives ["h5-amacrgbreveimathidotohmbbrk-y", "h5&gbreve;&Amacr;"] for the first input and
  // ["r-copyright-s", "t-notit-u", "y-z-q"] for the second (2026-12-21): it resolves only the HTML 4 entity names in
  // raw HTML, keeps a legacy name that only starts a longer word as text and a numeric reference from 128 to 159 as
  // that code point, where htmlparser2 resolves the first two and maps the third to Windows-1252.
  test("known gap: an HTML5-only entity name, a legacy name starting a longer word and a C1 reference are resolved", () => {
    expect([
      ...markdownAnchors(
        "x.md",
        '<h2>H5 &Amacr;&gbreve;&imath;&Idot;&ohm;&bbrk; y</h2>\n\n<a id="h5&gbreve;&Amacr;"></a>',
      ),
    ]).toEqual(["h5-\u0101\u011f\u0131i\u0307\u03c9-y", "h5\u011f\u0100"]);
    expect(
      headingAnchors("x.md", "<h2>R &copyright; S</h2>\n\n<h2>T &notit; U</h2>\n\n<h2>Y &#138;z &#x8A;q</h2>"),
    ).toEqual(["r-right-s", "t-it-u", "y-\u0161z-\u0161q"]);
  });

  // GitHub gives ["after-iframe"] (2026-12-21): its tag filter leaves a filtered tag name followed by `/` and an
  // attribute a tag, which it then drops, and htmlparser2 reads that tag as the start of raw text that runs to the end
  // of the document.
  test("known gap: a filtered tag name followed by a slash and an attribute hides what follows it", () => {
    expect(headingAnchors("x.md", '<div>E <iframe/ src="x"> f</div>\n\n## After Iframe')).toEqual([]);
  });

  // GitHub gives ["spaced-para-one-tail-one", "slash-space-title", "tail-heading"] for the first input and [] for
  // each of the other three (2026-12-21): it ignores a `/` followed by white space before a tag's `>` and keeps the
  // tag open, so `<plaintext/ >`, `<style/ >` and `<script/ >` hide what follows them, and htmlparser2 reads the tag
  // as self-closing, so it closes at once. GitHub gives ["after-slash"] for the last input (2026-12-22): it prints what
  // follows `<iframe/ >` in its HTML block as text, as it does after `<title/ >`, `<textarea/ >`, `<xmp/ >`,
  // `<noembed/ >` and `<noframes/ >`, so an id there is no anchor.
  test("known gap: a slash followed by white space before a tag's > closes the tag", () => {
    expect(
      headingAnchors(
        "x.md",
        "<h2><span/ >Spaced <p>para one</p> tail one</h2>\n\n<h2 / >Slash Space Title</h2>\n\n## Tail Heading",
      ),
    ).toEqual(["spaced-", "tail-heading"]);
    expect(headingAnchors("x.md", "<div>K <plaintext/ > l</div>\n\n## After Plaintext")).toEqual(["after-plaintext"]);
    expect(headingAnchors("x.md", "<div>M <style/ > n</div>\n\n## After Style")).toEqual(["after-style"]);
    expect(headingAnchors("x.md", "<div>O <script/ > p</div>\n\n## After Script")).toEqual(["after-script"]);
    expect([...markdownAnchors("x.md", '<div>U <iframe/ > v <a id="in"></a></div>\n\n## After Slash')]).toEqual([
      "after-slash",
      "in",
    ]);
  });

  // GitHub gives ["c--d", "after-title"] for the first input and [] for the second (2026-12-22): its tag filter leaves
  // a filtered tag name followed by a vertical tab or a form feed a tag, which it reads as a raw text element, so an id
  // after `<title\v` is text up to the end of its HTML block, and `<script\v` hides everything after it. htmlparser2
  // reads a vertical tab as part of the tag name, so the tag is dropped and the id read, and a form feed as white
  // space, so `<textarea\f` holds everything after it as text.
  test("known gap: a filtered tag name followed by a vertical tab or a form feed is read on as htmlparser2 reads it", () => {
    expect([
      ...markdownAnchors(
        "x.md",
        '<div>A <title\vx> b <a id="in-title"></a></div>\n\n<h2>C <textarea\fx> d</h2>\n\n## After Title',
      ),
    ]).toEqual(["c--dh2h2after-titleh2", "in-title"]);
    expect(headingAnchors("x.md", "<div>G <script\vx> h</div>\n\n## After Script")).toEqual(["after-script"]);
  });

  // GitHub gives ["q-"] (2026-12-21): its tag filter leaves `script` followed by a non-ASCII space a tag, which it
  // then reads as a script element that holds everything after it, and here the rest is read on.
  test("known gap: script followed by a non-ASCII space does not hide what follows it", () => {
    expect(headingAnchors("x.md", "<h2>Q <script\u00a0x> r</h2>\n\n## After Script Space")).toEqual([
      "q--r",
      "after-script-space",
    ]);
  });

  // GitHub gives ["unclosed-table", "next-four"] for the first input and [] for the second (2026-12-21), and
  // ["t-", "c-", "form-", "field-"] for the third (2026-12-22): a table that opens inside an open HTML heading, or an
  // li, a form or a fieldset directly inside the heading, ends the heading there, and here the heading holds the text
  // of what follows.
  test("known gap: a table inside an HTML heading, or an li, a form or a fieldset directly inside one, does not end the heading", () => {
    expect(headingAnchors("x.md", "<h4>Unclosed table\n\n| a |\n|---|\n| b |\n\n# Next Four")).toEqual([
      "unclosed-tableab",
      "next-four",
    ]);
    expect(headingAnchors("x.md", "<h2><li>Item <p>para</p></li> tail</h2>")).toEqual(["item-para-tail"]);
    expect(
      headingAnchors(
        "x.md",
        "<h2>T <table><p>para</p></table> tail</h2>\n\n<h2>C <table><tr><td><p>para</p></td></tr></table> tail</h2>\n\n<h2>Form <form>in form</form> tail</h2>\n\n<h2>Field <fieldset>in field</fieldset> tail</h2>",
      ),
    ).toEqual(["t-para-tail", "c-para-tail", "form-in-form-tail", "field-in-field-tail"]);
  });

  // GitHub gives ["a", "c", "e", "g"] (2026-12-22): it ends an id or a name value at a numeric reference to NUL, to a
  // surrogate or past U+10FFFF, and htmlparser2 resolves each to U+FFFD and reads on.
  test("known gap: an invalid numeric reference in an id or a name value is read as U+FFFD", () => {
    expect(
      explicitAnchors(
        "x.md",
        '<a id="a&#0;b"></a> <a name="c&#0;d"></a> <a id="e&#1114112;f"></a> <a id="g&#xD800;h"></a>',
      ),
    ).toEqual(["a\ufffdb", "c\ufffdd", "e\ufffdf", "g\ufffdh"]);
  });
});

describe("markdownBlocks headings, against GitHub's rendering of the input", () => {
  // Held to GitHub's rendering on 2026-12-22, which renders each a heading holding the separator, anchored `ab`, `cd`.
  test("reads an ATX heading holding a line or paragraph separator, which ends no line", () => {
    expect(markdownBlocks("x.md", "## a\u2028b\n\n## c\u2029d").headings).toEqual(["a\u2028b", "c\u2029d"]);
  });
});
