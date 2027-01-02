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

/** A desired set that names a package, none of which Studio ships. */
const NOTHING_MORE = { desiredIsEmpty: false, bundledInSet: [] } as const;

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
        install={{ mode: "store", desired: null, served: null, failure: null, ...NOTHING_MORE }}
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
        install={{ mode: "store", desired, served: { version: 2, digest: DIGEST_TWO }, failure: null, ...NOTHING_MORE }}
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
        install={{ mode: "store", desired, served: { version: 1, digest: DIGEST_ONE }, failure: null, ...NOTHING_MORE }}
        revertTarget={1}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(older.container.textContent).toContain("This replica serves version 1: restart it to install version 2.");
    cleanup();
    const bundled = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired, served: null, failure: null, ...NOTHING_MORE }}
        revertTarget={1}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(bundled.container.textContent).toContain(
      "This replica serves the bundled packages alone: restart it to install version 2.",
    );
  });

  test("a desired set that names no package asks for no restart to install it", () => {
    const text = (served: { version: number; digest: string } | null) => {
      const { container } = render(
        <ProviderInstallStatus
          install={{
            mode: "store",
            desired: version(2),
            served,
            failure: null,
            desiredIsEmpty: true,
            bundledInSet: [],
          }}
          revertTarget={null}
          busy={false}
          onRevert={() => {}}
        />,
      );
      const { textContent } = container;
      cleanup();
      return textContent;
    };
    expect(text(null)).toEndWith("Version 2 installs no package.");
    // It can hold a choice of engines, so the sentence claims nothing of what is served after the restart.
    expect(text({ version: 1, digest: DIGEST_ONE })).toEndWith(
      "Version 2 installs no package. This replica still runs version 1 until it restarts.",
    );
  });

  test("a newest version that cannot be read is named, with where to go back", () => {
    const { container } = render(
      <ProviderInstallStatus
        install={{ mode: "store", desired: null, unreadable: 3, served: null, failure: null, ...NOTHING_MORE }}
        revertTarget={null}
        busy={false}
        onRevert={() => {}}
      />,
    );
    expect(container.textContent).toBe(
      "Version 3 cannot be read: a newer Studio wrote it, or it was changed by hand. Nothing can be installed over it. Go back to an earlier version under Engines above; while LIBREDB_ENABLED_PROVIDERS is set, remove it first.",
    );
  });

  test("names each package Studio ships in place of the set's, with both versions, and says when Studio's is older", () => {
    const install = {
      mode: "store",
      desired: version(2),
      served: { version: 2, digest: DIGEST_TWO },
      failure: null,
      desiredIsEmpty: false,
      bundledInSet: [
        {
          name: "@libredb/provider-acme",
          setVersion: "0.1.7",
          bundledVersion: "0.1.6",
          bundledIsOlder: true,
        },
        {
          name: "@libredb/provider-redis",
          setVersion: "0.1.4",
          bundledVersion: "0.1.5",
          bundledIsOlder: false,
        },
      ],
    } as const;
    const props = { revertTarget: null, busy: false, onRevert: () => {} };
    const { getByRole, queryByRole, rerender } = render(<ProviderInstallStatus install={install} {...props} />);
    const notice = () => getByRole("region", { name: "Studio ships these packages now" });
    const paragraphs = [
      "The set holds packages that are part of this Studio. Studio uses its own copy of each, with the permissions Studio reviewed for it, which can be wider than before. The other packages of the set are not affected.",
      "You do not have to do anything about these packages. Remove, in the catalog below, only takes the package out of the set: its engines stay, because Studio ships them. Keep it while a replica still runs an older Studio, or if you may go back to one.",
    ];
    const noticeParagraphs = () => [...notice().querySelectorAll("p")].map((paragraph) => paragraph.textContent);
    expect(noticeParagraphs()).toEqual(paragraphs);
    expect([...notice().querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "@libredb/provider-acme: the set asks for 0.1.7, Studio ships 0.1.6. Studio's version is older than the one the set asks for.",
      "@libredb/provider-redis: the set asks for 0.1.4, Studio ships 0.1.5.",
    ]);
    // The notice claims nothing of the other packages' install, so it holds beside a failed boot and before a restart.
    const failure = { failedDigest: DIGEST_TWO, refusals: [] };
    rerender(<ProviderInstallStatus install={{ ...install, served: null, failure }} {...props} />);
    expect(noticeParagraphs()).toEqual(paragraphs);
    rerender(<ProviderInstallStatus install={{ ...install, bundledInSet: [] }} {...props} />);
    expect(queryByRole("region")).toBeNull();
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
          ...NOTHING_MORE,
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
        install={{
          mode: "store",
          desired: version(1),
          served: null,
          failure: { failedDigest: null, refusals: [] },
          ...NOTHING_MORE,
        }}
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
          ...NOTHING_MORE,
        }}
        revertTarget={1}
        busy
        onRevert={() => {}}
      />,
    );
    expect(getByRole("button", { name: "Revert to version 1" }).hasAttribute("disabled")).toBe(true);
  });
});
