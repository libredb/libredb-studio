import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryCard } from "@/components/agent/QueryCard";
import type { AgentTurnQuery } from "@/components/agent/turn-types";

afterEach(cleanup);

const query = (over: Partial<AgentTurnQuery> = {}): AgentTurnQuery => ({
  statement: "select 1",
  effect: "read",
  reason: null,
  refusal: null,
  opens: true,
  facts: [{ kind: "names-compared" }],
  ...over,
});

const card = (over: Partial<AgentTurnQuery> = {}, onOpenInTab: ((statement: string) => void) | undefined = () => {}) =>
  render(<QueryCard query={query(over)} connection="shop_db" onOpenInTab={onOpenInTab} />);

describe("a query nobody ran", () => {
  test("it is headed by what it does, shown as written, and says what was checked", () => {
    const { getByRole, container } = card({ statement: "select *\n  from orders" });
    expect(getByRole("group", { name: "Query" })).toBeTruthy();
    expect(container.querySelector("pre")?.textContent).toBe("select *\n  from orders");
    expect(container.textContent).toContain("Not run. Names were compared with the schema.");
    expect(container.textContent).not.toContain("The agent cannot run this.");
  });

  test("a change says that the agent cannot run it and where to do so", () => {
    const { getByRole, container } = card({ effect: "change", facts: [] });
    expect(getByRole("group", { name: "Changes data. Not run." })).toBeTruthy();
    expect(container.textContent).toContain(
      "The agent cannot run this. Open it in a new tab, check it, and run it there on shop_db.",
    );
  });

  test("Open in new tab says in its name that the query is not a read", () => {
    const onOpenInTab = mock((_: string) => {});
    const { getByRole } = card({ effect: "change", statement: "delete from orders" }, onOpenInTab);
    const button = getByRole("button", { name: "Open in new tab. This query changes data." });
    expect(button.textContent).toBe("Open in new tab");
    fireEvent.click(button);
    expect(onOpenInTab).toHaveBeenCalledTimes(1);
    expect(onOpenInTab).toHaveBeenCalledWith("delete from orders");
    cleanup();
    expect(
      card({ effect: "unknown" }).getByRole("button", { name: "Open in new tab. This query may change data." }),
    ).toBeTruthy();
    cleanup();
    expect(card().getByRole("button", { name: "Open in new tab" })).toBeTruthy();
  });

  test("a host without an editor and a change without a statement of its own offer no tab, and still copy", () => {
    const hostless = render(<QueryCard query={query()} connection="shop_db" />);
    expect(hostless.queryByRole("button", { name: /Open in new tab/ })).toBeNull();
    expect(hostless.getByRole("button", { name: "Copy" })).toBeTruthy();
    cleanup();
    expect(card({ effect: "change", opens: false }).queryByRole("button", { name: /Open in new tab/ })).toBeNull();
    cleanup();
    // The sentence that sends the person to that button is not there without it.
    const change = render(<QueryCard query={query({ effect: "change" })} connection="shop_db" />);
    expect(change.getByRole("group", { name: "Changes data. Not run." })).toBeTruthy();
    expect(change.container.textContent).not.toContain("Open it in a new tab");
  });

  test("Studio cannot check this query", () => {
    expect(card({ effect: "unknown", facts: [{ kind: "not-checked" }] }).container.textContent).toContain(
      "Not run. Studio cannot check this query.",
    );
  });

  test("a fact is on the screen without a press", () => {
    const { container } = card();
    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector("[aria-expanded]")).toBeNull();
  });

  test("an unknown name is text, on one line", () => {
    const { container, getByText } = card({ facts: [{ kind: "unknown-names", names: ["<b>paymnts</b>"] }] });
    expect(getByText('Not found in your schema: "<b>paymnts</b>".')).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  });

  test("the engine's check is quoted, and the reason is the model's", () => {
    const { container } = card({ refusal: "The command needs a key.", reason: "It **scans** orders." });
    expect(container.querySelector("blockquote")?.textContent).toBe("The command needs a key.");
    expect(container.textContent).toContain("The check of this database refuses the query:");
    expect(container.querySelector("strong")?.textContent).toBe("scans");
  });
});
