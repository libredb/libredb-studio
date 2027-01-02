"use client";

import type { RestartCost } from "@/lib/provider-install/restart-cost";
import { caseSentence } from "@/lib/provider-install/restart-sentences";

/**
 * What the restart that installs a plan costs here (src/lib/provider-install/restart-cost.ts), one sentence per case the
 * server found from facts the process holds (./restart-sentences.ts beside it), and the memory the next boot adds. Studio never restarts itself, so this
 * is what the admin weighs before restarting.
 */

function memorySentence({
  packagesAdded,
  bootHeapMb,
  installerPeakMib,
  containerLimit,
}: RestartCost["memory"]): string {
  const added = packagesAdded === 1 ? "1 package added" : `${packagesAdded} packages added`;
  const peak =
    installerPeakMib === null
      ? "its installer's peak for a set this large was never measured"
      : `its installer peaks at about ${installerPeakMib} MiB`;
  let limit: string;
  if (containerLimit.kind === "bytes") {
    limit = `against a container memory limit of ${Math.round(containerLimit.bytes / (1024 * 1024))} MiB`;
  } else if (containerLimit.kind === "unlimited") {
    limit = "with no container memory limit";
  } else {
    limit = "against a container memory limit Studio cannot read";
  }
  return `The next boot adds about ${bootHeapMb.toFixed(1)} MB of boot heap for ${added}, and ${peak}, ${limit}.`;
}

export function RestartCostList({ cost }: { cost: RestartCost }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-fg-secondary">
      {cost.cases.map((restart) => {
        const sentence = caseSentence(restart);
        return <li key={sentence}>{sentence}</li>;
      })}
      <li>{memorySentence(cost.memory)}</li>
    </ul>
  );
}
