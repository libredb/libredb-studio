/**
 * A plan, shown before it is applied (src/components/admin/providers/ProviderPlanDialog.tsx): the trial's report, the
 * claims left restrictive, the restart cost and, for a removal, the connections it leaves without an engine; Apply is
 * the confirmation, disabled for a refused trial and an expired plan, a removal asks for the name typed when anything
 * is at stake, and a refused apply stays in the dialog with what to do next.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { ProviderPlanDialog } from "@/components/admin/providers/ProviderPlanDialog";
import type { ScreenFailure } from "@/components/admin/providers/screen-answer";
import type { PlanAnswer } from "@/components/admin/providers/screen-types";
import { planAnswer } from "../../../helpers/provider-install-screen-ui";

const BEFORE_EXPIRY = () => Date.parse("2026-12-15T10:05:00.000Z");
const AFTER_EXPIRY = () => Date.parse("2026-12-15T10:16:00.000Z");

afterEach(() => {
  cleanup();
});

function failure(reason: string, sentence: string): ScreenFailure {
  return { status: 409, reason, sentence, refusals: [], reasons: [], packages: [], installerOutput: [] };
}

function renderDialog(answer: PlanAnswer, overrides: Partial<React.ComponentProps<typeof ProviderPlanDialog>> = {}) {
  const props = {
    answer,
    now: BEFORE_EXPIRY,
    onApply: mock(async (): Promise<ScreenFailure | null> => null),
    onReplan: mock(() => {}),
    onClose: mock(() => {}),
    ...overrides,
  };
  return { ...render(<ProviderPlanDialog {...props} />), props };
}

describe("ProviderPlanDialog", () => {
  test("shows the trial, the claims, the restart cost and the plan's base, and applies on confirm", async () => {
    const { getByRole, props } = renderDialog(planAnswer());
    const dialog = getByRole("dialog", { name: "Install @libredb/provider-redis@0.1.4" });
    expect(dialog.textContent).toContain("Planned from set version 1 by admin.");
    expect(dialog.textContent).toContain(
      "The installer tried the set against catalog 1.3.1 in 4.2 s: it would install it.",
    );
    const trial = getByRole("table", { name: "Packages of the planned set" });
    expect(trial.textContent).toContain("@libredb/provider-redis");
    expect(trial.textContent).toContain("Passed");
    expect(trial.textContent).toContain("2.5 MB");
    expect(dialog.textContent).toContain("Every engine of the planned set is granted");
    expect(dialog.textContent).toContain("rolling restart keeps the deployment serving");
    fireEvent.click(getByRole("button", { name: "Apply the plan" }));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
  });

  /** The package of the set Studio ships, as the trial states it. */
  const SHIPPED = {
    ...planAnswer().report.packages[0]!,
    name: "@libredb/provider-acme",
    version: "0.1.7",
    outcome: "bundled",
    bundledVersion: "0.1.6",
    engines: null,
    unpackedSize: null,
    native: null,
    stateDirectory: null,
    ungrantedEngines: null,
    lockDigest: null,
  } as const;

  test("a package Studio ships is shown as not installed, with Studio's version", () => {
    const answer = planAnswer();
    const { getByRole } = renderDialog({
      ...answer,
      report: { ...answer.report, packages: [SHIPPED, ...answer.report.packages] },
    });
    const [, shipped] = [...getByRole("table", { name: "Packages of the planned set" }).querySelectorAll("tr")];
    expect(shipped?.textContent).toContain("Not installed: Studio ships 0.1.6");
    expect(getByRole("dialog").textContent).toContain("it would install it.");
    expect(getByRole("button", { name: "Apply the plan" }).hasAttribute("disabled")).toBe(false);
  });

  test("a set with nothing to install says so, and names no catalog the trial did not read", () => {
    const { report } = planAnswer();
    const catalog = { pinned: null, newest: null };
    for (const packages of [[SHIPPED], []]) {
      const { getByRole } = renderDialog(planAnswer({ report: { ...report, catalog, packages } }));
      expect(getByRole("dialog").textContent).toContain("This set has nothing to install.");
      expect(getByRole("dialog").textContent).not.toContain("against catalog");
      cleanup();
    }
  });

  test("the removal of a package Studio ships asks for no typed name and says its engines stay", async () => {
    const plan = { ...planAnswer().plan, action: "remove", subject: "@libredb/provider-acme@0.1.7" } as const;
    const { getByRole, props } = renderDialog(planAnswer({ plan, removal: null }));
    expect(getByRole("dialog").textContent).toContain(
      "No engine goes away: Studio ships this package, so its connections keep opening before and after the restart.",
    );
    fireEvent.click(getByRole("button", { name: "Remove the package" }));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
  });

  test("names each action in its title", () => {
    for (const [action, subject, title] of [
      ["upgrade", "@libredb/provider-redis@0.1.4", "Change to @libredb/provider-redis@0.1.4"],
      ["revert", "version 1", "Revert to version 1"],
    ] as const) {
      const { getByRole } = renderDialog(planAnswer({ plan: { ...planAnswer().plan, action, subject } }));
      expect(getByRole("dialog", { name: title })).not.toBeNull();
      cleanup();
    }
  });

  test("a revert after a failed boot install names the digest that failed", () => {
    const answer = planAnswer({ plan: { ...planAnswer().plan, action: "revert", subject: "version 1" } });
    const { getByRole } = renderDialog(answer, { replacesFailed: "f".repeat(64) });
    expect(getByRole("dialog", { name: "Revert to version 1" }).textContent).toContain(
      `This revert replaces the desired set whose install failed at boot, digest ${"f".repeat(12)}`,
    );
  });

  test("a trial that refused the set shows why and cannot be applied", () => {
    const answer = planAnswer();
    const { getByRole } = renderDialog({
      ...answer,
      report: {
        ...answer.report,
        outcome: "refused",
        packages: [{ ...answer.report.packages[0]!, outcome: "refused" }],
        refusals: [
          { rule: "install-native", subject: "@libredb/provider-redis", sentence: "It holds a native addon." },
        ],
      },
    });
    expect(getByRole("alert").textContent).toContain("The trial refused this set, so the plan cannot be applied.");
    expect(getByRole("alert").textContent).toContain(
      "install-native: @libredb/provider-redis: It holds a native addon.",
    );
    expect(getByRole("button", { name: "Apply the plan" }).hasAttribute("disabled")).toBe(true);
  });

  test("an expired plan cannot be applied and offers to plan again", () => {
    const { getByRole, getByText, props } = renderDialog(planAnswer(), { now: AFTER_EXPIRY });
    expect(getByText(/The plan expired at/)).not.toBeNull();
    expect(getByRole("button", { name: "Apply the plan" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(getByRole("button", { name: "Plan again" }));
    expect(props.onReplan).toHaveBeenCalledTimes(1);
  });

  test("a refused apply stays in the dialog; a moved base, an expired or a missing plan offers to plan again", async () => {
    const onApply = mock(async () =>
      failure("base-moved", "The desired set changed since the plan was made; make the plan again."),
    );
    const { getByRole, props } = renderDialog(planAnswer(), { onApply });
    fireEvent.click(getByRole("button", { name: "Apply the plan" }));
    await waitFor(() => expect(getByRole("alert").textContent).toContain("The desired set changed"));
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(getByRole("button", { name: "Plan again" }));
    expect(props.onReplan).toHaveBeenCalledTimes(1);
  });

  test("a refused apply of another kind offers no new plan", async () => {
    const onApply = mock(async () =>
      failure("trial-refused", "The plan's trial refused its set, so it cannot be applied."),
    );
    const { getByRole, queryByRole } = renderDialog(planAnswer(), { onApply });
    fireEvent.click(getByRole("button", { name: "Apply the plan" }));
    await waitFor(() => expect(getByRole("alert").textContent).toContain("trial-refused"));
    expect(queryByRole("button", { name: "Plan again" })).toBeNull();
  });

  test("Cancel leaves the plan unapplied", () => {
    const { getByRole, props } = renderDialog(planAnswer());
    fireEvent.click(getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onApply).not.toHaveBeenCalled();
  });

  test("a removal with nothing at stake is removed with one click", async () => {
    const answer = planAnswer({
      plan: { ...planAnswer().plan, action: "remove", subject: "@libredb/provider-redis@0.1.4" },
      removal: { enginesKnown: true, engines: ["redis"], stored: [], unreadable: [], seeded: [] },
    });
    const { getByRole, props } = renderDialog(answer);
    expect(getByRole("dialog", { name: "Remove @libredb/provider-redis@0.1.4" }).textContent).toContain(
      "No stored or seeded connection uses these engines.",
    );
    fireEvent.click(getByRole("button", { name: "Remove the package" }));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
  });

  test("a removal that names connections asks for the package's short name typed first", async () => {
    const answer = planAnswer({
      plan: { ...planAnswer().plan, action: "remove", subject: "@libredb/provider-redis@0.1.4" },
      removal: {
        enginesKnown: true,
        engines: ["redis"],
        stored: [{ owner: "alice", connections: [{ id: "c1", name: "Cache" }] }],
        unreadable: [],
        seeded: [],
      },
    });
    const { getByRole, getByLabelText, props } = renderDialog(answer);
    const remove = getByRole("button", { name: "Remove the package" });
    expect(remove.hasAttribute("disabled")).toBe(true);
    fireEvent.change(getByLabelText(/to confirm/), { target: { value: "redis" } });
    await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
    fireEvent.click(remove);
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
  });
});
