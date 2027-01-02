import "../../setup-dom";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import React from "react";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import type { ProviderPackagesResponse } from "@/app/api/admin/providers/route";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import { ProviderPackagesTab } from "@/components/admin/tabs/ProviderPackagesTab";
import { INSTALL_UNAVAILABLE_SENTENCES } from "@/lib/provider-install/screen-sentences";
import { BUNDLED_NAME_RULE } from "@/lib/provider-install/screen-sentences";
import {
  BEFORE_PLAN_EXPIRY,
  catalogAnswer,
  catalogRow,
  DIGEST_TWO,
  jsonResponse,
  mockScreenFetch,
  planAnswer,
  version,
} from "../../helpers/provider-install-screen-ui";

const DIGEST = `sha256-${"a".repeat(64)}`;

const ADMITTED: ProviderPackageState = {
  directory: "bundled",
  name: "@libredb/provider-acme",
  version: "0.1.3",
  engines: ["acme", "acmecloud"],
  digest: DIGEST,
  state: "admitted",
  refusal: null,
  source: "local",
  grantSource: "manifest",
  loosenedClaims: [{ engine: "acme", claims: ["agentExecution", "sshTunnel"] }],
  reservedWithoutLine: [],
  nativeAddon: true,
};

const REFUSED_AT_LOCK: ProviderPackageState = {
  directory: "operator",
  name: "acme-operator",
  version: "2.0.0",
  engines: ["acme"],
  digest: null,
  state: "refused",
  refusal: { code: "PROVIDER_ID_COLLISION", rule: "bundled-package" },
  source: "registry",
  grantSource: "lock",
  loosenedClaims: [],
  reservedWithoutLine: [],
  nativeAddon: null,
};

async function renderTab(onApplied = () => {}) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<ProviderPackagesTab changes={0} onApplied={onApplied} />);
  });
  return result;
}

