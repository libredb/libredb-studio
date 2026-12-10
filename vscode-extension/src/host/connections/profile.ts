// A connection profile: one entry of the libredb.connections setting, which holds no secret (part 2, "The
// libredb.connections setting"), its load validation, its open check against the engine's engines/list answer, and its
// split from and join to the WireConnection the child takes, both through P7's walker under the classes Studio grants
// the fields the engine declares for itself, so the host never names a secret field.
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE } from "@/lib/db/type-id-sentences";
import {
  type DeclaredFieldClasses,
  secretFieldValues,
  withoutSecretFields,
  withSecretFieldValues,
} from "@/lib/storage/secret-fields";
import type { ConnectionEnvironment, SSLMode } from "@/lib/types";
import type { EngineForm, WireConnection } from "../../protocol";
import { ID_PATTERN, isDeclaredFieldPath, isPlainObject, SECRET_PATHS, secretPathsIn } from "./secret-keys";

/** A valid libredb.connections entry: a WireConnection's public fields, plus the paths of the secrets it keeps in SecretStorage. */
export type ProfileEntry = WireConnection & { secretFields?: readonly string[] };

export type ProfileItem =
  | { kind: "valid"; entry: ProfileEntry }
  /** id once rule 3 passed, name once rule 4 passed. */
  | { kind: "invalid"; reason: string; id?: string; name?: string };

/** Every SSLMode as a key, so a mode missing here or one SSLMode does not have fails the typecheck. */
const SSL_MODE_KEYS: Readonly<Record<SSLMode, true>> = {
  disable: true,
  require: true,
  "verify-system": true,
  "verify-ca": true,
  "verify-full": true,
};

/** The five SSLMode values. */
export const SSL_MODES: readonly SSLMode[] = Object.freeze(Object.keys(SSL_MODE_KEYS) as SSLMode[]);

/**
 * Every ConnectionEnvironment as a key, so an environment missing here or one the type does not have fails the
 * typecheck. production is the one the run gate reads: there every statement it asks about asks for the name.
 */
const ENVIRONMENT_KEYS: Readonly<Record<ConnectionEnvironment, true>> = {
  production: true,
  staging: true,
  development: true,
  local: true,
  other: true,
};

/** The five ConnectionEnvironment values, which the manifest's libredb.connections schema declares. */
export const ENVIRONMENTS: readonly ConnectionEnvironment[] = Object.freeze(
  Object.keys(ENVIRONMENT_KEYS) as ConnectionEnvironment[],
);

/** Part 2 "Validation at load", rules 1 to 10, in that order; the first rule an element breaks is its reason. */
export function readProfiles(raw: unknown): ProfileItem[] {
  if (!Array.isArray(raw)) {
    return [
      {
        kind: "invalid",
        reason: "libredb.connections in your user settings is not an array, so LibreDB lists no connection from it.",
      },
    ];
  }
  const seen = new Set<string>();
  return raw.map((element, index) => readEntry(element, index + 1, seen));
}

/** Rules 2 to 10 for the element at 1-based position n; seen holds the ids earlier elements gave. */
function readEntry(element: unknown, n: number, seen: Set<string>): ProfileItem {
  if (!isPlainObject(element)) {
    return { kind: "invalid", reason: `Entry ${n} of libredb.connections is not an object.` };
  }
  const { id, name } = element;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    return {
      kind: "invalid",
      reason: `Entry ${n} of libredb.connections has no id of 1 to 64 letters, digits, _ or -.`,
    };
  }
  // No id on the repeat: removing by it would also remove the earlier entry and delete its secrets.
  if (seen.has(id)) {
    return { kind: "invalid", reason: `Entry ${n} of libredb.connections repeats the id ${id} of an earlier entry.` };
  }
  seen.add(id);
  if (typeof name !== "string" || name.trim() === "") {
    return { kind: "invalid", reason: `The connection ${id} has no name.`, id };
  }
  const reason = refusalOf(element, name);
  if (reason !== undefined) return { kind: "invalid", reason, id, name };
  // Every other key passes through unchanged, so an entry a newer version wrote still opens.
  return { kind: "valid", entry: element as unknown as ProfileEntry };
}

/** Rules 5 to 10 for an element whose id and name are usable: the first one it breaks, else undefined. */
function refusalOf(entry: Record<string, unknown>, name: string): string | undefined {
  const { type, createdAt, port, ssl, environment, secretFields } = entry;
  // Whether a type names an engine is the current backend's engines/list answer, which the Connections tree reads
  // (BackendCatalog), so load refuses only a type that is not text, by Studio's FND-1 sentences. Any text passes as
  // given, and an open of a type the backend does not serve answers the backend's refusal by name.
  if (type === undefined || type === null || type === "") return ABSENT_TYPE_SENTENCE;
  if (typeof type !== "string") return MALFORMED_TYPE_SENTENCE;
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) {
    return `The connection ${name} has no createdAt date.`;
  }
  if (port !== undefined && !(typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535)) {
    return `The connection ${name} has a port that is not a whole number from 1 to 65535.`;
  }
  if (ssl !== undefined && !(isPlainObject(ssl) && SSL_MODES.some((mode) => mode === ssl.mode))) {
    return `The connection ${name} has an ssl setting whose mode is not disable, require, verify-system, verify-ca or verify-full.`;
  }
  // Refused rather than read as not production: "Production" would otherwise silently ask for no name.
  if (environment !== undefined && !ENVIRONMENTS.some((known) => known === environment)) {
    return `The connection ${name} has an environment that is not production, staging, development, local or other.`;
  }
  // Refused rather than moved: a value in user settings has already travelled with Settings Sync.
  const secret = secretPathsIn(entry)[0];
  if (secret !== undefined) return removeSecretSentence(secret);
  if (secretFields !== undefined && !holdsSecretFields(entry, secretFields)) {
    return `The connection ${name} lists in secretFields a path that is not a distinct secret field it can hold.`;
  }
  return undefined;
}

