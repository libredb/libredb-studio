/**
 * The verified provider catalog (src/components/admin/providers/ProviderCatalogTable.tsx): one row per package with a
 * version picked from the catalog's rows only, newest first, why a version is not installable here, and an action named
 * by what it plans: Install, Change to a version, or Remove a package the set holds.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import React from "react";
import { ProviderCatalogTable } from "@/components/admin/providers/ProviderCatalogTable";
import { catalogAnswer, catalogRow } from "../../../helpers/provider-install-screen-ui";

afterEach(() => {
  cleanup();
});

const noop = () => {};

describe("ProviderCatalogTable", () => {
  test("loading is busy and says what it loads", () => {
    const { container } = render(
      <ProviderCatalogTable state={{ kind: "loading" }} busy={false} onPlan={noop} onRefresh={noop} />,
    );
    expect(container.querySelector('[aria-busy="true"]')?.textContent).toBe("Loading the provider catalog");
  });

  test("a failed read shows the server's sentence and tries again", () => {
    const onRefresh = mock(() => {});
    const { getByRole } = render(
      <ProviderCatalogTable
        state={{
          kind: "failed",
          failure: {
            status: 504,
            reason: "catalog-timeout",
            sentence: "The installer could not read the provider catalog.",
            refusals: [],
            reasons: [],
            packages: [],
          },
        }}
        busy={false}
        onPlan={noop}
        onRefresh={onRefresh}
      />,
    );
    expect(getByRole("alert").textContent).toContain("catalog-timeout");
    fireEvent.click(getByRole("button", { name: "Try again" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test("names the catalog read, one row per package, versions newest first, and installs the picked version", () => {
    const onPlan = mock(() => {});
    const answer = catalogAnswer([
      catalogRow({ version: "0.1.4" }),
      catalogRow({ version: "0.1.10" }),
      catalogRow({ version: "0.1.10-rc.1" }),
      catalogRow({ version: "0.1.10-rc.2" }),
      catalogRow({
        name: "@libredb/provider-kafka",
        version: "1.0.0",
        engines: ["kafka"],
        native: true,
        stateDirectory: true,
      }),
    ]);
    const { getAllByTestId, getByRole, container } = render(
      <ProviderCatalogTable state={{ kind: "ready", answer }} busy={false} onPlan={onPlan} onRefresh={noop} />,
    );
    expect(container.textContent).toContain("Catalog 1.3.1, sequence 15, read at");
    const rows = getAllByTestId("provider-catalog-row");
    expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual([
      "@libredb/provider-kafka",
      "@libredb/provider-redis",
    ]);
    const redis = within(rows[1]!);
    const select = redis.getByRole("combobox", { name: "Version of @libredb/provider-redis" });
    expect(select.textContent).toBe("0.1.10");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(
      within(getByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["0.1.10", "0.1.10-rc.2", "0.1.10-rc.1", "0.1.4"]);
    fireEvent.keyDown(getByRole("option", { name: "0.1.4" }), { key: "Enter" });
    fireEvent.click(redis.getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    expect(onPlan).toHaveBeenCalledWith(
      { action: "install", name: "@libredb/provider-redis", version: "0.1.4" },
      "@libredb/provider-redis@0.1.4",
    );
    expect(
      within(rows[0]!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toContain("Yes");
  });

  test("a package the set holds offers Remove and a change to another version", () => {
    const onPlan = mock(() => {});
    const answer = catalogAnswer([
      catalogRow({ version: "0.1.4", inSet: "same" }),
      catalogRow({ version: "0.1.5", inSet: "other-version" }),
    ]);
    const { getByRole, getByText } = render(
      <ProviderCatalogTable state={{ kind: "ready", answer }} busy={false} onPlan={onPlan} onRefresh={noop} />,
    );
    expect(getByText("In set")).not.toBeNull();
    expect(getByRole("combobox").textContent).toBe("0.1.4");
    fireEvent.click(getByRole("button", { name: "Remove @libredb/provider-redis" }));
    expect(onPlan).toHaveBeenCalledWith(
      { action: "remove", name: "@libredb/provider-redis" },
      "@libredb/provider-redis@0.1.4",
    );
    fireEvent.keyDown(getByRole("combobox"), { key: "ArrowDown" });
    fireEvent.keyDown(getByRole("option", { name: "0.1.5" }), { key: "Enter" });
    fireEvent.click(getByRole("button", { name: "Change @libredb/provider-redis to 0.1.5" }));
    expect(onPlan).toHaveBeenLastCalledWith(
      { action: "install", name: "@libredb/provider-redis", version: "0.1.5" },
      "@libredb/provider-redis@0.1.5",
    );
  });

  test("a set whose held version left the catalog shows the package as held at another version", () => {
    const answer = catalogAnswer([catalogRow({ version: "0.1.5", inSet: "other-version" })]);
    const { getByText, getByRole } = render(
      <ProviderCatalogTable state={{ kind: "ready", answer }} busy={false} onPlan={noop} onRefresh={noop} />,
    );
    expect(getByText("Other version in set")).not.toBeNull();
    expect(getByRole("button", { name: "Change @libredb/provider-redis to 0.1.5" })).not.toBeNull();
  });

  test("a version not installable here says why, withdrawn ones too, and cannot be planned; nothing is planned while a plan runs", () => {
    const answer = catalogAnswer([
      catalogRow({
        version: "0.1.4",
        installable: false,
        withdrawn: { reason: "A defect.", advisory: "GHSA-x" },
        reasons: [{ rule: "install-withdrawn", sentence: "The catalog withdrew it." }],
      }),
    ]);
    const { getByRole, getByText, queryByText, rerender } = render(
      <ProviderCatalogTable state={{ kind: "ready", answer }} busy={false} onPlan={noop} onRefresh={noop} />,
    );
    expect(getByText("Withdrawn")).not.toBeNull();
    expect(getByText("install-withdrawn: The catalog withdrew it.")).not.toBeNull();
    expect(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }).hasAttribute("disabled")).toBe(true);
    rerender(
      <ProviderCatalogTable state={{ kind: "ready", answer: catalogAnswer() }} busy onPlan={noop} onRefresh={noop} />,
    );
    expect(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }).hasAttribute("disabled")).toBe(true);
    expect(queryByText("Withdrawn")).toBeNull();
  });

  test("Refresh reads the catalog again", () => {
    const onRefresh = mock(() => {});
    const { getByRole } = render(
      <ProviderCatalogTable
        state={{ kind: "ready", answer: catalogAnswer([]) }}
        busy={false}
        onPlan={noop}
        onRefresh={onRefresh}
      />,
    );
    expect(getByRole("table").textContent).toContain("The catalog holds no package.");
    fireEvent.click(getByRole("button", { name: "Refresh the catalog" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
