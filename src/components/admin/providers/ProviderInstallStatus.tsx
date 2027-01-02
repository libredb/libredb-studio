"use client";

import { Button } from "@/components/ui/button";
import type { BundledInSet, InstallStatus } from "@/lib/provider-install/screen";
import { INSTALL_UNAVAILABLE_SENTENCES } from "@/lib/provider-install/screen-sentences";
import { ShortHash, Time } from "./screen-parts";

const SHIPPED_HEADING = "provider-install-shipped-heading";

/**
 * The packages of the desired set that Studio ships, each with the version the set pins and the one Studio ships. It
 * speaks of these packages alone, since it also stands below a failed boot and beside a version this replica has not
 * installed yet.
 */
function ShippedNotice({ packages }: { packages: readonly BundledInSet[] }) {
  return (
    <section
      aria-labelledby={SHIPPED_HEADING}
      className="space-y-2 rounded-lg border border-hairline bg-fill p-3 text-fg-secondary"
    >
      <h3 id={SHIPPED_HEADING} className="font-semibold text-fg">
        Studio ships these packages now
      </h3>
      <p>
        The set holds packages that are part of this Studio. Studio uses its own copy of each, with the permissions
        Studio reviewed for it, which can be wider than before. The other packages of the set are not affected.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        {packages.map(({ name, setVersion, bundledVersion, bundledIsOlder }) => (
          <li key={name}>
            <span className="font-mono text-xs">{name}</span>
            {`: the set asks for ${setVersion}, Studio ships ${bundledVersion}.`}
            {bundledIsOlder && " Studio's version is older than the one the set asks for."}
          </li>
        ))}
      </ul>
      <p>
        You do not have to do anything about these packages. Remove, in the catalog below, only takes the package out of
        the set: its engines stay, because Studio ships them. Keep it while a replica still runs an older Studio, or if
        you may go back to one.
      </p>
    </section>
  );
}

/**
 * The provider install screen's state (the `install` member of GET /api/admin/providers): in off mode the reason the
 * screen is read-only; in store mode the desired set, the set this replica serves and, when its boot could not install
 * the desired set, that failure with each rule and sentence and the revert to the newest version below the failed one (`revertTarget`).
 * Below them it names each package of the desired set that Studio ships (`ShippedNotice`).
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
  const { desired, unreadable, served, failure, desiredIsEmpty, bundledInSet } = install;
  if (unreadable !== undefined) {
    return (
      <p className="text-sm text-danger">
        {`Version ${unreadable} cannot be read: a newer Studio wrote it, or it was changed by hand. Nothing can be installed over it. Go back to an earlier version under Engines above; while LIBREDB_ENABLED_PROVIDERS is set, remove it first.`}
      </p>
    );
  }
  if (desired === null) {
    return <p className="text-sm text-fg-muted">No provider set is applied yet: Studio serves its bundled packages.</p>;
  }
  let serving: string;
  if (desiredIsEmpty) {
    serving =
      served === null
        ? `Version ${desired.version} installs no package.`
        : `Version ${desired.version} installs no package. This replica still runs version ${served.version} until it restarts.`;
  } else if (served === null) {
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
      {bundledInSet.length > 0 && <ShippedNotice packages={bundledInSet} />}
    </div>
  );
}
