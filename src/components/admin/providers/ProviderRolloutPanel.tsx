"use client";

import { RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FailureNotice, ShortHash, Time } from "./screen-parts";
import type { Loadable, RolloutAnswer, RolloutReplica } from "./screen-types";

/**
 * The rollout of the desired provider set (GET /api/admin/providers/rollout): each replica's report, written at boot and
 * every 60 s, and whether a restart is still required. Studio never restarts itself, so "Restart required" stands
 * until every replica seen in the last ten minutes that has not stopped runs the desired set; a replica not seen for
 * longer is marked so. A replica that shut down gracefully is listed as Stopped, neither served nor failed.
 */

const SUCCESS = "bg-success-tint/10 text-success border border-success-tint/20 text-xs";
const DANGER = "bg-danger-tint/10 text-danger border border-danger-tint/20 text-xs";
const NEUTRAL = "bg-fill-strong text-fg-muted border border-hairline text-xs";

/** Each replica state's badge: its label and its colour. */
const STATE_BADGES: Readonly<Record<RolloutReplica["state"], { readonly label: string; readonly className: string }>> =
  {
    serving: { label: "Serving", className: SUCCESS },
    "install-failed": { label: "Install failed", className: DANGER },
    stopped: { label: "Stopped", className: NEUTRAL },
  };

export function ProviderRolloutPanel({ state, onRefresh }: { state: Loadable<RolloutAnswer>; onRefresh: () => void }) {
  if (state.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-2">
        <span className="sr-only">Loading the rollout</span>
        <Skeleton className="h-9 w-full bg-fill-strong" />
      </div>
    );
  }
  if (state.kind === "failed") {
    return (
      <FailureNotice
        failure={state.failure}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-hairline-strong dark:border-hairline-strong"
            onClick={onRefresh}
          >
            <RotateCw />
            Try again
          </Button>
        }
      />
    );
  }
  const { desired, replicas, restartRequired } = state.answer;
  let summary: React.ReactNode = null;
  if (restartRequired && desired !== null) {
    summary = (
      <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
        <strong>Restart required</strong>
        {`: a replica seen in the last 10 minutes that has not stopped runs another set than version ${desired.version}. Studio never restarts itself: restart the deployment, and each replica installs version ${desired.version} at boot.`}
      </p>
    );
  } else if (desired !== null && replicas.length > 0) {
    summary = (
      <p className="text-sm text-fg-muted">
        {`Every replica seen in the last 10 minutes that has not stopped runs the desired set, version ${desired.version}.`}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex-1">{summary}</div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-hairline-strong dark:border-hairline-strong"
          aria-label="Refresh the rollout"
          onClick={onRefresh}
        >
          <RotateCw />
          Refresh
        </Button>
      </div>
      {replicas.length === 0 ? (
        <p className="text-sm text-fg-muted">No replica has reported yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-hairline bg-panel">
          <Table aria-label="Replicas">
            <TableHeader>
              <TableRow>
                <TableHead>Replica</TableHead>
                <TableHead>Set version</TableHead>
                <TableHead>Digest</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Booted</TableHead>
                <TableHead>Last seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {replicas.map((replica) => (
                <TableRow
                  key={replica.replica}
                  data-testid="provider-replica-row"
                  className={replica.recent ? undefined : "text-fg-muted"}
                >
                  <TableCell className="font-mono text-xs">{replica.replica}</TableCell>
                  <TableCell className="font-mono text-xs">{replica.runningVersion ?? "Bundled only"}</TableCell>
                  <TableCell className="text-xs">
                    {replica.runningDigest === null ? "" : <ShortHash value={replica.runningDigest} />}
                  </TableCell>
                  <TableCell className="text-xs whitespace-normal align-top">
                    <Badge className={STATE_BADGES[replica.state].className}>{STATE_BADGES[replica.state].label}</Badge>
                    {replica.failure !== null && (
                      <ul className="mt-1 space-y-1 font-mono">
                        {replica.failure.refusals.map(({ rule, sentence }) => (
                          <li key={`${rule}: ${sentence}`}>{`${rule}: ${sentence}`}</li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    <Time iso={replica.bootedAt} />
                  </TableCell>
                  <TableCell className="text-xs">
                    <Time iso={replica.seenAt} />
                    {!replica.recent && <div>Not seen for over 10 minutes</div>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
