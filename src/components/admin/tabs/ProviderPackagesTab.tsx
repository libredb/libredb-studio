"use client";

import { useEffect, useState } from "react";
import { ProviderInstallScreen } from "@/components/admin/providers/ProviderInstallScreen";
import { ProviderInstallStatus } from "@/components/admin/providers/ProviderInstallStatus";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ProviderPackagesResponse } from "@/app/api/admin/providers/route";
import { appFetch } from "@/lib/config/base-path";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";

const SUCCESS = "bg-success-tint/10 text-success border border-success-tint/20 text-xs";
const DANGER = "bg-danger-tint/10 text-danger border border-danger-tint/20 text-xs";
const NEUTRAL = "bg-fill text-fg-muted border border-hairline text-xs";

const STATE_BADGES: Record<ProviderPackageState["state"], { readonly label: string; readonly className: string }> = {
  admitted: { label: "Admitted", className: SUCCESS },
  "not-in-use": { label: "Not in use", className: NEUTRAL },
  refused: { label: "Refused", className: DANGER },
};

function StateBadge({ pkg: { state } }: { pkg: ProviderPackageState }) {
  return <Badge className={STATE_BADGES[state].className}>{STATE_BADGES[state].label}</Badge>;
}

const refusalText = ({ code, rule }: NonNullable<ProviderPackageState["refusal"]>) => `${code} (${rule})`;

/** What a package the lock's read refused shows where only a verified package has a value. */
const NOT_VERIFIED = "Not verified";

const DIRECTORY_LABELS: Record<ProviderPackageState["directory"], string> = {
  bundled: "Bundled",
  operator: "Operator",
};

/** The directory a package came from, and the registry source of one the provider installer fetched. */
function directoryText(pkg: ProviderPackageState): string {
  const directory = DIRECTORY_LABELS[pkg.directory];
  return pkg.source === "registry" ? `${directory} (registry)` : directory;
}

const GRANT_SOURCE_LABELS: Record<ProviderPackageState["grantSource"], string> = {
  manifest: "Manifest",
  lock: "Lock entry",
};

/**
 * The grant source and how many grant members its engines' grants loosen, or that none is loosened; the source alone of
 * a package that is not in use, whose grants boot did not compare.
 */
function grantsSummary(pkg: ProviderPackageState): string {
  if (pkg.state === "not-in-use") return GRANT_SOURCE_LABELS[pkg.grantSource];
  const loosened = pkg.loosenedClaims.reduce((count, { claims }) => count + claims.length, 0);
  return `${GRANT_SOURCE_LABELS[pkg.grantSource]}, ${loosened === 0 ? "none" : loosened} loosened`;
}

/** The characters of a digest the table shows: its algorithm and first 12 hex digits; the whole one is its title. */
const SHOWN_DIGEST_LENGTH = "sha256:".length + 12;

function shortDigest(digest: string): string {
  return digest.length > SHOWN_DIGEST_LENGTH ? `${digest.slice(0, SHOWN_DIGEST_LENGTH)}\u2026` : digest;
}

function nativeText(nativeAddon: boolean | null): string {
  if (nativeAddon === null) return NOT_VERIFIED;
  return nativeAddon ? "Yes" : "No";
}

/** The answer of a read: the packages and the install screen's state, or why the read failed. */
type Read = ProviderPackagesResponse | { readonly failure: string } | null;

/**
 * The provider packages the server's boot admitted, left out or refused (GET /api/admin/providers): per package its directory
 * with the registry source of one the provider installer fetched, its lock entry's name, version and engine ids, its
 * digest, its state with each engine id it serves that is reserved for another package, the code and rule of its
 * refusal, its grant source with the grant members its grants loosen, and whether it holds a native addon. Read once:
 * boot decides them once per process, and again after a provider set version is applied. A failed read is shown with its status, never as
 * an empty list. Which engines are in use and why is said above it, by the card of the same page (EnginesCard).
 *
 * Below them, the provider install screen (src/components/admin/providers/): in off mode the reason it is read-only,
 * with no install control; in store mode the catalog, the plans, the rollout and the history.
 */
