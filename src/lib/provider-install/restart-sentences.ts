/**
 * What a restart does to this deployment, one sentence per case the server found from facts the process holds
 * (./restart-cost.ts). Read by the install screen's plan dialog and by Admin, Engines, so both say it in the same words.
 * Type imports only, since the plan dialog runs in the browser.
 */
import type { AuthSecretOrigins } from "@/lib/auth-bootstrap";
import type { DataPersistence } from "./install-mode";
import type { RestartCase } from "./restart-cost";

const SECRET_NAMES = { jwtSecret: "JWT_SECRET", adminPassword: "ADMIN_PASSWORD" } as const;
const SECRET_EFFECTS = { jwtSecret: "signs every user out", adminPassword: "generates a new admin password" } as const;
const PERSISTENCE = {
  persistent: "the data directory is persistent",
  ephemeral: "the data directory is ephemeral",
  undeclared: "the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE is unset)",
  invalid:
    "the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE holds a value Studio does not know)",
} as const;

type GeneratedSecret = keyof AuthSecretOrigins;

/** What a new container does to `secrets`, which the first start generated into the data directory. */
function generatedSecretsSentence(
  secrets: readonly GeneratedSecret[],
  persistence: DataPersistence | "invalid",
): string {
  const names = secrets.map((secret) => SECRET_NAMES[secret]).join(" and ");
  const effects = secrets.map((secret) => SECRET_EFFECTS[secret]).join(" and ");
  const verb = secrets.length === 1 ? "was" : "were";
  return `${names} ${verb} generated at first boot and ${PERSISTENCE[persistence]}: a new container ${effects}.`;
}

/**
 * The same for the secrets of `origins`, or null where none was generated or where the data directory, which keeps
 * them, is declared persistent.
 */
export function generatedSecrets(origins: AuthSecretOrigins, persistence: DataPersistence | "invalid"): string | null {
  const secrets = (["jwtSecret", "adminPassword"] as const).filter((secret) => origins[secret] === "bootstrap-file");
  return secrets.length === 0 || persistence === "persistent" ? null : generatedSecretsSentence(secrets, persistence);
}

function replicas(count: number): string {
  return `${count} ${count === 1 ? "replica" : "replicas"} reported in the last 10 minutes`;
}

/** The sentence of one case. */
export function caseSentence(restart: RestartCase): string {
  switch (restart.case) {
    case "auth-secrets-generated":
      return generatedSecretsSentence(restart.secrets, restart.dataPersistence);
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
