/**
 * The install screen in store mode (src/components/admin/providers/ProviderInstallScreen.tsx): the catalog, the
 * rollout and the history with the screen's state above them, and the flows between them: pick a version, wait for the
 * trial or cancel it, confirm a downgrade, read the plan and apply it, plan again when the plan went stale, and revert
 * after a failed boot install naming the digest that failed.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import React from "react";
import { ProviderInstallScreen } from "@/components/admin/providers/ProviderInstallScreen";
import type { InstallStatus } from "@/lib/provider-install/screen";
import {
  BEFORE_PLAN_EXPIRY,
  DIGEST_TWO,
  jsonResponse,
  mockScreenFetch,
  planAnswer,
  version,
  rolloutAnswer,
} from "../../../helpers/provider-install-screen-ui";

let fetchStub: ReturnType<typeof mockScreenFetch>;

beforeEach(() => {
  fetchStub = mockScreenFetch();
  // The plan dialog reads the wall clock against the plan's fixed expiry.
  setSystemTime(new Date(BEFORE_PLAN_EXPIRY));
});

afterEach(() => {
  cleanup();
  fetchStub.restore();
  setSystemTime();
});

type StoreStatus = InstallStatus & { readonly mode: "store" };

const SERVING: StoreStatus = {
  mode: "store",
  desired: version(2),
  served: { version: 2, digest: DIGEST_TWO },
  failure: null,
  desiredIsEmpty: false,
  bundledInSet: [],
};

function posts() {
  return fetchStub.calls.filter((call) => call.method === "POST" && call.path === "/api/admin/providers/plans");
}

async function renderScreen(install: StoreStatus = SERVING, onApplied = mock(() => {})) {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<ProviderInstallScreen changes={0} bundledVersions={{}} install={install} onApplied={onApplied} />);
  });
  await waitFor(() => expect(view.getAllByTestId("provider-catalog-row").length).toBe(1));
  return { ...view, onApplied };
}

describe("ProviderInstallScreen", () => {
  test("shows the state, the catalog, the rollout and the history under their headings", async () => {
    const { getByRole } = await renderScreen();
    for (const name of ["Catalog", "Rollout", "History"]) expect(getByRole("heading", { name })).not.toBeNull();
    expect(getByRole("table", { name: "Replicas" })).not.toBeNull();
    expect(getByRole("table", { name: "Provider set versions" })).not.toBeNull();
  });

  test("a package of the set that Studio ships is named above the catalog and removed from it", async () => {
    const name = "@libredb/provider-acme";
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(
        201,
        planAnswer({ plan: { ...planAnswer().plan, action: "remove", subject: `${name}@0.1.7` }, removal: null }),
      ),
    );
    let view!: ReturnType<typeof render>;
    const bundledInSet = [{ name, setVersion: "0.1.7", bundledVersion: "0.1.6", bundledIsOlder: true }];
    await act(async () => {
      view = render(
        <ProviderInstallScreen
          changes={0}
          bundledVersions={{}}
          install={{ ...SERVING, bundledInSet }}
          onApplied={() => {}}
        />,
      );
    });
    expect(view.getByRole("region", { name: "Studio ships these packages now" })).not.toBeNull();
    fireEvent.click(await view.findByRole("button", { name: `Remove ${name}` }));
    await waitFor(() => expect(view.getByRole("dialog", { name: `Remove ${name}@0.1.7` })).not.toBeNull());
    expect(posts().map((call) => call.body)).toEqual([{ action: "remove", name }]);
  });

  test("installs a version: the trial's wait, the plan, Apply, and the screen told the set changed", async () => {
    let answer: (response: Response) => void = () => {};
    fetchStub.route("POST /api/admin/providers/plans", () => new Promise<Response>((resolve) => (answer = resolve)));
    fetchStub.route("POST /api/admin/providers/plans/00000000000000000000000000000001/apply", () =>
      jsonResponse(200, version(3)),
    );
    const { getByRole, queryByRole, onApplied } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    await waitFor(() => expect(getByRole("status").textContent).toContain("Trying @libredb/provider-redis@0.1.4"));
    expect(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }).hasAttribute("disabled")).toBe(true);
    await act(async () => answer(jsonResponse(201, planAnswer())));
    const dialog = await waitFor(() => getByRole("dialog", { name: "Install @libredb/provider-redis@0.1.4" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply the plan" }));
    await waitFor(() => expect(queryByRole("dialog")).toBeNull());
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  test("Cancel before the server answered stops the trial and says a plan is stored only if the trial had ended", async () => {
    fetchStub.route(
      "POST /api/admin/providers/plans",
      ({ signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const { getByRole } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    fireEvent.click(await waitFor(() => getByRole("button", { name: "Cancel the trial" })));
    await waitFor(() =>
      expect(getByRole("status").textContent).toBe(
        "The trial was cancelled before the server answered. The server stops a trial whose request ends and stores no plan for it; if the trial had already ended, its plan was stored and expires unapplied.",
      ),
    );
  });

  test("a trial the server answers as cancelled says, as the server does, that no plan was stored", async () => {
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(409, {
        error: "The trial was cancelled before it ended, so no plan was stored.",
        reason: "trial-cancelled",
      }),
    );
    const { getByRole, getAllByRole } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    await waitFor(() =>
      expect(getAllByRole("alert")[0]!.textContent).toContain(
        "The trial was cancelled before it ended, so no plan was stored.",
      ),
    );
  });

  test("a downgrade the server asks to confirm is planned again with it confirmed, or not at all", async () => {
    fetchStub.route("POST /api/admin/providers/plans", ({ body }) =>
      (body as { confirmDowngrade?: boolean }).confirmDowngrade === true
        ? jsonResponse(201, planAnswer())
        : jsonResponse(409, {
            error: "Confirm.",
            reason: "downgrade-unconfirmed",
            packages: ["@libredb/provider-redis"],
          }),
    );
    const { getByRole, queryByRole } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    const confirm = await waitFor(() => getByRole("alertdialog", { name: "Plan a downgrade?" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(queryByRole("alertdialog")).toBeNull());
    expect(posts().length).toBe(1);
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    fireEvent.click(await waitFor(() => getByRole("button", { name: "Plan the downgrade" })));
    await waitFor(() => expect(getByRole("dialog", { name: "Install @libredb/provider-redis@0.1.4" })).not.toBeNull());
    expect(posts()[2]?.body).toEqual({
      action: "install",
      name: "@libredb/provider-redis",
      version: "0.1.4",
      confirmDowngrade: true,
    });
  });

  test("a refused plan is shown above the catalog with the server's sentence", async () => {
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(409, {
        error: "A trial is running on this replica; plan again once it has ended.",
        reason: "trial-running",
      }),
    );
    const { getByRole } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    await waitFor(() => expect(getByRole("alert").textContent).toContain("trial-running"));
  });

  test("Plan again after a stale plan makes the same plan again; Cancel closes the plan", async () => {
    fetchStub.route("POST /api/admin/providers/plans", () => jsonResponse(201, planAnswer()));
    fetchStub.route("POST /api/admin/providers/plans/00000000000000000000000000000001/apply", () =>
      jsonResponse(409, {
        error: "The desired set changed since the plan was made; make the plan again.",
        reason: "base-moved",
      }),
    );
    const { getByRole, queryByRole } = await renderScreen();
    fireEvent.click(getByRole("button", { name: "Install @libredb/provider-redis 0.1.4" }));
    const dialog = await waitFor(() => getByRole("dialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply the plan" }));
    fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Plan again" })));
    await waitFor(() => expect(posts().length).toBe(2));
    expect(posts()[1]?.body).toEqual(posts()[0]?.body);
    fireEvent.click(await waitFor(() => within(getByRole("dialog")).getByRole("button", { name: "Cancel" })));
    await waitFor(() => expect(queryByRole("dialog")).toBeNull());
  });

  test("after a failed boot install, Revert plans the newest lower version and the plan names the failed digest", async () => {
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(201, planAnswer({ plan: { ...planAnswer().plan, action: "revert", subject: "version 1" } })),
    );
    const failed: StoreStatus = {
      ...SERVING,
      desired: version(2),
      served: null,
      failure: { failedDigest: DIGEST_TWO, refusals: [{ rule: "install-timeout", sentence: "It timed out." }] },
    };
    const { getByRole, getAllByRole } = await renderScreen(failed);
    const revert = await waitFor(() =>
      within(getAllByRole("alert")[0]!).getByRole("button", { name: "Revert to version 1" }),
    );
    fireEvent.click(revert);
    const dialog = await waitFor(() => getByRole("dialog", { name: "Revert to version 1" }));
    expect(posts()[0]?.body).toEqual({ action: "revert", toVersion: 1 });
    expect(dialog.textContent).toContain(`whose install failed at boot, digest ${DIGEST_TWO.slice(0, 12)}`);
  });

  test("a revert from the history names no failed digest when the boot install did not fail", async () => {
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(201, planAnswer({ plan: { ...planAnswer().plan, action: "revert", subject: "version 1" } })),
    );
    const { getByRole } = await renderScreen();
    fireEvent.click(await waitFor(() => getByRole("button", { name: "Revert to version 1" })));
    const dialog = await waitFor(() => getByRole("dialog", { name: "Revert to version 1" }));
    expect(dialog.textContent).not.toContain("install failed at boot");
  });

  test("after a later apply, Revert targets the version below the failed one, and the plan names no failed digest it does not replace", async () => {
    const DIGEST_THREE = "3".repeat(64);
    fetchStub.route("GET /api/admin/providers/rollout", () =>
      jsonResponse(
        200,
        rolloutAnswer({
          desired: version(3, { digest: DIGEST_THREE }),
          versions: [version(3, { digest: DIGEST_THREE }), version(2), version(1)],
        }),
      ),
    );
    fetchStub.route("POST /api/admin/providers/plans", () =>
      jsonResponse(201, planAnswer({ plan: { ...planAnswer().plan, action: "revert", subject: "version 1" } })),
    );
    // Version 2 failed at boot on this replica; the admin has since applied version 3, which is not yet installed.
    const failed: StoreStatus = {
      ...SERVING,
      desired: version(3, { digest: DIGEST_THREE }),
      served: null,
      failure: { failedDigest: DIGEST_TWO, refusals: [{ rule: "install-timeout", sentence: "It timed out." }] },
    };
    const { getByRole, getAllByRole } = await renderScreen(failed);
    const alert = getAllByRole("alert")[0]!;
    const revert = await waitFor(() => within(alert).getByRole("button", { name: "Revert to version 1" }));
    expect(within(alert).queryByRole("button", { name: "Revert to version 2" })).toBeNull();
    fireEvent.click(revert);
    const dialog = await waitFor(() => getByRole("dialog", { name: "Revert to version 1" }));
    expect(posts()[0]?.body).toEqual({ action: "revert", toVersion: 1 });
    expect(dialog.textContent).not.toContain("install failed at boot");
  });

  test("a failed digest no stored version has, or no failed digest at all, offers no revert", async () => {
    const failed: StoreStatus = {
      ...SERVING,
      desired: version(2),
      served: null,
      failure: { failedDigest: "9".repeat(64), refusals: [] },
    };
    const { getAllByRole } = await renderScreen(failed);
    const alert = getAllByRole("alert")[0]!;
    await waitFor(() => expect(alert.textContent).toContain("No earlier set version exists to revert to"));
    cleanup();
    const unread = await renderScreen({ ...failed, failure: { failedDigest: null, refusals: [] } });
    await waitFor(() =>
      expect(unread.getAllByRole("alert")[0]!.textContent).toContain("No earlier set version exists to revert to"),
    );
  });
});
