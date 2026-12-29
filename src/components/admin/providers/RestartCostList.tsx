"use client";

import type { RestartCase, RestartCost } from "@/lib/provider-install/restart-cost";

/**
 * What the restart that installs a plan costs here (src/lib/provider-install/restart-cost.ts), one sentence per case the
 * server found from facts the process holds, and the memory the next boot adds. Studio never restarts itself, so this
 * is what the admin weighs before restarting.
 */

const SECRET_NAMES = { jwtSecret: "JWT_SECRET", adminPassword: "ADMIN_PASSWORD" } as const;
const SECRET_EFFECTS = { jwtSecret: "signs every user out", adminPassword: "generates a new admin password" } as const;
const PERSISTENCE = {
  persistent: "the data directory is persistent",
  ephemeral: "the data directory is ephemeral",
  undeclared: "the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE is unset)",
} as const;

function replicas(count: number): string {
  return `${count} ${count === 1 ? "replica" : "replicas"} reported in the last 10 minutes`;
}

function caseSentence(restart: RestartCase): string {
  switch (restart.case) {
    case "auth-secrets-generated": {
      const names = restart.secrets.map((secret) => SECRET_NAMES[secret]).join(" and ");
      const effects = restart.secrets.map((secret) => SECRET_EFFECTS[secret]).join(" and ");
      const verb = restart.secrets.length === 1 ? "was" : "were";
      return `${names} ${verb} generated at first boot and ${PERSISTENCE[restart.dataPersistence]}: a new container ${effects}.`;
    }
    case "openshift-single-replica":
      return "OpenShift sign-in keeps its tokens in server memory and allows one replica: the restart is an outage, and everyone signs in again.";
    case "single-replica":
      return `${replicas(restart.recentReplicas)}: the restart is an outage of one boot plus the install, about ${(restart.installMs / 1000).toFixed(1)} s as this trial measured.`;
    case "unshared-store":
      return "Studio's store is a file on this server that no second replica can share, so this deployment runs one replica.";
    case "agent-local-ledger":
      return "The agent runs on its local ledger, which forbids a second replica.";
    case "rolling-possible":
      return `${replicas(restart.recentReplicas)}, the JWT secret comes from the environment and every replica shares the store: a rolling restart keeps the deployment serving.`;
  }
}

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
