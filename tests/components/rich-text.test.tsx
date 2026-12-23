import "../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render as renderOutsideCatalog } from "@testing-library/react";
import { renderProse } from "@/components/rich-text";
import { EngineCatalogOutsideProviderError } from "@/hooks/use-client-catalog";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { publishedClientCatalog } from "../helpers/planted-client-catalog";
import { PLANTED_FENCE_ALIAS, PLANTED_FENCE_ENGINE, plantedFenceCatalog } from "../helpers/planted-fence-alias";

/**
 * Fenced code blocks in model prose (#389).
 *
 * The gap these pin: plan mode is toolless, so its ENTIRE output is one block of model
 * prose, and a plan for anything worth planning contains SQL. `renderProse` read
 * headings, bullets, bold and inline code and deliberately not fences, so the SQL
 * arrived as a paragraph of literal backticks with its whitespace collapsed — the one
 * thing the mode produces, rendered as the one thing this renderer would not read.
 *
 * The security property of the block still holds and is pinned here too: a fence is
 * rendered as text nodes inside a `pre`, so nothing in it reaches an HTML parser.
 */

afterEach(cleanup);

const FENCE = "```";

describe("renderProse fenced blocks", () => {
  test("renders a fenced block verbatim, with the fence lines themselves gone", () => {
    const { container } = render(
      <div>{renderProse(`Look at this:\n${FENCE}sql\nSELECT 1;\n${FENCE}\nThat is all.`)}</div>,
    );

    const code = container.querySelector("pre");
    expect(code?.textContent).toBe("SELECT 1;");
    expect(container.textContent).not.toContain(FENCE);
  });

  test("keeps indentation and markdown characters inside a fence as the model typed them", () => {
    const sql = "SELECT *\n  FROM orders o\n  JOIN customers c ON c.id = o.customer_id\n- not a bullet";
    const { container } = render(<div>{renderProse(`${FENCE}sql\n${sql}\n${FENCE}`)}</div>);

    expect(container.querySelector("pre")?.textContent).toBe(sql);
    // Nothing inside the fence was read as prose: no list, no bold, no inline code.
    expect(container.querySelector("ul")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
  });

  test("renders the content of a fence the model never closed", () => {
    // A run cut off at its turn limit or its deadline ends mid-block, and the SQL it
    // had written is still the useful half.
    const { container } = render(<div>{renderProse(`${FENCE}sql\nSELECT 1;`)}</div>);

    expect(container.querySelector("pre")?.textContent).toBe("SELECT 1;");
  });

  test("renders nothing for a fence with nothing in it", () => {
    const { container } = render(<div>{renderProse(`${FENCE}sql\n\n${FENCE}`)}</div>);

    expect(container.querySelector("pre")).toBeNull();
  });

  test("ends an open bullet list where a fence begins", () => {
    const { container } = render(<div>{renderProse(`- first\n- second\n${FENCE}\nSELECT 1;\n${FENCE}`)}</div>);

    expect(container.querySelectorAll("li").length).toBe(2);
    expect(container.querySelector("pre")?.textContent).toBe("SELECT 1;");
  });

  test("renders two fences as two blocks", () => {
    const { container } = render(
      <div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}\nthen\n${FENCE}sql\nSELECT 2;\n${FENCE}`)}</div>,
    );

    expect([...container.querySelectorAll("pre")].map((block) => block.textContent)).toEqual([
      "SELECT 1;",
      "SELECT 2;",
    ]);
  });

  test("renders an HTML payload inside a fence as text, never as an element", () => {
    const payload = '<img src=x onerror="steal()">';
    const { container } = render(<div>{renderProse(`${FENCE}sql\n${payload}\n${FENCE}`)}</div>);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("pre")?.textContent).toBe(payload);
  });

  test("does not let a one-line fence swallow the rest of the plan", () => {
    // ```` ```sql SELECT 1``` ```` on one line. Read as an opener it would open a block
    // nothing closes, and everything after it — the whole remainder of the plan — would
    // render as code. CommonMark forbids a backtick in the info string for exactly this
    // reason, so the line stays the prose it was.
    const { container } = render(
      <div>{renderProse(`${FENCE}sql SELECT 1${FENCE}\n\n### Step 2\n\nA real paragraph.`)}</div>,
    );

    expect(container.querySelector("pre")).toBeNull();
    expect(container.querySelector("h4")?.textContent).toBe("Step 2");
    expect(container.textContent).toContain("A real paragraph.");
  });

  test("offers every fenced block to the clipboard", () => {
    const { getAllByTestId } = render(<div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}`)}</div>);

    expect(getAllByTestId("prose-code-copy").length).toBe(1);
  });
});

describe("renderProse code hand-off to the editor", () => {
  test("offers a sql-tagged fence to the editor, with the statement the model wrote", () => {
    const onApplySql = mock((_sql: string) => {});
    const { getByTestId } = render(<div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}`, { onApplySql })}</div>);

    expect(getByTestId("prose-code-apply").textContent).toBe("Open in new tab");
    fireEvent.click(getByTestId("prose-code-apply"));
    expect(onApplySql).toHaveBeenCalledWith("SELECT 1;");
  });

  test("offers an untagged fence, because a plan for a database writes one for its SQL", () => {
    const onApplySql = mock((_sql: string) => {});
    const { getByTestId } = render(<div>{renderProse(`${FENCE}\nSELECT 1;\n${FENCE}`, { onApplySql })}</div>);

    fireEvent.click(getByTestId("prose-code-apply"));
    expect(onApplySql).toHaveBeenCalledWith("SELECT 1;");
  });

  test("offers a fence tagged with an engine this product speaks", () => {
    const onApplySql = mock((_sql: string) => {});
    const { getByTestId } = render(<div>{renderProse(`${FENCE}PostgreSQL\nSELECT 1;\n${FENCE}`, { onApplySql })}</div>);

    fireEvent.click(getByTestId("prose-code-apply"));
    expect(onApplySql).toHaveBeenCalledWith("SELECT 1;");
  });

  // The embedded engine's tag, which the first allowlist omitted (#389 review), was LibreDB's: its provider package
  // serves it since #3182, and a served engine's tags are read from the catalog in the case below.

  test("offers a fence tagged with any engine the product speaks", () => {
    // Every tag the page's published catalog serves, read at run time: each engine's own id and each alias its entry
    // names, so a NEW engine cannot ship without its tag reaching the editor. An alias rather than a type-id, the first
    // one the catalog serves, read at run time, is named as the control that the aliases are read too. The bundled
    // catalog's tags stood here before LibreDB, the last bundled engine, moved into its provider package (#3182).
    const served = clientFenceTags(publishedClientCatalog());
    const tags = [...served.keys()];
    const alias = [...served].find(([tag, engine]) => tag !== engine)?.[0];
    if (alias === undefined) throw new Error("the published catalog serves no fence alias that is not its engine's id");
    expect(tags).toContain(alias);
    for (const engine of tags) {
      const onApplySql = mock((_sql: string) => {});
      const { getByTestId, unmount } = render(
        <div>{renderProse(`${FENCE}${engine}\nSELECT 1;\n${FENCE}`, { onApplySql })}</div>,
      );
      fireEvent.click(getByTestId("prose-code-apply"));
      expect(onApplySql).toHaveBeenCalledWith("SELECT 1;");
      unmount();
    }
  });

  test("withholds the editor from a fence the model said is not a query", () => {
    const onApplySql = mock((_sql: string) => {});
    const { queryByTestId, getByTestId } = render(
      <div>{renderProse(`${FENCE}bash\npg_dump mydb\n${FENCE}`, { onApplySql })}</div>,
    );

    expect(queryByTestId("prose-code-apply")).toBeNull();
    // Still copyable: withholding the editor is a claim about where the text belongs,
    // not about whether the user may have it.
    expect(getByTestId("prose-code-copy")).not.toBeNull();
  });

  test("offers no editor control at all where the host has no editor", () => {
    // Outside any engine catalog: a host with no editor reads no catalog (AnswerCard renders prose so).
    const { queryByTestId } = renderOutsideCatalog(<div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}`)}</div>);

    expect(queryByTestId("prose-code-apply")).toBeNull();
  });

  /*
    The page's engine catalog decides which tags name an engine: a provider package's id and its declared
    `editor.fenceAliases` offer the control the moment the catalog serves the package, and the same alias inside the
    bundled catalog offers none, so the answer is the catalog's and not a list of Studio's.
  */
  test("a package engine's fence alias offers its apply control", () => {
    const { client } = plantedFenceCatalog();
    for (const tag of [PLANTED_FENCE_ALIAS, PLANTED_FENCE_ENGINE, "sql", undefined]) {
      const onApplySql = mock((_sql: string) => {});
      const { getByTestId, unmount } = render(
        <div>{renderProse(`${FENCE}${tag ?? ""}\nSELECT 1;\n${FENCE}`, { onApplySql })}</div>,
        { catalog: client },
      );

      fireEvent.click(getByTestId("prose-code-apply"));
      expect(onApplySql).toHaveBeenCalledWith("SELECT 1;");
      unmount();
    }
    for (const [tag, catalog] of [
      [PLANTED_FENCE_ALIAS, undefined],
      ["acmefenceunknown", client],
    ] as const) {
      const { queryByTestId, getByTestId, unmount } = render(
        <div>{renderProse(`${FENCE}${tag}\nSELECT 1;\n${FENCE}`, { onApplySql: () => {} })}</div>,
        { catalog },
      );

      expect({ tag, apply: queryByTestId("prose-code-apply") }).toEqual({ tag, apply: null });
      expect(getByTestId("prose-code-copy")).not.toBeNull();
      unmount();
    }
  });

  /*
    The control reads the page's engine catalog, so a host that offers rich text an editor renders inside a catalog
    value. Measured on the source rather than assumed: the rail and its answer card, which the rail alone renders, are the
    only modules that pass `onApplySql`, Studio the only module that renders the rail, and Studio reads the catalog itself, which throws outside a value (the app's
    provider and the library's catalog render one). Outside a value the control fails by name.
  */
  test("every host that offers rich text an editor renders inside the page's engine catalog", () => {
    const sourceRoot = path.join(import.meta.dir, "..", "..", "src");
    const sources = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(sourceRoot)].map((file) => ({
      file: file.split(path.sep).join("/"),
      text: readFileSync(path.join(sourceRoot, file), "utf8"),
    }));
    const passing = sources.filter(
      ({ file, text }) => file !== "components/rich-text.tsx" && /\bonApplySql\b/.test(text),
    );
    const railHosts = sources.filter(({ text }) => /<AgentRail\b/.test(text));

    const cardHosts = sources.filter(({ text }) => /<AnswerCard\b/.test(text));

    expect(passing.map(({ file }) => file).sort()).toEqual([
      "components/agent/AgentRail.tsx",
      "components/agent/AnswerCard.tsx",
    ]);
    expect(cardHosts.map(({ file }) => file)).toEqual(["components/agent/AgentRail.tsx"]);
    expect(railHosts.map(({ file }) => file)).toEqual(["components/Studio.tsx"]);
    // Studio's component body runs from its head to the first closing brace at column zero.
    const studioBody = /^export default function Studio\(\) \{\n[\s\S]*?^\}$/m.exec(railHosts[0]?.text ?? "")?.[0];
    expect(studioBody).toMatch(/\buseEngineCatalog\(\)/);

    const error = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() =>
        renderOutsideCatalog(<div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}`, { onApplySql: () => {} })}</div>),
      ).toThrow(EngineCatalogOutsideProviderError);
    } finally {
      error.mockRestore();
    }
  });
});