export function ProviderPackagesTab({
  changes,
  onApplied,
}: {
  /** How many choices of engines were saved on the page: each is a version of the set shown here, which is read again. */
  changes: number;
  /** A set version was applied here. */
  onApplied: () => void;
}) {
  const [read, setRead] = useState<Read>(null);
  const [reload, setReload] = useState(0);

  // An answer that lands after unmount sets nothing.
  useEffect(() => {
    let ignore = false;

    async function load() {
      let next: Read;
      try {
        const res = await appFetch("/api/admin/providers");
        next = res.ok ? ((await res.json()) as ProviderPackagesResponse) : { failure: `HTTP ${res.status}` };
      } catch (error) {
        next = { failure: error instanceof Error ? error.message : String(error) };
      }
      if (!ignore) setRead(next);
    }

    void load();
    return () => {
      ignore = true;
    };
  }, [reload, changes]);

  if (read === null) {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading provider packages</span>
        <Skeleton className="h-6 w-48 bg-fill-strong" />
        <Skeleton className="h-9 w-full bg-fill-strong" />
      </div>
    );
  }

  if ("failure" in read) {
    return (
      <p data-testid="provider-packages-error" className="text-sm text-danger">
        {`The provider packages could not be read (${read.failure}).`}
      </p>
    );
  }

  const countOf = (counted: ProviderPackageState["state"]) =>
    read.packages.filter(({ state }) => state === counted).length;
  const unused = countOf("not-in-use");
  const { install } = read;
  return (
    <div className="space-y-10">
      <section aria-labelledby="provider-packages-heading" className="space-y-4">
        <div className="space-y-1">
          <h2 id="provider-packages-heading" className="text-lg font-semibold text-fg">
            Provider packages
          </h2>
          <p data-testid="provider-packages-summary" className="text-xs text-fg-muted">
            {`${countOf("admitted")} admitted, ${unused === 0 ? "" : `${unused} not in use, `}${countOf("refused")} refused`}
          </p>
        </div>
        <div className="rounded-xl border border-hairline bg-panel overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Package</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Directory</TableHead>
                <TableHead>Engines</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Refusal</TableHead>
                <TableHead>Grants</TableHead>
                <TableHead>Native addon</TableHead>
                <TableHead>Digest</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {read.packages.map((pkg) => (
                <TableRow key={`${pkg.directory}:${pkg.name}`} data-testid="provider-package-row">
                  <TableCell className="font-mono text-xs">
                    {pkg.name}
                    {/* The columns of these two are out of sight there. */}
                    <div data-testid="provider-package-narrow" className="mt-1 space-y-1 whitespace-normal sm:hidden">
                      <StateBadge pkg={pkg} />
                      {pkg.refusal !== null && <p className="break-words text-danger">{refusalText(pkg.refusal)}</p>}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{pkg.version}</TableCell>
                  <TableCell data-testid="provider-package-directory" className="text-xs">
                    {directoryText(pkg)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{pkg.engines.join(", ")}</TableCell>
                  <TableCell data-testid="provider-package-state">
                    <StateBadge pkg={pkg} />
                    {pkg.reservedWithoutLine.map(({ engine, reservedFor }) => (
                      <p
                        key={engine}
                        data-testid="provider-package-reserved"
                        className="mt-1 w-56 text-xs whitespace-normal text-warning"
                      >
                        {`Serves ${engine}, reserved for ${reservedFor.join(" and ")}. The next providers lock needs --reserved-engines.`}
                      </p>
                    ))}
                  </TableCell>
                  <TableCell data-testid="provider-package-refusal" className="font-mono text-xs">
                    {pkg.refusal === null ? "" : refusalText(pkg.refusal)}
                  </TableCell>
                  <TableCell className="text-xs whitespace-normal align-top">
                    <span data-testid="provider-package-grants-summary">{grantsSummary(pkg)}</span>
                    {pkg.loosenedClaims.length > 0 && (
                      <details data-testid="provider-package-grants-detail" className="mt-1">
                        <summary className="cursor-pointer text-fg-muted">Loosened members</summary>
                        <ul className="mt-1 space-y-1">
                          {pkg.loosenedClaims.map(({ engine, claims }) => (
                            <li key={engine} className="font-mono">{`${engine}: ${claims.join(", ")}`}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </TableCell>
                  <TableCell data-testid="provider-package-native" className="text-xs">
                    {nativeText(pkg.nativeAddon)}
                  </TableCell>
                  <TableCell
                    data-testid="provider-package-digest"
                    className="font-mono text-xs whitespace-nowrap"
                    title={pkg.digest ?? undefined}
                  >
                    {pkg.digest === null ? NOT_VERIFIED : shortDigest(pkg.digest)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <section aria-labelledby="provider-set-heading" className="space-y-4">
        <h2 id="provider-set-heading" className="text-lg font-semibold text-fg">
          Provider set
        </h2>
        {install.mode === "store" ? (
          <ProviderInstallScreen
            bundledVersions={Object.fromEntries(
              read.packages
                .filter(({ directory }) => directory === "bundled")
                .map(({ name, version }) => [name, version]),
            )}
            install={install}
            changes={changes}
            onApplied={() => {
              setReload((value) => value + 1);
              onApplied();
            }}
          />
        ) : (
          <ProviderInstallStatus install={install} revertTarget={null} busy={false} onRevert={() => {}} />
        )}
      </section>
    </div>
  );
}
