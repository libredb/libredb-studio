/**
 * The wait for a plan's trial (src/components/admin/providers/PendingPlan.tsx): a live status counting the seconds
 * waited, saying how long a trial takes, and a Cancel that ends the trial on the server.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { PendingPlan } from "@/components/admin/providers/PendingPlan";

afterEach(() => {
  cleanup();
});

describe("PendingPlan", () => {
  test("is a polite live status counting the seconds since the request, and says how long a trial takes", async () => {
    const { getByRole } = render(
      <PendingPlan subject="@libredb/provider-redis@0.1.4" startedAt={Date.now() - 5000} onCancel={() => {}} />,
    );
    const status = getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("Trying @libredb/provider-redis@0.1.4 in the installer: 5 s.");
    expect(status.textContent).toContain(
      "A trial takes about 4 to 8 seconds for ten packages and up to 33 seconds for 38; when the catalog is read first, the server waits up to four minutes.",
    );
    await waitFor(() => expect(status.textContent).toContain("in the installer: 6 s."), { timeout: 2500 });
  });

  test("Cancel ends the trial", () => {
    const onCancel = mock(() => {});
    const { getByRole } = render(<PendingPlan subject="version 1" startedAt={Date.now()} onCancel={onCancel} />);
    fireEvent.click(getByRole("button", { name: "Cancel the trial" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
