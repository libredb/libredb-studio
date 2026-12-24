/**
 * What an administrator should know about the store before relying on settings saved in it: a role with more rights than
 * the store needs, a seed connection that signs in with that role, and a store that may be gone after a restart. What
 * could not be checked is said and never taken for fine. No sentence holds an address, and no warning holds up a save.
 */
import { parse } from "pg-connection-string";
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { dataPersistenceSetting } from "@/lib/provider-install/install-mode";
import { isCredentialReference } from "@/lib/seed/credential-resolver";
import { loadOperatorSources } from "@/lib/seed/operator-loader";
import type { OperatorEntry } from "@/lib/seed/sources/types";
import { storagePoolConfig } from "@/lib/storage/pool-config";
import { storageSharedByReplicas } from "@/lib/storage/provider-type";
import type { SettingsStore } from "@/lib/storage/types";
import type { SettingsWarning } from "./answer";

const WAIT_MS = 2000;

const SEEDS_UNCHECKED: SettingsWarning = {
  id: "seed-role-unchecked",
  sentence: "Studio could not check whether a seed connection signs in with the store's role.",
};

/** Who signs in where. A port nobody wrote is null: which one it stands for is the engine's to say. */
interface SignIn {
  readonly host: string;
  readonly port: string | null;
  readonly user: string;
}

/** What `asked` answers, or a rejection once `waitMs` have passed. */
async function within<T>(asked: Promise<T>, waitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${waitMs} ms`)), waitMs);
  });
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function roleWarning(
  store: Pick<SettingsStore, "storeRoleIsSuperuser"> | null,
  waitMs: number,
): Promise<readonly SettingsWarning[]> {
  const unchecked: SettingsWarning = {
    id: "store-role-unchecked",
    sentence: "Studio could not check the rights of the role in STORAGE_POSTGRES_URL.",
  };
  if (store === null) return [unchecked];
  try {
    if ((await within(store.storeRoleIsSuperuser(), waitMs)) !== true) return [];
  } catch {
    return [unchecked];
  }
  const sentence = "The role in STORAGE_POSTGRES_URL is a superuser. Give the store a role of its own.";
  return [{ id: "store-role", sentence }];
}

/** The store's own sign-in, read as its pool reads it. Throws where the address names no user. */
function storeSignIn(): SignIn {
  const { host, port, user } = parse(storagePoolConfig(process.env.STORAGE_POSTGRES_URL ?? "").connectionString);
  if (!host || !user) throw new Error("STORAGE_POSTGRES_URL names no host or no user");
  return { host, port: port || null, user };
}

/** Whether a seed signs in as `store`; throws where its address cannot be read. */
function signsInAs(store: SignIn, { connection, literal }: OperatorEntry): boolean {
  const { connectionString } = connection;
  let { host, user } = connection;
  let port = connection.port === undefined ? null : String(connection.port);
  if (!literal && [connectionString, host, user].some(isCredentialReference)) {
    throw new Error("The seed's address is read when it is opened");
  }
  if (connectionString) {
    const address = new URL(connectionString);
    if (address.hostname === "") throw new Error("The seed's address names no host");
    host = address.hostname;
    port = address.port || null;
    user = address.username === "" ? user : decodeURIComponent(address.username);
  }
  return (
    host?.toLowerCase() === store.host.toLowerCase() &&
    user?.toLowerCase() === store.user.toLowerCase() &&
    (port === null || store.port === null || port === store.port)
  );
}

async function seedWarnings(waitMs: number): Promise<readonly SettingsWarning[]> {
  const warnings: SettingsWarning[] = [];
  let unchecked = false;
  try {
    const store = storeSignIn();
    const { entries } = await within(loadOperatorSources(), waitMs);
    for (const entry of entries) {
      try {
        if (!signsInAs(store, entry)) continue;
        const sentence = `The seed connection ${entry.connection.name} signs in with the store's role. Give it a role of its own.`;
        warnings.push({ id: "seed-role", sentence });
      } catch {
        unchecked = true;
      }
    }
  } catch {
    unchecked = true;
  }
  return unchecked ? [...warnings, SEEDS_UNCHECKED] : warnings;
}

/** Whether the store, or the key that opens it, lies in a data directory declared not to outlive the container. */
function mayNotLast(): boolean {
  const persistence = dataPersistenceSetting();
  if (!("value" in persistence) || persistence.value !== "ephemeral") return false;
  // The store replicas do not share is a file in that directory.
  if (!storageSharedByReplicas()) return true;
  return !process.env.STORAGE_ENCRYPTION_KEY && authSecretOrigins()?.jwtSecret === "bootstrap-file";
}

/** The warnings for a server that stores settings in `store`, null for one that is known not to answer. */
export async function settingsWarnings(
  store: Pick<SettingsStore, "storeRoleIsSuperuser"> | null,
  waitMs = WAIT_MS,
): Promise<readonly SettingsWarning[]> {
  const last: readonly SettingsWarning[] = mayNotLast()
    ? [
        {
          id: "not-persistent",
          sentence: "Saved settings may not survive: LIBREDB_DATA_PERSISTENCE is ephemeral.",
        },
      ]
    : [];
  // A file is signed in to by nobody.
  if (!storageSharedByReplicas()) return last;
  const roles = await Promise.all([roleWarning(store, waitMs), seedWarnings(waitMs)]);
  return [...roles.flat(), ...last];
}
