import "../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { RefusedConnectionsNotice } from "@/components/studio/RefusedConnectionsNotice";
import type { RefusedConnection } from "@/lib/storage/types";

const refused = (id: string, message: string): RefusedConnection => ({
  id,
  reason: "engine-unserved",
  stored: false,
  message,
});

describe("RefusedConnectionsNotice", () => {
  afterEach(cleanup);

  test("shows nothing when the server stored every connection", () => {
    const { container } = render(<RefusedConnectionsNotice refused={[]} />);
    expect(container.innerHTML).toBe("");
  });

  test("shows the message of one connection in a live region, with nothing to dismiss it", () => {
    const message = '"Archive" was not stored on the server.';
    const { getByTestId, getByRole, queryByRole } = render(
      <RefusedConnectionsNotice refused={[refused("c0", message)]} />,
    );

    expect(getByRole("status").textContent).toBe(message);
    expect(getByTestId("storage-refused-connections").textContent).toBe(message);
    expect(queryByRole("button")).toBeNull();
    expect(queryByRole("list")).toBeNull();
  });

  test("counts several in the live region, and lists each in a named part that scrolls and the keyboard reaches", () => {
    const messages = ["Archive", "Logs", "Backups"].map((name) => `"${name}" was not stored on the server.`);
    const { getByRole, getAllByRole, queryByRole } = render(
      <RefusedConnectionsNotice refused={messages.map((message, index) => refused(`c${index}`, message))} />,
    );

    const count = getByRole("status");
    expect(count.textContent).toBe("3 connections were not saved to the server.");
    const part = getByRole("region", { name: "Connections not saved to the server" });
    expect(part.contains(count)).toBe(false);
    expect(part.tabIndex).toBe(0);
    expect(part.className).toContain("overflow-y-auto");
    expect(part.className).toContain("focus-visible:ring-2");
    expect(part.contains(getByRole("list"))).toBe(true);
    expect(getAllByRole("listitem").map((item) => item.textContent)).toEqual(messages);
    expect(queryByRole("button")).toBeNull();
  });
});
