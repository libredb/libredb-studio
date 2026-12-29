/**
 * The claims a plan leaves restrictive (src/components/admin/providers/PlanClaims.tsx): per package and ungranted
 * engine, each claim its manifest states with its value, and the grant row to copy into the operator's grants file,
 * one row or all rows as the file's JSON array; Studio never writes a grant.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { PlanClaims } from "@/components/admin/providers/PlanClaims";
import type { PackageClaims } from "@/lib/provider-install/grant-claims";

const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
const copied: string[] = [];

function setClipboard(): void {
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: { writeText: async (text: string) => void copied.push(text) },
    configurable: true,
  });
}

afterEach(() => {
  cleanup();
  copied.length = 0;
  if (originalClipboard) Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(globalThis.navigator, "clipboard");
});

const KEY = { name: "@libredb/provider-redis", version: "0.1.4", digest: `sha256:${"9".repeat(64)}` };
const ROW = { package: KEY, engine: "redis", grants: { sshTunnel: true } } as unknown as NonNullable<
  PackageClaims["engines"][number]["grantRow"]
>;

const CLAIMS: PackageClaims[] = [
  {
    name: KEY.name,
    version: KEY.version,
    engines: [
      {
        engine: "redis",
        claims: [
          { member: "sshTunnel", stated: null, restrictive: "SSH tunnels are not granted.", rowMember: "sshTunnel" },
          { member: "serverLevelAtAdmission", stated: null, restrictive: { field: null }, rowMember: null },
        ],
        grantRow: ROW,
      },
      { engine: "redis-cluster", claims: [], grantRow: null },
    ],
  },
];

describe("PlanClaims", () => {
  test("says every engine is granted when no claim stays restrictive", () => {
    const { container } = render(<PlanClaims claims={[]} />);
    expect(container.textContent).toBe("Every engine of the planned set is granted, so no claim stays restrictive.");
  });

  test("each claim the row loosens: what the package states, what Studio holds it at until granted, and its row member", () => {
    const { getByRole, container } = render(<PlanClaims claims={CLAIMS} />);
    const table = getByRole("table", { name: "Claims of @libredb/provider-redis@0.1.4, engine redis" });
    expect(Array.from(table.querySelectorAll("th")).map((cell) => cell.textContent)).toEqual([
      "Claim",
      "The package states",
      "Studio holds it at until granted",
      "Grant row member",
    ]);
    const cells = Array.from(table.querySelectorAll("tbody tr")).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent),
    );
    expect(cells).toEqual([
      ["sshTunnel", "null", '"SSH tunnels are not granted."', '"sshTunnel": nullCopy sshTunnel'],
      ["serverLevelAtAdmission", "null", '{"field":null}', "Granted by the whole row"],
    ]);
    expect(container.textContent).toContain(
      "@libredb/provider-redis@0.1.4, engine redis-cluster: its manifest states no grant, so every claim stays at its restrictive value.",
    );
    expect(container.textContent).toContain(
      "Studio never writes grants. Each claim below is held at its restrictive value until the operator adds its engine's row to the grants file named by LIBREDB_PROVIDER_GRANTS_FILE; plan again after that.",
    );
    expect(container.querySelector("pre")?.textContent).toBe(JSON.stringify(ROW, null, 2));
  });

  test("an ungranted engine whose row loosens no claim says granting it changes nothing", () => {
    const { container } = render(
      <PlanClaims claims={[{ ...CLAIMS[0]!, engines: [{ engine: "redis", claims: [], grantRow: ROW }] }]} />,
    );
    expect(container.textContent).toContain(
      "@libredb/provider-redis@0.1.4, engine redis: its row loosens no claim, so every claim already stands as granted.",
    );
  });

  test("copies one claim's row member, one row, or every row as the grants file's JSON array", async () => {
    setClipboard();
    const { getByRole } = render(<PlanClaims claims={CLAIMS} />);
    fireEvent.click(getByRole("button", { name: "Copy sshTunnel" }));
    await waitFor(() => expect(copied).toEqual(['"sshTunnel": null']));
    copied.length = 0;
    fireEvent.click(getByRole("button", { name: "Copy row" }));
    await waitFor(() => expect(copied).toEqual([JSON.stringify(ROW, null, 2)]));
    fireEvent.click(getByRole("button", { name: "Copy all rows" }));
    await waitFor(() => expect(copied[1]).toBe(JSON.stringify([ROW], null, 2)));
  });

  test("with no row to copy there is no copy-all control", () => {
    const { queryByRole } = render(
      <PlanClaims claims={[{ ...CLAIMS[0]!, engines: [{ engine: "redis", claims: [], grantRow: null }] }]} />,
    );
    expect(queryByRole("button", { name: "Copy all rows" })).toBeNull();
  });
});
