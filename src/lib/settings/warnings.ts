/**
 * What an administrator should know about the store before relying on settings saved in it: a role with more rights than
 * the store needs, a seed connection that signs in with that role, the key of the store in the same directory as the
 * store, and a store that may be gone after a restart. What could not be checked is said and never taken for fine. No
 * sentence holds an address, and no warning holds up a save.
 */
import path from "node:path";
import { parse } from "pg-connection-string";
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { storageLocation } from "@/lib/data-dir";
import { dataPersistenceSetting } from "@/lib/provider-install/install-mode";
import { isCredentialReference } from "@/lib/seed/credential-resolver";
import { loadOperatorSources } from "@/lib/seed/operator-loader";
import type { OperatorEntry } from "@/lib/seed/sources/types";
import { storagePoolConfig } from "@/lib/storage/pool-config";
import { storageSharedByReplicas } from "@/lib/storage/provider-type";
import { storeFile } from "@/lib/storage/store-file";
import type { SettingsStore } from "@/lib/storage/types";
import type { SettingsWarning } from "./answer";
import { WAIT_MS, within } from "./wait";

const SEEDS_UNCHECKED: SettingsWarning = {
  id: "seed-role-unchecked",
  sentence: "Studio could not check whether a seed connection signs in with the store's role.",
};

const KEY_BESIDE_STORE: SettingsWarning = {
  id: "key-beside-store",
  sentence:
    "The key that opens the store lies in the same directory as the store. Whoever copies that directory can read the saved API key.",
};

/** Who signs in where. A port nobody wrote is null: which one it stands for is the engine's to say. */
interface SignIn {
  readonly host: string;
  readonly port: string | null;
  readonly user: string;
}

/** The sign-in of a seed: null too for a host or a user its address leaves to the driver. */
type SeedSignIn = { readonly [part in keyof SignIn]: SignIn[part] | null };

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

/** What a seed says of its sign-in, null for one that names no server. Throws where its address cannot be read. */
function seedSignIn({ connection, literal }: OperatorEntry): SeedSignIn | null {
  const { connectionString, host, user } = connection;
  if (!literal && [connectionString, host, user].some(isCredentialReference)) {
    throw new Error("The seed's address is read when it is opened");
  }
  if (connectionString) {
    const { hostname, port, username, searchParams } = new URL(connectionString);
    // A driver may take these from the query, and then before what stands in front of it.
    return {
      host: searchParams.has("host") ? null : hostname || null,
      port: searchParams.has("port") ? null : port || null,
      user: searchParams.has("user") ? null : decodeURIComponent(username) || user || null,
    };
  }
  if (!host || !user) return null;
  return { host, port: connection.port === undefined ? null : String(connection.port), user };
}

/** `name` for a comparison. Two spellings of one host, such as a name and its address, are not recognized as one. */
const comparable = (name: string): string => name.toLowerCase().replace(/^\[(.*)\]$/, "$1");

/** Whether a seed may sign in as `store`, null where only what its address leaves open could tell. */
function maySignInAs(store: SignIn, seed: SeedSignIn): boolean | null {
  const differs = (part: keyof SignIn): boolean => {
    const [ours, theirs] = [store[part], seed[part]];
    return ours !== null && theirs !== null && comparable(ours) !== comparable(theirs);
  };
  if (differs("host") || differs("user") || differs("port")) return false;
  return seed.host === null || seed.user === null ? null : true;
}

function seedWarning(store: SignIn, entry: OperatorEntry): readonly SettingsWarning[] {
  const { name } = entry.connection;
  let shares: boolean | null = null;
  try {
    const seed = seedSignIn(entry);
    shares = seed !== null && maySignInAs(store, seed);
  } catch {
    // An address nobody here can read was not checked.
  }
  if (shares === false) return [];
  if (shares === null) {
    const sentence = `Studio could not check whether the seed connection ${name} signs in with the store's role.`;
    return [{ id: "seed-role-unchecked", sentence }];
  }
  const sentence = `The seed connection ${name} may sign in with the store's role. Give it a role of its own.`;
  return [{ id: "seed-role", sentence }];
}

async function seedWarnings(waitMs: number): Promise<readonly SettingsWarning[]> {
  const warnings: SettingsWarning[] = [];
  try {
    const store = storeSignIn();
    const { entries } = await within(loadOperatorSources(), waitMs);
    for (const entry of entries) warnings.push(...seedWarning(store, entry));
  } catch {
    warnings.push(SEEDS_UNCHECKED);
  }
  return warnings;
}

/** Whether the key that opens the store is the one the first start made, which lies in the data directory. */
function keyInDataDirectory(): boolean {
  return !process.env.STORAGE_ENCRYPTION_KEY && authSecretOrigins()?.jwtSecret === "bootstrap-file";
}

/** Whether the store is a file in the data directory, as it is unless a setting of its own names another place. */
function storeInDataDirectory(): boolean {
  // turbopackIgnore: an operator's path, not a project file; storageLocation (src/lib/data-dir.ts) says why. Without it
  // a build on Windows copies the whole checkout into the payload.
  const directory = path.join(/* turbopackIgnore: true */ storageLocation().dataDirectory, path.sep);
  return storeFile()?.startsWith(directory) ?? false;
}

/** Whether the store, or the key that opens it, lies in a data directory declared not to outlive the container. */
function mayNotLast(): boolean {
  const persistence = dataPersistenceSetting();
  if (!("value" in persistence) || persistence.value !== "ephemeral") return false;
  return storeInDataDirectory() || keyInDataDirectory();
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
          sentence:
            "Saved settings may not survive: LIBREDB_DATA_PERSISTENCE is ephemeral. Keep the data directory on a volume that lasts, then set the variable to persistent.",
        },
      ]
    : [];
  // A file is signed in to by nobody.
  if (!storageSharedByReplicas()) {
    return storeInDataDirectory() && keyInDataDirectory() ? [KEY_BESIDE_STORE, ...last] : last;
  }
  const roles = await Promise.all([roleWarning(store, waitMs), seedWarnings(waitMs)]);
  return [...roles.flat(), ...last];
}
