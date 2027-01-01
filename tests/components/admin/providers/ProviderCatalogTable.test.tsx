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
import { BUNDLED_NAME_RULE } from "@/lib/provider-install/screen-sentences";
import { catalogAnswer, catalogRow } from "../../../helpers/provider-install-screen-ui";

afterEach(() => {
  cleanup();
});

const noop = () => {};
const BUNDLED = { rule: BUNDLED_NAME_RULE, sentence: "the bundled providers directory holds a package of this name" };
const NATIVE = { rule: "install-native", sentence: "the catalog states a native addon for this version" };

describe("ProviderCatalogTable", () => {
  test("loading is busy and says what it loads", () => {
    const { container } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "loading" }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(container.querySelector('[aria-busy="true"]')?.textContent).toBe("Loading the provider catalog");
  });

  test("a failed read shows the server's sentence and tries again", () => {
    const onRefresh = mock(() => {});
    const { getByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{
          kind: "failed",
          failure: {
            status: 504,
            reason: "catalog-timeout",
            sentence: "The installer could not read the provider catalog.",
            refusals: [],
            reasons: [],
            packages: [],
            installerOutput: [],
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
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={onPlan}
        onRefresh={noop}
      />,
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
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={onPlan}
        onRefresh={noop}
      />,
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
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getByText("Other version in set")).not.toBeNull();
    expect(getByRole("button", { name: "Change @libredb/provider-redis to 0.1.5" })).not.toBeNull();
  });

  test("a version not installable here says why, sentence first and rule id second, and offers no Install", () => {
    const answer = catalogAnswer([
      catalogRow({
        version: "0.1.4",
        installable: false,
        withdrawn: { reason: "A defect.", advisory: "GHSA-x" },
        reasons: [{ rule: "install-withdrawn", sentence: "the catalog withdrew it" }],
      }),
    ]);
    const { getByRole, getByText, queryByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getByText("Withdrawn")).not.toBeNull();
    const reason = getByRole("listitem");
    expect(reason.firstElementChild?.textContent).toBe("The catalog withdrew it.");
    expect(reason.querySelector("code")?.textContent).toBe("install-withdrawn");
    expect(queryByRole("button", { name: /^(Install|Change) / })).toBeNull();
  });

  test("a version the set holds at another version and this Studio refuses offers no change", () => {
    const answer = catalogAnswer([
      catalogRow({ version: "0.1.4", inSet: "same" }),
      catalogRow({
        version: "0.1.5",
        inSet: null,
        installable: false,
        reasons: [{ rule: "install-native", sentence: "the catalog states a native addon for this version" }],
      }),
    ]);
    const { getByRole, queryByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    fireEvent.keyDown(getByRole("combobox"), { key: "ArrowDown" });
    fireEvent.keyDown(getByRole("option", { name: "0.1.5" }), { key: "Enter" });
    expect(queryByRole("button", { name: /^Change / })).toBeNull();
    expect(getByRole("button", { name: "Remove @libredb/provider-redis" })).not.toBeNull();
  });

  test("packages that can be acted on come first: installable, then in the set, then refused other than bundled", () => {
    const answer = catalogAnswer([
      catalogRow({ name: "@libredb/provider-a-bundled", installable: false, reasons: [BUNDLED] }),
      catalogRow({ name: "@libredb/provider-b-refused", installable: false, reasons: [NATIVE] }),
      catalogRow({ name: "@libredb/provider-c-held", inSet: "same" }),
      catalogRow({ name: "@libredb/provider-d-installable" }),
      catalogRow({ name: "@libredb/provider-e-installable" }),
    ]);
    const { getAllByTestId } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getAllByTestId("provider-catalog-row").map((row) => row.querySelector("td")?.textContent)).toEqual([
      "@libredb/provider-d-installable",
      "@libredb/provider-e-installable",
      "@libredb/provider-c-held",
      "@libredb/provider-b-refused",
    ]);
  });

  test("a set package the catalog no longer lists, by version or by name, is listed with Remove and says why", () => {
    const onPlan = mock(() => {});
    const answer = catalogAnswer(
      [
        catalogRow({ name: "@libredb/provider-a-new", version: "1.0.0" }),
        catalogRow({ name: "@libredb/provider-redis", version: "0.1.4", inSet: "other-version" }),
      ],
      [
        { name: "@libredb/provider-gone", version: "1.0.0", missing: "name" },
        { name: "@libredb/provider-redis", version: "0.0.9", missing: "version" },
      ],
    );
    const { getAllByTestId, getByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={onPlan}
        onRefresh={noop}
      />,
    );
    const rows = getAllByTestId("provider-catalog-row");
    expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual([
      "@libredb/provider-a-new",
      "@libredb/provider-gone",
      "@libredb/provider-redis",
    ]);
    expect(rows[1]!.textContent).toContain("1.0.0");
    expect(rows[1]!.textContent).toContain("Not in the catalog");
    expect(rows[2]!.textContent).toContain("Version 0.0.9 is in the set and no longer in the catalog.");
    fireEvent.click(getByRole("button", { name: "Remove @libredb/provider-gone" }));
    fireEvent.click(getByRole("button", { name: "Remove @libredb/provider-redis" }));
    expect(onPlan).toHaveBeenNthCalledWith(
      1,
      { action: "remove", name: "@libredb/provider-gone" },
      "@libredb/provider-gone@1.0.0",
    );
    expect(onPlan).toHaveBeenNthCalledWith(
      2,
      { action: "remove", name: "@libredb/provider-redis" },
      "@libredb/provider-redis@0.0.9",
    );
  });

  test("a package of the set that Studio ships is listed with Remove, whether or not the catalog lists it", () => {
    const onPlan = mock(() => {});
    const name = "@libredb/provider-acme";
    const bundledInSet = [{ name, setVersion: "0.1.7", bundledVersion: "0.1.6", bundledIsOlder: true }];
    const redis = catalogRow({ inSet: "same" });
    const installable = catalogRow({ name: "@libredb/provider-zeta" });
    for (const answer of [
      catalogAnswer([
        redis,
        installable,
        catalogRow({ name, version: "0.1.7", installable: false, reasons: [BUNDLED], inSet: "same" }),
      ]),
      // An older replica of a rolling upgrade does not ship the package, so its catalog answer offers it.
      catalogAnswer([redis, installable, catalogRow({ name, version: "0.1.7", inSet: "same" })]),
      catalogAnswer([redis, installable], [{ name, version: "0.1.7", missing: "name" }]),
      catalogAnswer([redis, installable]),
    ]) {
      const { getAllByTestId } = render(
        <ProviderCatalogTable
          bundledVersions={{ [name]: "0.1.6" }}
          bundledInSet={bundledInSet}
          state={{ kind: "ready", answer }}
          busy={false}
          onPlan={onPlan}
          onRefresh={noop}
        />,
      );
      const rows = getAllByTestId("provider-catalog-row");
      // One row, among the packages the set holds.
      expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual([
        "@libredb/provider-zeta",
        name,
        "@libredb/provider-redis",
      ]);
      const row = within(rows[1]!);
      expect(rows[1]!.textContent).toContain("0.1.7");
      expect(row.getByText("Ships with Studio")).not.toBeNull();
      expect(row.getByText("The set asks for 0.1.7. Studio ships 0.1.6 and uses that one.")).not.toBeNull();
      fireEvent.click(row.getByRole("button", { name: `Remove ${name}` }));
      expect(onPlan).toHaveBeenLastCalledWith({ action: "remove", name }, `${name}@0.1.7`);
      cleanup();
    }
    expect(onPlan).toHaveBeenCalledTimes(4);
  });

  test("a catalog of bundled packages alone says it holds nothing beyond them", () => {
    const answer = catalogAnswer([catalogRow({ installable: false, reasons: [BUNDLED] })]);
    const { getByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getByRole("table", { name: "Provider catalog" }).textContent).toContain(
      "The catalog holds no package beyond the ones bundled with this image.",
    );
  });

  test("bundled packages sit in a collapsed section below, each with the version Studio ships as text, no refusal and no action", () => {
    const answer = catalogAnswer([
      catalogRow({
        name: "@libredb/provider-kafka",
        version: "0.1.2",
        engines: ["kafka"],
        installable: false,
        reasons: [BUNDLED, NATIVE],
      }),
      catalogRow({
        name: "@libredb/provider-kafka",
        version: "0.1.3",
        engines: ["kafka"],
        installable: false,
        reasons: [BUNDLED],
      }),
      catalogRow({
        name: "@libredb/provider-mqtt",
        version: "0.1.4",
        engines: ["mqtt"],
        installable: false,
        reasons: [BUNDLED],
      }),
      catalogRow({ name: "@libredb/provider-libsql", version: "0.1.3", engines: ["libsql"] }),
    ]);
    const { getByText, getAllByTestId, queryByText } = render(
      <ProviderCatalogTable
        bundledVersions={{ "@libredb/provider-kafka": "0.1.3" }}
        bundledInSet={[]}
        state={{ kind: "ready", answer }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getAllByTestId("provider-catalog-row")).toHaveLength(1);
    const details = getByText("Bundled with this image (2)").closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Ships with Studio; it updates when Studio is updated.");
    const rows = within(details).getAllByTestId("provider-catalog-bundled-row");
    expect(rows.map((row) => Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent))).toEqual([
      ["@libredb/provider-kafka", "0.1.3", "kafka"],
      ["@libredb/provider-mqtt", "Not among this replica's packages", "mqtt"],
    ]);
    expect(within(details).queryByRole("combobox")).toBeNull();
    expect(within(details).queryByRole("button")).toBeNull();
    expect(queryByText(BUNDLED_NAME_RULE)).toBeNull();
    expect(queryByText("Not installable")).toBeNull();
  });

  test("any other refused version is Not installable; nothing is planned while a plan runs", () => {
    const refused = catalogAnswer([
      catalogRow({
        installable: false,
        reasons: [{ rule: "install-bundled-engine", sentence: "the bundled package x serves its engine id redis" }],
      }),
    ]);
    const { getByRole, getByText, rerender } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer: refused }}
        busy={false}
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getByText("Not installable")).not.toBeNull();
    expect(getByRole("listitem").firstElementChild?.textContent).toBe(
      "The bundled package x serves its engine id redis.",
    );
    rerender(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
        state={{ kind: "ready", answer: catalogAnswer() }}
        busy
        onPlan={noop}
        onRefresh={noop}
      />,
    );
    expect(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }).hasAttribute("disabled")).toBe(true);
  });

  test("Refresh reads the catalog again", () => {
    const onRefresh = mock(() => {});
    const { getByRole } = render(
      <ProviderCatalogTable
        bundledVersions={{}}
        bundledInSet={[]}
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
