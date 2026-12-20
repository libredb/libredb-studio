/**
 * The Markdown anchor reader (tests/helpers/markdown-anchors.ts), held to the anchors GitHub generated for this
 * repository's own documents.
 *
 * Each expected anchor of a case that names a file, and of the repeated headings, was read from GitHub's rendering
 * of that file on main (`gh api repos/libredb/libredb-studio/contents/<path> -H "Accept: application/vnd.github.html"`,
 * the `id="user-content-..."` of each heading), so the test pins GitHub's behaviour without a network call. The other
 * cases hold the CommonMark and github-slugger rules the helper's docblock states.
 */
import { describe, expect, test } from "bun:test";
import {
  explicitAnchors,
  githubSlug,
  headingAnchors,
  headingTexts,
  markdownAnchors,
} from "../helpers/markdown-anchors";

describe("githubSlug and headingAnchors, against GitHub's rendering", () => {
  test.each([
    [
      "an ampersand between spaces (docs/DISTRIBUTION.md)",
      "# Distribution & Install Guide",
      "distribution--install-guide",
    ],
    ["a colon and an ampersand (docs/STORAGE.md)", "# Part 1: Setup & Configuration", "part-1-setup--configuration"],
    ["parentheses (docs/DISTRIBUTION.md)", "### Network exposure (bind address)", "network-exposure-bind-address"],
    [
      "a number and a slash (docs/HELM_CHART.md)",
      "## 6. ConfigMap / Environment Variables",
      "6-configmap--environment-variables",
    ],
    ["a dot inside a number (docs/OIDC.md)", "### Adding SAML 2.0", "adding-saml-20"],
    [
      "a code span keeping its underscores (docs/STORAGE.md)",
      "### A Named Schema (`STORAGE_POSTGRES_SCHEMA`)",
      "a-named-schema-storage_postgres_schema",
    ],
    ["a code span with an asterisk (docs/STORAGE.md)", "### Why Not `NEXT_PUBLIC_*`?", "why-not-next_public_"],
    ["an intraword underscore (docs/HELM_CHART.md)", "### Terraform (helm_release)", "terraform-helm_release"],
    [
      "quotes and a colon (docs/STORAGE.md)",
      '### Store Outage: 503 "ACCOUNT_STORE_UNAVAILABLE"',
      "store-outage-503-account_store_unavailable",
    ],
    [
      "an em dash (docs/AGENT_DEMO.md)",
      '## Act 1 \u2014 "it knows my database" (2 minutes)',
      "act-1--it-knows-my-database-2-minutes",
    ],
    [
      "an em dash, a period and a sentence end (docs/BRAND_MESSAGING.md)",
      "### Door 1 \u2014 You created the database. The editor is already beside it.",
      "door-1--you-created-the-database-the-editor-is-already-beside-it",
    ],
    [
      "strong emphasis and a plus (deploy/railway/PUBLISH.md)",
      '### Optional variables (add via "+ New Variable" and mark **Optional**)',
      "optional-variables-add-via--new-variable-and-mark-optional",
    ],
    [
      "CJK with a full-width question mark (docs/i18n/README.zh-CN.md)",
      "### 为什么选择 LibreDB Studio？",
      "为什么选择-libredb-studio",
    ],
    [
      "CJK with full-width parentheses around a code span (docs/i18n/README.zh-CN.md)",
      "### 嵌入到你自己的应用中（`@libredb/studio`）",
      "嵌入到你自己的应用中libredbstudio",
    ],
    ["Hangul (docs/i18n/README.ko.md)", "### LibreDB Studio가 필요한 이유", "libredb-studio가-필요한-이유"],
    [
      "RTL text inside an HTML span (docs/i18n/README.ur.md)",
      '## <span dir="rtl">ایک اور database tool کیوں؟</span>',
      "ایک-اور-database-tool-کیوں",
    ],
    [
      "nested HTML spans (docs/i18n/README.ur.md)",
      '### <span dir="rtl"><span dir="ltr">Database agent (read-only)</span></span>',
      "database-agent-read-only",
    ],
    ["an HTML heading (README.md)", '<h1 align="center">LibreDB Studio</h1>', "libredb-studio"],
  ])("%s", (_name, source, anchor) => {
    expect(headingAnchors("x.md", source)).toEqual([anchor]);
  });

  test("numbers a repeated heading in document order (docs/STORAGE.md)", () => {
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
    ["a hash that closes nothing", "## C# and F#", "C# and F#"],
    ["a code span", "## Run `bun run test` now", "Run bun run test now"],
    ["a link", "## See [the guide](guide.md#part) here", "See the guide here"],
    ["an image, which contributes nothing", "## ![logo](logo.png) Features", " Features"],
    ["emphasis", "## *one* **two** _three_ ~~four~~", "one two three four"],
    ["a backslash escape", "## a\\_b\\*", "a_b*"],
    ["an entity", "## a &lt; b &#8212; c", "a < b \u2014 c"],
    ["an entity inside a code span, kept as written", "## `&lt;`", "&lt;"],
    ["an HTML tag and a comment", "## a <sup>2</sup><!-- note --> b", "a 2 b"],
    ["an autolink", "## <https://example.com>", "https://example.com"],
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
    ["a line inside an HTML comment block", "<!--\n# Not a heading\n-->"],
    ["the line that closes an HTML comment", "<!--\n# Not a heading -->"],
    ["a line inside an HTML block opened by a block-level tag", "<div>\n## Not a heading\n</div>"],
    ["an upper-case block-level tag with attributes", "<DETAILS open>\n# Not a heading"],
    ["YAML front matter", "---\nname: x\n# a comment\n---"],
    ["a seventh-level HTML heading", "<h7>Not a heading</h7>"],
  ])("reads no heading in %s", (_name, source) => {
    expect(headingTexts("x.md", source)).toEqual([]);
  });

  test("a backtick line whose info string holds a backtick opens no fence, and a CRLF text reads as LF", () => {
    expect(headingTexts("x.md", "```a`b\n# One\r\n# Two\r\n")).toEqual(["One", "Two"]);
  });

  test("an HTML block ends at a blank line, and front matter ends at its closing line", () => {
    expect(headingTexts("x.md", "<div>\n# Not a heading\n\n# One\n</div>")).toEqual(["One"]);
    expect(headingTexts("x.md", "<divider>\n# One")).toEqual(["One"]);
    expect(headingTexts("x.md", "---\n# a: x\n...\n# One\n---\n# Two")).toEqual(["One", "Two"]);
    expect(headingTexts("x.md", "\n---\n# One\n---")).toEqual(["One"]);
  });

  test("a fence inside an HTML block is HTML text, and does not open", () => {
    expect(headingTexts("x.md", "<div>\n```\n\n# One")).toEqual(["One"]);
  });

  test("an unclosed front matter block is refused by file", () => {
    expect(() => headingTexts("x.md", "---\nname: x\n# a comment\n")).toThrow(
      "x.md: the front matter opened on line 1 is never closed",
    );
  });

  test("an unclosed HTML comment is refused by file and the line it opened on", () => {
    expect(() => headingTexts("x.md", "# One\ntext <!-- note\n# Two\n")).toThrow(
      "x.md: the HTML comment opened on line 2 is never closed",
    );
  });

  test("a named entity ENTITIES does not hold is refused by file and line", () => {
    expect(() => headingTexts("x.md", "\n## a &bogus; b")).toThrow(
      "x.md: line 2 holds the entity &bogus;, which ENTITIES does not name",
    );
  });

  test("an unclosed code fence is refused by file and the line it opened on", () => {
    expect(() => headingTexts("x.md", "text\n```ts\n# a\n")).toThrow(
      "x.md: the code fence opened on line 2 is never closed",
    );
  });

  test("an HTML heading split over lines is refused by file and line", () => {
    expect(() => headingTexts("x.md", "\n<h2>\nTitle\n</h2>")).toThrow(
      "x.md: line 2 opens an HTML heading it does not close",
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

  test("reads an attribute named id or name, not one that ends in it, and not one in upper case", () => {
    expect(explicitAnchors("x.md", '<a data-id="no" data-name="no" ID="no" id="yes">')).toEqual(["yes"]);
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
