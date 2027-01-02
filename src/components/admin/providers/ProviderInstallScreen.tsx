"use client";

import { useState } from "react";
import type { InstallStatus } from "@/lib/provider-install/screen";
import { DowngradeConfirm } from "./DowngradeConfirm";
import { PendingPlan } from "./PendingPlan";
import { ProviderCatalogTable } from "./ProviderCatalogTable";
import { ProviderInstallStatus } from "./ProviderInstallStatus";
import { ProviderPlanDialog } from "./ProviderPlanDialog";
import { ProviderRolloutPanel } from "./ProviderRolloutPanel";
import { ProviderSetHistory } from "./ProviderSetHistory";
import type { ScreenFailure } from "./screen-answer";
import { FailureNotice } from "./screen-parts";
import type { PlanAnswer, PlanRequestBody } from "./screen-types";
import { useProviderInstall } from "./use-provider-install";

/**
 * The provider install screen in store mode (docs/PROVIDER_HOST.md, "Installing from the admin screen"): the screen's
 * state, the verified catalog to plan from, the rollout of the desired set and its history to revert from. One plan at
 * a time: while its trial runs the wait is shown with Cancel; a downgrade the server asks to confirm is confirmed or
 * dropped; the plan opens in a dialog that applies it; a refused plan is shown above the catalog. A revert after a
 * failed boot install names the digest that failed.
 */

type Open =
  | { readonly kind: "plan"; readonly answer: PlanAnswer; readonly body: PlanRequestBody; readonly subject: string }
  | {
      readonly kind: "downgrade";
      readonly packages: readonly string[];
      readonly body: PlanRequestBody;
      readonly subject: string;
    };

type Notice = { readonly kind: "failed"; readonly failure: ScreenFailure } | { readonly kind: "cancelled" };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = `provider-install-${title.toLowerCase()}-heading`;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h3 id={id} className="text-base font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function ProviderInstallScreen({
  bundledVersions,
  install,
  changes,
  onApplied,
}: {
  /** The version of each package Studio's bundled providers directory holds, by name. */
  bundledVersions: Readonly<Record<string, string>>;
  install: InstallStatus & { readonly mode: "store" };
  /** How many choices of engines were saved on the page, each a version the rollout shows. */
  changes: number;
  /** A set version was applied: the screen's state is read again. */
  onApplied: () => void;
}) {
  const controller = useProviderInstall(true, changes, onApplied);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = controller.pending !== null || open !== null;

  async function startPlan(body: PlanRequestBody, subject: string) {
    setOpen(null);
    setNotice(null);
    const outcome = await controller.plan(body, subject);
    if (outcome.kind === "plan") setOpen({ kind: "plan", answer: outcome.answer, body, subject });
    else if (outcome.kind === "downgrade") setOpen({ kind: "downgrade", packages: outcome.packages, body, subject });
    else setNotice(outcome.kind === "failed" ? { kind: "failed", failure: outcome.failure } : { kind: "cancelled" });
  }

  const plan = (body: PlanRequestBody, subject: string) => void startPlan(body, subject);
  const revert = (version: number) => plan({ action: "revert", toVersion: version }, `version ${version}`);

  const { rollout } = controller;
  const desired = install.desired;
  const failedDigest = install.failure?.failedDigest ?? null;
  // The revert after a failed boot install goes below the version that failed, not below the desired one: an admin may
  // have applied a later version since, and the newest one below that could be the failed one itself.
  let revertTarget: number | null = null;
  if (rollout.kind === "ready" && failedDigest !== null) {
    const failed = rollout.answer.versions.find(({ digest }) => digest === failedDigest);
    if (failed !== undefined) {
      const lower = rollout.answer.versions.filter(({ version }) => version < failed.version);
      revertTarget = lower.length === 0 ? null : Math.max(...lower.map(({ version }) => version));
    }
  }
  // A revert replaces the failed set only while that set is still the desired one.
  const replacesFailed = failedDigest !== null && desired?.digest === failedDigest ? failedDigest : null;

  return (
    <div className="space-y-8">
      <ProviderInstallStatus install={install} revertTarget={revertTarget} busy={busy} onRevert={revert} />
      {controller.pending !== null && (
        <PendingPlan
          subject={controller.pending.subject}
          startedAt={controller.pending.startedAt}
          onCancel={controller.cancelPlan}
        />
      )}
      {notice?.kind === "failed" && <FailureNotice failure={notice.failure} />}
      {notice?.kind === "cancelled" && (
        <output className="block text-sm text-fg-muted">
          The trial was cancelled before the server answered. The server stops a trial whose request ends and stores no
          plan for it; if the trial had already ended, its plan was stored and expires unapplied.
        </output>
      )}
      <Section title="Catalog">
        <ProviderCatalogTable
          bundledVersions={bundledVersions}
          bundledInSet={install.bundledInSet}
          state={controller.catalog}
          busy={busy}
          onPlan={plan}
          onRefresh={controller.refreshCatalog}
        />
      </Section>
      <Section title="Rollout">
        <ProviderRolloutPanel state={rollout} onRefresh={controller.refreshRollout} />
      </Section>
      <Section title="History">
        {rollout.kind === "ready" && (
          <ProviderSetHistory
            versions={rollout.answer.versions}
            unreadableVersions={rollout.answer.unreadableVersions}
            desiredVersion={desired?.version ?? null}
            busy={busy}
            onRevert={revert}
          />
        )}
      </Section>
      {open?.kind === "downgrade" && (
        <DowngradeConfirm
          packages={open.packages}
          onCancel={() => setOpen(null)}
          onConfirm={() => plan({ ...open.body, confirmDowngrade: true } as PlanRequestBody, open.subject)}
        />
      )}
      {open?.kind === "plan" && (
        <ProviderPlanDialog
          answer={open.answer}
          replacesFailed={open.body.action === "revert" ? replacesFailed : null}
          onApply={async () => {
            const failure = await controller.apply(open.answer);
            if (failure === null) setOpen(null);
            return failure;
          }}
          onReplan={() => plan(open.body, open.subject)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
