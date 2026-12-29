/**
 * The wait for a plan's trial (src/components/admin/providers/PendingPlan.tsx): a live status announced once, saying
 * what is tried and how long a trial takes, the seconds waited counted outside it, and a Cancel that ends the trial.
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
  test("announces the wait once in a polite live status, and counts the seconds outside it", async () => {
    const { getByRole, getByTestId } = render(
      <PendingPlan subject="@libredb/provider-redis@0.1.4" startedAt={Date.now() - 5000} onCancel={() => {}} />,
    );
    const status = getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    const announced =
      "Trying @libredb/provider-redis@0.1.4 in the installer. A trial takes about 4 to 8 seconds for ten packages and up to 33 seconds for 38; when the catalog is read first, the server waits up to four minutes.";
    expect(status.textContent).toBe(announced);
    const elapsed = getByTestId("provider-plan-elapsed");
    expect(status.contains(elapsed)).toBe(false);
    expect(elapsed.textContent).toBe("5 s waited");
    await waitFor(() => expect(elapsed.textContent).toBe("6 s waited"), { timeout: 2500 });
    expect(status.textContent).toBe(announced);
  });

  test("the live status changes only when the plan it waits for does", () => {
    const { getByRole, rerender } = render(
      <PendingPlan subject="version 1" startedAt={Date.now()} onCancel={() => {}} />,
    );
    expect(getByRole("status").textContent).toContain("Trying version 1 in the installer.");
    rerender(<PendingPlan subject="version 2" startedAt={Date.now()} onCancel={() => {}} />);
    expect(getByRole("status").textContent).toContain("Trying version 2 in the installer.");
  });

  test("Cancel ends the trial", () => {
    const onCancel = mock(() => {});
    const { getByRole } = render(<PendingPlan subject="version 1" startedAt={Date.now()} onCancel={onCancel} />);
    fireEvent.click(getByRole("button", { name: "Cancel the trial" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
