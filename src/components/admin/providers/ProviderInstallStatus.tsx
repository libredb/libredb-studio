"use client";

import { Button } from "@/components/ui/button";
import type { InstallStatus } from "@/lib/provider-install/screen";
import { INSTALL_UNAVAILABLE_SENTENCES } from "@/lib/provider-install/screen-sentences";
import { ShortHash, Time } from "./screen-parts";

/**
 * The provider install screen's state (the `install` member of GET /api/admin/providers): in off mode the reason the
 * screen is read-only; in store mode the desired set, the set this replica serves and, when its boot could not install
 * the desired set, that failure with each rule and sentence and the revert to the newest version below the failed one (`revertTarget`).
 */
export function ProviderInstallStatus({
  install,
  revertTarget,
  busy,
  onRevert,
}: {
  install: InstallStatus;
  /** The version a revert offers, null when no lower version exists. */
  revertTarget: number | null;
  busy: boolean;
  onRevert: (version: number) => void;
}) {
  if (install.mode === "off") {
    return (
      <p data-testid="provider-install-unavailable" className="text-sm text-fg-muted">
        {INSTALL_UNAVAILABLE_SENTENCES[install.unavailable]}
      </p>
    );
  }
  const { desired, served, failure } = install;
  if (desired === null) {
    return <p className="text-sm text-fg-muted">No provider set is applied yet: Studio serves its bundled packages.</p>;
  }
  let serving: string;
  if (served === null) {
    serving = `This replica serves the bundled packages alone: restart it to install version ${desired.version}.`;
  } else if (served.version === desired.version) {
    serving = `This replica serves version ${served.version}.`;
  } else {
    serving = `This replica serves version ${served.version}: restart it to install version ${desired.version}.`;
  }
  return (
    <div className="space-y-3 text-sm">
      <p className="text-fg-secondary">
        {`Desired set: version ${desired.version}, applied by ${desired.author} at `}
        <Time iso={desired.createdAt} />. {failure === null && serving}
      </p>
      {failure !== null && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-danger-tint/20 bg-danger-tint/10 p-3 text-danger"
        >
          <p>
            This replica could not install the desired set at boot and serves the bundled packages alone. No boot
            retries: restart after fixing the cause, or revert.
          </p>
          <p>
            {failure.failedDigest === null ? (
              "The server store could not be read at boot."
            ) : (
              <>
                Failed digest: <ShortHash value={failure.failedDigest} />
              </>
            )}
          </p>
          {failure.refusals.length > 0 && (
            <ul className="space-y-1 font-mono text-xs">
              {failure.refusals.map(({ rule, sentence }) => (
                <li key={`${rule}: ${sentence}`}>{`${rule}: ${sentence}`}</li>
              ))}
            </ul>
          )}
          {revertTarget === null ? (
            <p>No earlier set version exists to revert to: remove the failing package from the catalog below.</p>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-hairline-strong dark:border-hairline-strong text-fg"
              disabled={busy}
              onClick={() => onRevert(revertTarget)}
            >
              {`Revert to version ${revertTarget}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
