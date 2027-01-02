/**
 * The set's history (src/components/admin/providers/ProviderSetHistory.tsx): every applied version, newest first, with
 * its action, subject, author, time and digest, and a revert to any version but the desired one.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import React from "react";
import { ProviderSetHistory } from "@/components/admin/providers/ProviderSetHistory";
import { version } from "../../../helpers/provider-install-screen-ui";

afterEach(() => {
  cleanup();
});

describe("ProviderSetHistory", () => {
  test("lists each version and reverts to an older one; the desired version offers none", () => {
    const onRevert = mock(() => {});
    const { getAllByTestId, getByRole, queryByRole } = render(
      <ProviderSetHistory
        versions={[version(2, { action: "upgrade" }), version(1)]}
        desiredVersion={2}
        busy={false}
        onRevert={onRevert}
      />,
    );
    const rows = getAllByTestId("provider-set-version-row");
    const cells = within(rows[0]!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells.slice(0, 4)).toEqual(["2", "Upgrade", "@libredb/provider-redis@0.1.4", "alice"]);
    expect(within(rows[0]!).getByText("Desired")).not.toBeNull();
    expect(queryByRole("button", { name: "Revert to version 2" })).toBeNull();
    fireEvent.click(getByRole("button", { name: "Revert to version 1" }));
    expect(onRevert).toHaveBeenCalledWith(1);
  });

  test("a version that chose engines and the first list each say so", () => {
    const { getAllByTestId } = render(
      <ProviderSetHistory
        versions={[version(2, { action: "choose" }), version(1, { action: "begin" })]}
        desiredVersion={2}
        busy={false}
        onRevert={() => {}}
      />,
    );
    const actions = getAllByTestId("provider-set-version-row").map(
      (row) => within(row).getAllByRole("cell")[1]!.textContent,
    );
    expect(actions).toEqual(["Engines", "First list"]);
  });

  test("no version applied yet says so; no revert while a plan runs", () => {
    const { container, rerender, getByRole } = render(
      <ProviderSetHistory versions={[]} desiredVersion={null} busy={false} onRevert={() => {}} />,
    );
    expect(container.textContent).toContain("No set version has been applied yet.");
    rerender(<ProviderSetHistory versions={[version(2), version(1)]} desiredVersion={2} busy onRevert={() => {}} />);
    expect(getByRole("button", { name: "Revert to version 1" }).hasAttribute("disabled")).toBe(true);
  });
});