describe("ProviderPackagesTab", () => {
  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  test("lists each package with its fields and counts the admitted and the refused", async () => {
    const body: ProviderPackagesResponse = {
      packages: [ADMITTED, REFUSED_AT_LOCK],
      choice: { source: "none" },
      install: { mode: "off", unavailable: "install-switch-off" },
    };
    const fetchMock = mockGlobalFetch({ "/api/admin/providers": { json: body } });
    const { findAllByTestId, getByTestId } = await renderTab();

    const rows = await findAllByTestId("provider-package-row");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getByTestId("provider-packages-summary").textContent).toBe("1 admitted, 1 refused");
    expect(rows).toHaveLength(2);

    const admitted = within(rows[0] as HTMLElement);
    expect(admitted.getByText("@libredb/provider-acme")).not.toBeNull();
    expect(admitted.getByText("0.1.3")).not.toBeNull();
    // A package its lock entry names as `local` shows its directory alone.
    expect(admitted.getByTestId("provider-package-directory").textContent).toBe("Bundled");
    expect(admitted.getByText("acme, acmecloud")).not.toBeNull();
    expect(admitted.getByTestId("provider-package-state").textContent).toBe("Admitted");
    // The digest shows its first 12 hex digits, the whole one in its title.
    const digest = admitted.getByTestId("provider-package-digest");
    expect(digest.textContent).toBe(`${DIGEST.slice(0, 19)}\u2026`);
    expect(digest.getAttribute("title")).toBe(DIGEST);
    // The grants show their source and a count; the members, per engine, sit in a closed disclosure.
    expect(admitted.getByTestId("provider-package-grants-summary").textContent).toBe("Manifest, 2 loosened");
    const detail = admitted.getByTestId("provider-package-grants-detail");
    expect(detail.tagName).toBe("DETAILS");
    expect(detail.hasAttribute("open")).toBe(false);
    expect(within(detail).getByText("acme: agentExecution, sshTunnel")).not.toBeNull();
    expect(admitted.getByTestId("provider-package-native").textContent).toBe("Yes");

    const refused = within(rows[1] as HTMLElement);
    // A package the provider installer fetched shows its registry source beside its directory.
    expect(refused.getByTestId("provider-package-directory").textContent).toBe("Operator (registry)");
    expect(refused.getByTestId("provider-package-state").textContent).toBe("Refused");
    expect(refused.getByTestId("provider-package-refusal").textContent).toBe("PROVIDER_ID_COLLISION (bundled-package)");
    expect(refused.getByTestId("provider-package-digest").textContent).toBe("Not verified");
    expect(refused.getByTestId("provider-package-grants-summary").textContent).toBe("Lock entry, none loosened");
    expect(refused.queryByTestId("provider-package-grants-detail")).toBeNull();
    expect(refused.getByTestId("provider-package-native").textContent).toBe("Not verified");
  });

  test("a package none of whose engines is in use says so, is counted apart, and claims nothing of its grants", async () => {
    const unused: ProviderPackageState = {
      ...ADMITTED,
      name: "@libredb/provider-idle",
      engines: ["acmeidle"],
      state: "not-in-use",
      loosenedClaims: [],
    };
    mockGlobalFetch({
      "/api/admin/providers": {
        json: {
          packages: [ADMITTED, unused, REFUSED_AT_LOCK],
          choice: { source: "variable", types: ["acme"], unknown: [] },
          install: { mode: "off", unavailable: "install-switch-off" },
        } satisfies ProviderPackagesResponse,
      },
    });
    const { findAllByTestId, getByTestId } = await renderTab();

    const rows = (await findAllByTestId("provider-package-row")).map((row) => within(row));
    expect(getByTestId("provider-packages-summary").textContent).toBe("1 admitted, 1 not in use, 1 refused");
    const states = rows.map((row) => within(row.getByTestId("provider-package-state")));
    const badges = ["Admitted", "Not in use", "Refused"].map(
      (label, index) => states[index]?.getByText(label).className,
    );
    expect(new Set(badges).size).toBe(3);
    // Boot compares the grants of a package it imports alone, so nothing is said of what this one's loosen.
    expect(rows[1]?.getByTestId("provider-package-grants-summary").textContent).toBe("Manifest");
    expect(rows[1]?.getByTestId("provider-package-refusal").textContent).toBe("");
  });

  test("a package serving an engine id reserved for another one says so under its state, and no other package does", async () => {
    const reserved: ProviderPackageState = {
      ...ADMITTED,
      directory: "operator",
      name: "acme-reserved",
      grantSource: "lock",
      reservedWithoutLine: [
        { engine: "acme", reservedFor: ["@libredb/provider-acme"] },
        { engine: "acmecloud", reservedFor: ["@libredb/provider-acme", "@libredb/provider-acmecloud"] },
      ],
    };
    const body: ProviderPackagesResponse = {
      packages: [ADMITTED, reserved],
      choice: { source: "none" },
      install: { mode: "off", unavailable: "install-switch-off" },
    };
    mockGlobalFetch({ "/api/admin/providers": { json: body } });
    const { findAllByTestId, getAllByTestId } = await renderTab();

    const rows = await findAllByTestId("provider-package-row");
    expect(getAllByTestId("provider-package-reserved")).toHaveLength(2);
    expect(
      within(rows[1] as HTMLElement)
        .getAllByTestId("provider-package-reserved")
        .map((line) => line.textContent),
    ).toEqual([
      "Serves acme, reserved for @libredb/provider-acme. The next providers lock needs --reserved-engines.",
      "Serves acmecloud, reserved for @libredb/provider-acme and @libredb/provider-acmecloud. The next providers lock needs --reserved-engines.",
    ]);
  });

  test("a failed read shows its status, never an empty list", async () => {
    mockGlobalFetch({ "/api/admin/providers": { status: 500, json: { error: "Internal server error" } } });
    const { getByTestId, queryAllByTestId } = await renderTab();

    await waitFor(() => {
      expect(getByTestId("provider-packages-error").textContent).toBe(
        "The provider packages could not be read (HTTP 500).",
      );
    });
    expect(queryAllByTestId("provider-package-row")).toHaveLength(0);
  });

  test("a request that fails shows the failure", async () => {
    mockGlobalFetch({
      "/api/admin/providers": () => {
        throw new Error("network down");
      },
    });
    const { getByTestId } = await renderTab();

    await waitFor(() => {
      expect(getByTestId("provider-packages-error").textContent).toBe(
        "The provider packages could not be read (network down).",
      );
    });
  });
  test("while the packages load the tab is busy and says so", async () => {
    mockGlobalFetch({ "/api/admin/providers": () => new Promise(() => {}) });
    const { container } = await renderTab();
    expect(container.querySelector('[aria-busy="true"]')?.textContent).toBe("Loading provider packages");
  });

  test("a narrow window shows the state and the refusal under the name, since their columns are out of sight", async () => {
    mockGlobalFetch({
      "/api/admin/providers": {
        json: {
          packages: [ADMITTED, REFUSED_AT_LOCK],
          choice: { source: "none" },
          install: { mode: "off", unavailable: "install-switch-off" },
        },
      },
    });
    const { findAllByTestId } = await renderTab();
    const names = (await findAllByTestId("provider-package-narrow")).map((line) => line.textContent);
    expect(names).toEqual(["Admitted", "RefusedPROVIDER_ID_COLLISION (bundled-package)"]);
  });

  test("a change saved elsewhere on the page reads the packages and the rollout again, and takes nothing away meanwhile", async () => {
    const stub = mockScreenFetch();
    try {
      const body = {
        packages: [ADMITTED],
        choice: { source: "none" },
        install: {
          mode: "store",
          desired: version(2),
          served: { version: 2, digest: DIGEST_TWO },
          failure: null,
          desiredIsEmpty: false,
          bundledInSet: [],
        },
      };
      stub.route("GET /api/admin/providers", () => jsonResponse(200, body));
      const view = await renderTab();
      const heading = await view.findByRole("heading", { name: "Provider packages" });
      const reads = (path: string) => stub.calls.filter((call) => call.path === path).length;
      await waitFor(() => expect(reads("/api/admin/providers/rollout")).toBe(1));
      await act(async () => view.rerender(<ProviderPackagesTab changes={1} onApplied={() => {}} />));
      expect(reads("/api/admin/providers")).toBe(2);
      expect(reads("/api/admin/providers/rollout")).toBe(2);
      // The catalog is the registry's, and no choice changes it.
      expect(reads("/api/admin/providers/catalog")).toBe(1);
      expect(view.getByRole("heading", { name: "Provider packages" })).toBe(heading);
    } finally {
      stub.restore();
    }
  });

  test("off mode says why the install screen is read-only and renders no install control", async () => {
    const body: ProviderPackagesResponse = {
      packages: [ADMITTED],
      choice: { source: "none" },
      install: { mode: "off", unavailable: "install-governance" },
    };
    mockGlobalFetch({ "/api/admin/providers": { json: body } });
    const { findByTestId, queryByRole } = await renderTab();
    expect((await findByTestId("provider-install-unavailable")).textContent).toBe(
      INSTALL_UNAVAILABLE_SENTENCES["install-governance"],
    );
    expect(queryByRole("button")).toBeNull();
    expect(queryByRole("heading", { name: "Catalog" })).toBeNull();
  });

  test("store mode shows the install screen, and an applied plan reads the packages and the screen's state again", async () => {
    const stub = mockScreenFetch();
    // The plan dialog reads the wall clock against the plan's fixed expiry.
    setSystemTime(new Date(BEFORE_PLAN_EXPIRY));
    try {
      const body: ProviderPackagesResponse = {
        packages: [ADMITTED],
        choice: { source: "none" },
        install: {
          mode: "store",
          desired: version(2),
          served: { version: 2, digest: DIGEST_TWO },
          failure: null,
          desiredIsEmpty: false,
          bundledInSet: [],
        },
      };
      stub.route("GET /api/admin/providers", () => jsonResponse(200, body));
      stub.route("POST /api/admin/providers/plans", () => jsonResponse(201, planAnswer()));
      stub.route("POST /api/admin/providers/plans/00000000000000000000000000000001/apply", () =>
        jsonResponse(200, version(3)),
      );
      let applied = 0;
      const { findByRole, getByRole } = await renderTab(() => void applied++);
      fireEvent.click(await findByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
      const dialog = await findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Apply the plan" }));
      await waitFor(() => expect(stub.calls.filter((call) => call.path === "/api/admin/providers").length).toBe(2));
      expect(applied).toBe(1);
      expect(getByRole("heading", { name: "Provider packages" })).not.toBeNull();
    } finally {
      stub.restore();
      setSystemTime();
    }
  });

  test("the catalog's bundled section shows the version this replica's bundled directory holds, never an operator package's", async () => {
    const stub = mockScreenFetch();
    try {
      const body: ProviderPackagesResponse = {
        packages: [ADMITTED, { ...REFUSED_AT_LOCK, name: "@libredb/provider-mqtt", version: "9.9.9" }],
        choice: { source: "none" },
        install: {
          mode: "store",
          desired: version(2),
          served: { version: 2, digest: DIGEST_TWO },
          failure: null,
          desiredIsEmpty: false,
          bundledInSet: [],
        },
      };
      const bundled = {
        rule: BUNDLED_NAME_RULE,
        sentence: "the bundled providers directory holds a package of this name",
      };
      stub.route("GET /api/admin/providers", () => jsonResponse(200, body));
      stub.route("GET /api/admin/providers/catalog", () =>
        jsonResponse(
          200,
          catalogAnswer([
            catalogRow({ name: "@libredb/provider-acme", version: "0.1.4", installable: false, reasons: [bundled] }),
            catalogRow({ name: "@libredb/provider-mqtt", version: "0.1.4", installable: false, reasons: [bundled] }),
          ]),
        ),
      );
      const { findByText } = await renderTab();
      const details = (await findByText("Bundled with this image (2)")).closest("details") as HTMLElement;
      const rows = within(details).getAllByTestId("provider-catalog-bundled-row");
      expect(rows.map((row) => row.querySelectorAll("td")[1]?.textContent)).toEqual([
        "0.1.3",
        "Not among this replica's packages",
      ]);
    } finally {
      stub.restore();
    }
  });
});