/** Rule 9's sentence, and the open's for a field the engine's grants call secret: the path, never the value. */
function removeSecretSentence(path: string): string {
  return `Remove ${path} from this connection in your user settings: LibreDB keeps secrets in VS Code's secret storage and asks for them when it connects.`;
}

/**
 * Whether secretFields is an array of distinct secret paths, each of whose container the entry has as an object:
 * withSecretFieldValues throws at open on a path whose container is missing. A root path that can name a field an
 * engine declares for itself (`isDeclaredFieldPath`) is admitted too, since load reads no catalog: whether the entry's
 * engine stores it as secret is the open's check (`openRefusal`).
 */
function holdsSecretFields(entry: Record<string, unknown>, secretFields: unknown): boolean {
  if (!Array.isArray(secretFields) || new Set(secretFields).size !== secretFields.length) return false;
  return secretFields.every((path) => {
    if (typeof path !== "string") return false;
    if (isDeclaredFieldPath(path)) return true;
    if (!SECRET_PATHS.has(path)) return false;
    // A root path holds no dot; a nested one is its container, a dot and a field name.
    const dot = path.indexOf(".");
    return dot === -1 || isPlainObject(entry[path.slice(0, dot)]);
  });
}

/**
 * The class Studio grants each field `form`'s engine declares for itself, as engines/list lists it, in the engine's
 * order: what the split, the join and the open check read a connection of the engine under. Empty for an engine that
 * declares none.
 */
export function classesOf(form: EngineForm): DeclaredFieldClasses {
  return form.fields.flatMap(({ name, declared }) =>
    declared === null ? [] : [{ field: name, class: declared.class }],
  );
}

/** The root keys `record` holds, whatever their values, that `classes` call secret, in the classes' order. */
function declaredSecretsIn(record: Readonly<Record<string, unknown>>, classes: DeclaredFieldClasses): string[] {
  return classes.flatMap(({ field, class: storedAs }) =>
    storedAs === "secret" && Object.hasOwn(record, field) ? [field] : [],
  );
}

/**
 * Why `entry`, a valid profile, cannot be opened as a connection of `form`'s engine, or undefined: checked against the
 * classes the engine's current engines/list answer grants, before any secret is asked for or anything is sent. A key
 * of the setting the classes call secret, whatever its value, is refused with rule 9's sentence; a path of
 * secretFields that is neither one of P7's secret paths nor a field the classes call secret is refused by name. Both
 * hold a connection saved under other grants: nothing is moved between the setting and SecretStorage, since a value in
 * the setting has already travelled with Settings Sync, and the person removes the connection and adds it again.
 */
export function openRefusal(entry: ProfileEntry, form: EngineForm): string | undefined {
  const classes = classesOf(form);
  const secret = declaredSecretsIn(entry, classes)[0];
  if (secret !== undefined) return removeSecretSentence(secret);
  const stray = (entry.secretFields ?? []).find(
    (path) => !SECRET_PATHS.has(path) && !classes.some((each) => each.field === path && each.class === "secret"),
  );
  if (stray === undefined) return undefined;
  return `The connection ${entry.name} lists ${stray} in secretFields, which ${form.label} does not store as a secret: remove the connection and add it again.`;
}

/**
 * What connection/test and connection/open carry: the entry without secretFields, with the secrets written at their
 * paths, a declared field's where `classes` call it secret.
 */
export function toWireConnection(
  entry: ProfileEntry,
  secrets: Readonly<Record<string, string>>,
  classes: DeclaredFieldClasses,
): WireConnection {
  const connection = { ...entry };
  delete connection.secretFields;
  return withSecretFieldValues(connection, secrets, classes);
}

/**
 * Splits a connection into the setting's entry and its non-empty secrets, a declared field's where `classes` call it
 * secret; throws if a secret key would stay in the entry.
 */
export function toEntry(
  connection: WireConnection,
  classes: DeclaredFieldClasses,
): { entry: ProfileEntry; secrets: Record<string, string> } {
  const secrets = secretFieldValues(connection, classes);
  const entry: ProfileEntry = withoutSecretFields(connection, classes);
  // The walk skips an empty value, which would stay in the setting as a secret key.
  const left = [...secretPathsIn(entry), ...declaredSecretsIn(entry, classes)][0];
  if (left !== undefined) throw new Error(`${left} is a secret field and cannot be saved in the setting.`);
  const paths = Object.keys(secrets);
  return { entry: paths.length === 0 ? entry : { ...entry, secretFields: paths }, secrets };
}
