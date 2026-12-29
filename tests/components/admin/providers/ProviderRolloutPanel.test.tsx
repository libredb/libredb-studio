/**
 * The rollout (src/components/admin/providers/ProviderRolloutPanel.tsx): every replica's set version and digest, its
 * state with a failed install's rules, when it booted and was last seen, a replica not seen for ten minutes marked as
 * such, a stopped replica listed and never counted, and "Restart required" while a recent replica that has not stopped
 * runs another set than the desired one.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import React from "react";
import { ProviderRolloutPanel } from "@/components/admin/providers/ProviderRolloutPanel";
import { DIGEST_ONE, replica, rolloutAnswer } from "../../../helpers/provider-install-screen-ui";

afterEach(() => {
  cleanup();
});

describe("ProviderRolloutPanel", () => {
  test("lists each replica and says no restart is required when every recent one runs the desired set", () => {
    const { getAllByTestId, container, queryByText } = render(
      <ProviderRolloutPanel state={{ kind: "ready", answer: rolloutAnswer() }} onRefresh={() => {}} />,
    );
    const [row] = getAllByTestId("provider-replica-row");
    const cells = within(row!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells[0]).toBe("studio-0");
    expect(cells[1]).toBe("2");
    expect(cells[3]).toBe("Serving");
    expect(container.textContent).toContain(
      "Every replica seen in the last 10 minutes that has not stopped runs the desired set, version 2.",
    );
    expect(queryByText("Restart required")).toBeNull();
  });

  test("says a restart is required, marks a replica not seen recently, and names a failed install's rules", () => {
    const answer = rolloutAnswer({
      restartRequired: true,
      replicas: [
        replica({ runningVersion: 1, runningDigest: DIGEST_ONE }),
        replica({
          replica: "studio-1",
          runningVersion: null,
          runningDigest: null,
          state: "install-failed",
          failure: { failedDigest: DIGEST_ONE, refusals: [{ rule: "install-timeout", sentence: "It timed out." }] },
        }),
        replica({ replica: "studio-old", recent: false, seenAt: "2026-12-14T09:00:00.000Z" }),
      ],
    });
    const { getAllByTestId, container } = render(
      <ProviderRolloutPanel state={{ kind: "ready", answer }} onRefresh={() => {}} />,
    );
    expect(container.textContent).toContain(
      "Restart required: a replica seen in the last 10 minutes that has not stopped runs another set than version 2. Studio never restarts itself: restart the deployment, and each replica installs version 2 at boot.",
    );
    const rows = getAllByTestId("provider-replica-row");
    expect(rows[1]!.textContent).toContain("Install failed");
    expect(rows[1]!.textContent).toContain("install-timeout: It timed out.");
    expect(rows[1]!.textContent).toContain("Bundled only");
    expect(rows[2]!.textContent).toContain("Not seen for over 10 minutes");
  });

  test("a replica that stopped gracefully is listed as Stopped, not as an error, and leaves no restart required", () => {
    const answer = rolloutAnswer({
      replicas: [
        replica(),
        replica({ replica: "studio-old", runningVersion: 1, runningDigest: DIGEST_ONE, state: "stopped" }),
      ],
    });
    const { getAllByTestId, container, queryByText } = render(
      <ProviderRolloutPanel state={{ kind: "ready", answer }} onRefresh={() => {}} />,
    );
    const rows = getAllByTestId("provider-replica-row");
    const badge = within(rows[1]!).getByText("Stopped");
    expect(badge.className).not.toContain("danger");
    expect(badge.className).not.toContain("success");
    expect(rows[1]!.textContent).not.toContain("Install failed");
    expect(queryByText("Restart required")).toBeNull();
    expect(container.textContent).toContain(
      "Every replica seen in the last 10 minutes that has not stopped runs the desired set, version 2.",
    );
  });

  test("with no set applied and no replica reporting, it says so", () => {
    const { container } = render(
      <ProviderRolloutPanel
        state={{ kind: "ready", answer: rolloutAnswer({ desired: null, replicas: [], versions: [] }) }}
        onRefresh={() => {}}
      />,
    );
    expect(container.textContent).toContain("No replica has reported yet.");
    expect(container.textContent).not.toContain("runs the desired set");
  });

  test("loading, a failed read with Try again, and Refresh", () => {
    const onRefresh = mock(() => {});
    const { container, getByRole, rerender } = render(
      <ProviderRolloutPanel state={{ kind: "loading" }} onRefresh={onRefresh} />,
    );
    expect(container.querySelector('[aria-busy="true"]')?.textContent).toBe("Loading the rollout");
    rerender(
      <ProviderRolloutPanel
        state={{
          kind: "failed",
          failure: {
            status: 500,
            reason: null,
            sentence: "Internal error.",
            refusals: [],
            reasons: [],
            packages: [],
            installerOutput: [],
          },
        }}
        onRefresh={onRefresh}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Try again" }));
    rerender(<ProviderRolloutPanel state={{ kind: "ready", answer: rolloutAnswer() }} onRefresh={onRefresh} />);
    fireEvent.click(getByRole("button", { name: "Refresh the rollout" }));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});
