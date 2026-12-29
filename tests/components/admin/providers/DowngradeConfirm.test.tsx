/**
 * The confirmation a plan asks for when it lowers a package's version (src/components/admin/providers/DowngradeConfirm.tsx):
 * the packages the server named, and a choice between planning the downgrade and not.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import React from "react";
import { DowngradeConfirm } from "@/components/admin/providers/DowngradeConfirm";

afterEach(() => {
  cleanup();
});

describe("DowngradeConfirm", () => {
  test("names each package and plans the downgrade on confirm", () => {
    const onConfirm = mock(() => {});
    const onCancel = mock(() => {});
    const { getByRole } = render(
      <DowngradeConfirm
        packages={["@libredb/provider-redis", "@libredb/provider-kafka"]}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const dialog = getByRole("alertdialog", { name: "Plan a downgrade?" });
    expect(dialog.textContent).toContain(
      "The plan moves these packages to a lower version than the desired set holds:",
    );
    expect(getByRole("list").textContent).toBe("@libredb/provider-redis@libredb/provider-kafka");
    fireEvent.click(getByRole("button", { name: "Plan the downgrade" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  test("Cancel plans nothing", () => {
    const onConfirm = mock(() => {});
    const onCancel = mock(() => {});
    const { getByRole } = render(
      <DowngradeConfirm packages={["@libredb/provider-redis"]} onConfirm={onConfirm} onCancel={onCancel} />,
    );
    fireEvent.click(getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
