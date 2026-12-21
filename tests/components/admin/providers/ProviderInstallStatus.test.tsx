/**
 * The install screen's state line (src/components/admin/providers/ProviderInstallStatus.tsx): in off mode the reason
 * the screen is read-only, as the server words it; in store mode the desired set, what this replica serves, and a
 * failed boot install with its failed digest, each rule and sentence, and the revert it offers.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import React from "react";
import { ProviderInstallStatus } from "@/components/admin/providers/ProviderInstallStatus";
import { INSTALL_UNAVAILABLE_SENTENCES } from "@/lib/provider-install/screen-sentences";
import { DIGEST_ONE, DIGEST_TWO, version } from "../../../helpers/provider-install-screen-ui";

afterEach(() => {
  cleanup();
});

describe("ProviderInstallStatus", () => {
  test("off mode says why the screen is read-only, for each reason, and offers nothing", () => {
    for (const reason of ["install-governance", "install-local-storage", "install-switch-off"] as const) {
      const { container, queryByRole } = render(
        <ProviderInstallStatus
          install={{ mode: "off", unavailable: reason }}
          revertTarget={null}
          busy={false}
          onRevert={() => {}}
        />,
      );
      expect(container.textContent).toBe(INSTALL_UNAVAILABLE_SENTENCES[reason]);
      expect(queryByRole("button")).toBeNull();
      cleanup();
    }
  });

  test("store mode with no set applied says Studio serves its bundled packages", () => {
    const { container } = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired: null, served: null, failure: null }}
        revertTarget={null}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(container.textContent).toBe("No provider set is applied yet: Studio serves its bundled packages.");
  });

  test("names the desired set and the set this replica serves, and says when a restart installs the desired one", () => {
    const desired = version(2, { author: "alice" });
    const { container } = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired, served: { version: 2, digest: DIGEST_TWO }, failure: null }}
        revertTarget={1}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(container.textContent).toContain("Desired set: version 2, applied by alice at");
    expect(container.textContent).toContain("This replica serves version 2.");
    cleanup();
    const older = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired, served: { version: 1, digest: DIGEST_ONE }, failure: null }}
        revertTarget={1}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(older.container.textContent).toContain("This replica serves version 1: restart it to install version 2.");
    cleanup();
    const bundled = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired, served: null, failure: null }}
        revertTarget={1}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(bundled.container.textContent).toContain(
      "This replica serves the bundled packages alone: restart it to install version 2.",
    );
  });

  test("a failed boot install is an alert with the failed digest, each rule and sentence, and the revert to the newest lower version", () => {
    const onRevert = mock(() => {});
    const { getByRole } = render(
      <ProviderInstallStatus
        install={{
          mode: "store",
          desired: version(2),
          served: null,
          failure: {
            failedDigest: DIGEST_TWO,
            refusals: [{ rule: "install-timeout", sentence: "The install timed out." }],
          },
        }}
        revertTarget={1}
        busy={false}
        onRevert={onRevert}
      />,
    );
    const alert = getByRole("alert");
    expect(alert.textContent).toContain(
      "This replica could not install the desired set at boot and serves the bundled packages alone. No boot retries: restart after fixing the cause, or revert.",
    );
    expect(alert.textContent).toContain(`Failed digest: ${DIGEST_TWO.slice(0, 12)}`);
    expect(alert.textContent).toContain("install-timeout: The install timed out.");
    fireEvent.click(getByRole("button", { name: "Revert to version 1" }));
    expect(onRevert).toHaveBeenCalledWith(1);
  });

  test("with no lower version to revert to, or a store unread at boot, it says so; a revert is not offered while a plan runs", () => {
    const { getByRole, queryByRole, rerender } = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired: version(1), served: null, failure: { failedDigest: null, refusals: [] } }}
        revertTarget={null}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(getByRole("alert").textContent).toContain("The server store could not be read at boot.");
    expect(getByRole("alert").textContent).toContain(
      "No earlier set version exists to revert to: remove the failing package from the catalog below.",
    );
    expect(queryByRole("button")).toBeNull();
    rerender(
      <ProviderInstallStatus
        install={{
          mode: "store",
          desired: version(2),
          served: null,
          failure: { failedDigest: DIGEST_TWO, refusals: [] },
        }}
        revertTarget={1}
        busy
        onRevert={() => {}}
      />,
    );
    expect(getByRole("button", { name: "Revert to version 1" }).hasAttribute("disabled")).toBe(true);
  });
});
