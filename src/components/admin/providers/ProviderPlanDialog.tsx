"use client";

import { useState } from "react";
import { TypedConfirmField } from "@/components/typed-confirm";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { PlanClaims } from "./PlanClaims";
import { PlanRemovalWarning, removalNeedsTypedName } from "./PlanRemovalWarning";
import { RestartCostList } from "./RestartCostList";
import type { ScreenFailure } from "./screen-answer";
import { FailureNotice, ShortHash, Time } from "./screen-parts";
import type { PlanAnswer, PlanReport } from "./screen-types";

/**
 * A plan before it is applied: what the installer's trial found, the claims the set leaves restrictive, what the
 * restart that installs it costs and, for a removal, the connections it leaves without an engine, or that none goes away
 * since Studio ships the package. A package of the set that Studio ships is shown as not installed. The dialog is the
 * confirmation: Apply writes the next set version, disabled for a trial that refused the set and for a plan past its
 * expiry, and a removal that names any connection, or cannot tell, asks for the package's short name typed first. A
 * refused apply stays here, next to the button, with "Plan again" where planning again is what fixes it.
 */

const TITLES = {
  install: (subject: string) => `Install ${subject}`,
  upgrade: (subject: string) => `Change to ${subject}`,
  remove: (subject: string) => `Remove ${subject}`,
  revert: (subject: string) => `Revert to ${subject}`,
} as const;

const OUTCOMES = { passed: "Passed", refused: "Refused", "not-judged": "Not judged" } as const;

/** What the trial did with `pkg`, in words. */
function outcomeText({ outcome, bundledVersion }: PlanReport["packages"][number]): string {
  return outcome === "bundled" ? `Not installed: Studio ships ${bundledVersion}` : OUTCOMES[outcome];
}

/** The refusals of an apply that planning again resolves. */
const REPLAN_REASONS = new Set(["base-moved", "plan-expired", "plan-missing"]);

const PACKAGE_PREFIX = "@libredb/provider-";

function megabytes(bytes: number | null): string {
  return bytes === null ? "" : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function yesNo(value: boolean | null): string {
  if (value === null) return "";
  return value ? "Yes" : "No";
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}

export function ProviderPlanDialog({
  answer,
  replacesFailed = null,
  now = Date.now,
  onApply,
  onReplan,
  onClose,
}: {
  answer: PlanAnswer;
  /** The digest of the desired set this replica could not install at boot, which a revert replaces. */
  replacesFailed?: string | null;
  /** The clock the plan's expiry is read against. */
  now?: () => number;
  /** Applies the plan; resolves to the refusal, or null once it is applied. */
  onApply: () => Promise<ScreenFailure | null>;
  onReplan: () => void;
  onClose: () => void;
}) {
  const { plan, report, claims, restartCost, removal } = answer;
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ScreenFailure | null>(null);
  const [typed, setTyped] = useState(false);
  const returnFocus = useReturnFocus();
  const expired = now() >= Date.parse(plan.expiresAt);
  const trialRefused = report.outcome !== "would-write";
  const removing = plan.action === "remove";
  const askName = removing && removal !== null && removalNeedsTypedName(removal);
  const shortName = plan.subject.slice(PACKAGE_PREFIX.length, plan.subject.lastIndexOf("@"));
  const applicable = !expired && !trialRefused && (!askName || typed);

  async function apply() {
    setBusy(true);
    const failure = await onApply();
    setBusy(false);
    setRefused(failure);
  }

  const replan = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="border-hairline-strong dark:border-hairline-strong"
      onClick={onReplan}
    >
      Plan again
    </Button>
  );
  const seconds = (report.timing.durationMs / 1000).toFixed(1);
  const catalog = report.catalog.newest?.version ?? "unknown";
  const tried = `The installer tried the set against catalog ${catalog} in ${seconds} s`;
  const nothingToInstall = report.packages.every(({ outcome }) => outcome === "bundled");
  let trial = `${tried}: it would install it.`;
  if (trialRefused) trial = `${tried}.`;
  else if (nothingToInstall) trial = "This set has nothing to install.";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto border-hairline-strong bg-surface sm:max-w-3xl"
        {...returnFocus}
      >
        <DialogHeader>
          <DialogTitle className="text-fg">{TITLES[plan.action](plan.subject)}</DialogTitle>
          <DialogDescription className="text-fg-tertiary">
            {`Planned from set version ${plan.baseVersion} by ${plan.author}. `}
            {expired ? (
              <span className="text-danger">
                The plan expired at <Time iso={plan.expiresAt} />; plan again to apply it.
              </span>
            ) : (
              <span>
                It can be applied until <Time iso={plan.expiresAt} />.
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {replacesFailed !== null && (
            <p className="text-sm text-warning">
              This revert replaces the desired set whose install failed at boot, digest{" "}
              <ShortHash value={replacesFailed} />.
            </p>
          )}
          <Section title="Trial">
            <p className="text-sm text-fg-secondary">{trial}</p>
            {trialRefused && (
              <FailureNotice
                failure={{
                  status: null,
                  reason: null,
                  sentence: "The trial refused this set, so the plan cannot be applied.",
                  refusals: report.refusals,
                  reasons: [],
                  packages: [],
                  installerOutput: [],
                }}
              />
            )}
            {report.packages.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-hairline">
                <Table aria-label="Packages of the planned set">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Package</TableHead>
                      <TableHead>Version</TableHead>
                      <TableHead>Trial</TableHead>
                      <TableHead>Engines</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Native addon</TableHead>
                      <TableHead>Integrity</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.packages.map((pkg) => (
                      <TableRow key={pkg.name}>
                        <TableCell className="font-mono text-xs">{pkg.name}</TableCell>
                        <TableCell className="font-mono text-xs">{pkg.version}</TableCell>
                        <TableCell className="text-xs">{outcomeText(pkg)}</TableCell>
                        <TableCell className="font-mono text-xs">{pkg.engines?.join(", ") ?? ""}</TableCell>
                        <TableCell className="text-xs">{megabytes(pkg.unpackedSize)}</TableCell>
                        <TableCell className="text-xs">{yesNo(pkg.native)}</TableCell>
                        <TableCell className="text-xs">
                          <ShortHash value={pkg.integrity} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Section>
          {removing && (
            <Section title="Connections">
              {removal === null ? (
                <p className="text-sm text-fg-secondary">
                  No engine goes away: Studio ships this package, so its connections keep opening before and after the
                  restart.
                </p>
              ) : (
                <PlanRemovalWarning removal={removal} />
              )}
            </Section>
          )}
          <Section title="Claims left restrictive">
            <PlanClaims claims={claims} />
          </Section>
          <Section title="Restart cost">
            <p className="text-sm text-fg-muted">
              Studio never restarts itself: the plan takes effect when the deployment restarts.
            </p>
            <RestartCostList cost={restartCost} />
          </Section>
          {askName && <TypedConfirmField expected={shortName} match="exact" onMatchChange={setTyped} />}
          {expired && !trialRefused && replan}
          {refused !== null && (
            <FailureNotice
              failure={refused}
              action={refused.reason !== null && REPLAN_REASONS.has(refused.reason) ? replan : undefined}
            />
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!applicable || busy}
            className={
              removing
                ? "bg-danger-solid text-white hover:bg-danger-solid-hover"
                : "bg-brand-solid text-white hover:bg-brand-solid-hover"
            }
            onClick={() => void apply()}
          >
            {busy ? <Spinner aria-hidden /> : null}
            {removing ? "Remove the package" : "Apply the plan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
