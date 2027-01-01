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

  test("shows each message on a line of its own, in a live region, with nothing to dismiss it", () => {
    const messages = ['"Archive" was not stored on the server.', '"Logs" was not stored on the server.'];
    const { getByTestId, getByRole, queryByRole } = render(
      <RefusedConnectionsNotice refused={messages.map((message, index) => refused(`c${index}`, message))} />,
    );

    const region = getByRole("status");
    expect(getByTestId("storage-refused-connections").contains(region)).toBe(true);
    expect([...region.children].map((line) => line.textContent)).toEqual(messages);
    expect(queryByRole("button")).toBeNull();
  });
});