/**
 * A block a surface beside this prose is already showing verbatim (L2, L5).
 *
 * Measured in Chrome on 2026-08-21: a plan run's closing prose HOLDS the fenced
 * statement, so every surface that rendered that prose reprinted the statement — the
 * answer card showed the statement, then the same statement again inside its own
 * `Why this statement` fold, and the transcript entry below printed it a third time,
 * each copy with its own clipboard.
 *
 * So the caller may name the ONE block it is already showing, and that block is not
 * printed a second time. It is the same shape the per-block editor control's
 * suppression already has — the caller says what the surface beside it is offering —
 * and it is deliberately keyed on the TEXT rather than on a flag: the recorded
 * deliverable is read out of the prose by `readPlanStatement`, which joins and trims
 * the fence's lines exactly as this does, so the block that matches is the block the
 * ledger took.
 *
 * What is NOT suppressed is the prose. Every other fence still renders, and `Copy all`
 * — which takes the string the model wrote, not this rendering of it — still carries
 * the whole text including the block that was not printed.
 */
describe("renderProse and a statement already shown beside it", () => {
  test("does not print the one block a caller says is displayed beside it", () => {
    const { container, queryByTestId } = render(
      <div>
        {renderProse(`Here is the read:\n${FENCE}sql\nSELECT 1;\n${FENCE}\nIt counts the rows.`, {
          cardedStatement: "SELECT 1;",
        })}
      </div>,
    );

    expect(container.querySelector("pre")).toBeNull();
    expect(queryByTestId("prose-code-copy")).toBeNull();
    // The words around it are untouched: one block is not printed, nothing is edited.
    expect(container.textContent).toContain("Here is the read:");
    expect(container.textContent).toContain("It counts the rows.");
  });

  test("prints every other block, because only the displayed one is a second copy", () => {
    const { container, getAllByTestId } = render(
      <div>
        {renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}\n${FENCE}sql\nSELECT 2;\n${FENCE}`, {
          cardedStatement: "SELECT 1;",
        })}
      </div>,
    );

    expect(getAllByTestId("prose-code-copy")).toHaveLength(1);
    const printed = [...container.querySelectorAll("pre")].map((block) => block.textContent);
    expect(printed).toEqual(["SELECT 2;"]);
  });

  test("matches the block the ledger took, which is trimmed as this one is", () => {
    // `readPlanStatement` records `lines.join("\n").trim()`, so a fence whose content is
    // padded is the SAME statement as the one recorded from it. Comparing the raw text
    // would leave the padded copy printed beside the card showing it.
    const { container } = render(
      <div>{renderProse(`${FENCE}sql\n  SELECT 1;  \n${FENCE}`, { cardedStatement: "SELECT 1;" })}</div>,
    );

    expect(container.querySelector("pre")).toBeNull();
  });

  test("a caller that names nothing gets every block, which is what every other caller is", () => {
    const { getAllByTestId } = render(<div>{renderProse(`${FENCE}sql\nSELECT 1;\n${FENCE}`, {})}</div>);

    expect(getAllByTestId("prose-code-copy")).toHaveLength(1);
  });
});

describe("renderProse and CRLF line ends", () => {
  test("a heading and a bullet that end in CRLF are drawn as a heading and a bullet", () => {
    const { container } = render(
      <div>{renderProse("## Purpose\r\nStores users.\r\n### Key columns\r\n- id: the key\r\n* email\r\n")}</div>,
    );

    expect([...container.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
      "Purpose",
      "Key columns",
    ]);
    expect([...container.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["id: the key", "email"]);
    expect(container.querySelectorAll("p")).toHaveLength(1);
  });
});

describe("renderProse numbered lists", () => {
  const prose = (text: string) => render(<div>{renderProse(text)}</div>).container;

  test("consecutive numbered lines are one ordered list, with either mark", () => {
    const container = prose("Do this:\n1. Open **orders**\n2) Add `total`\nDone.");
    const items = [...container.querySelectorAll("ol > li")];
    expect(items.map((item) => item.textContent)).toEqual(["Open orders", "Add total"]);
    expect(container.querySelectorAll("ol")).toHaveLength(1);
    expect(items[0].querySelector("strong")?.textContent).toBe("orders");
    expect([...container.querySelectorAll("p")].map((line) => line.textContent)).toEqual(["Do this:", "Done."]);
  });

  test("a list that something interrupts goes on with the number the model wrote", () => {
    const container = prose("1. One\n   - detail\n2. Two\n\n3. Three");
    expect([...container.querySelectorAll("ol")].map((list) => list.start)).toEqual([1, 2, 3]);
    expect(container.querySelector("ul")?.textContent).toBe("detail");
  });

  test("a number inside a sentence starts no list", () => {
    expect(prose("1.5 seconds\n2024 was better\n3.").querySelector("ol")).toBeNull();
  });
});

describe("renderProse tables", () => {
  const prose = (text: string) => render(<div>{renderProse(text)}</div>).container;
  const texts = (container: Element, selector: string) =>
    [...container.querySelectorAll(selector)].map((cell) => cell.textContent);

  test("a header, its rule and the rows below are a table", () => {
    const container = prose(
      "Top two:\n| Name | Total |\n| --- | ---: |\n| **Emma** | 10 |\n| Noah | 9 |\nThat is all.",
    );
    expect(texts(container, "th")).toEqual(["Name", "Total"]);
    expect(texts(container, "td")).toEqual(["Emma", "10", "Noah", "9"]);
    expect(container.querySelector("td strong")?.textContent).toBe("Emma");
    expect(container.querySelectorAll("th")[1].className).toContain("text-right");
    expect(texts(container, "p")).toEqual(["Top two:", "That is all."]);
  });

  test("a table without outer pipes, and one that ends in CRLF, are read as well", () => {
    expect(texts(prose("a | b\r\n--- | ---\r\n1 | 2\r\n"), "td")).toEqual(["1", "2"]);
  });

  test("a short row is filled and a long one loses nothing", () => {
    expect(texts(prose("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |"), "td")).toEqual(["1", "", "1", "2 | 3"]);
  });

  test("an escaped pipe belongs to its cell", () => {
    expect(texts(prose("| a | b |\n|---|---|\n| x \\| y | 2 |"), "td")).toEqual(["x | y", "2"]);
  });

  test("a line with a pipe and no rule under it stays the characters the model typed", () => {
    for (const text of ["a | b\nc | d", "| a | b |\n|---|", "a\n---"]) {
      expect(prose(text).querySelector("table")).toBeNull();
      cleanup();
    }
    expect(texts(prose("a | b"), "p")).toEqual(["a | b"]);
  });

  test("a table inside a fence is text, and HTML in a cell never becomes an element", () => {
    expect(prose(`${FENCE}\n| a |\n|---|\n${FENCE}`).querySelector("table")).toBeNull();
    cleanup();
    const container = prose("| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | 2 |");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("td")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("renderProse for the agent's answer", () => {
  test("the reading size has no text under twelve pixels", () => {
    const text = `# Title\nWords.\n- one\n1. one\n| a | b |\n|---|---|\n| 1 | 2 |\n${FENCE}sql\nselect 1\n${FENCE}`;
    const { container } = render(<div>{renderProse(text, { size: "reading" })}</div>);
    expect(container.innerHTML).not.toContain("0.625rem");
    expect(container.querySelector("p")?.className).toContain("text-sm");
    expect(container.querySelector("li")?.className).toContain("text-sm");
    expect(container.querySelector("pre")?.className).toContain("text-xs");
  });

  test("each of several statements shown beside the text is left out of it, also with its last semicolon", () => {
    const fence = (sql: string) => `${FENCE}sql\n${sql}\n${FENCE}`;
    const text = ["Use one:", fence("select 1;"), fence("select 2"), fence("select 3")].join("\n");
    const { container } = render(<div>{renderProse(text, { cardedStatement: ["select 1", "select 2;"] })}</div>);
    expect([...container.querySelectorAll("pre")].map((block) => block.textContent)).toEqual(["select 3"]);
  });
});
