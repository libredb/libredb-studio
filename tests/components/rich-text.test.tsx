import "../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { renderProse } from "@/components/rich-text";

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
