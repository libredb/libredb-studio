// Where a connection's secrets live in SecretStorage (part 2, "Secrets"): one entry per connection id and secret path,
// keyed "connection/<id>/<path>".
// Which paths are secret comes only from P7's classification maps, at the three levels walkSecretFields covers, so the
// host side names no secret field and a field LibreDB classifies secret later joins with no change here. A field an
// engine declares for itself is a root path whose class only the engine's engines/list answer gives
// (`EngineField.declared`), so the setting's load, which reads no catalog, checks such a path by its form alone
// (`isDeclaredFieldPath`) and an open checks its class (`openRefusal` in profile.ts).
import type { ConnectionRecordMember } from "@libredb/provider-sdk/manifest";
import {
  type FieldClass,
  CONNECTION_FIELDS as SECRET_CLASS,
  SSH_TUNNEL_FIELDS,
  SSL_FIELDS,
} from "@/lib/storage/secret-fields";

/** What a connection id is (part 2's schema pattern): it keys the setting entry, the secrets, the child's registry and the editor bindings. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const KEY_PREFIX = "connection/";

/** An object, not null and not an array: what an entry, an ssl setting or a container a path is written into must be. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** walkSecretFields' three levels: the root, then the ssl and sshTunnel containers, each with its own map. */
const LEVELS: readonly { container?: "ssl" | "sshTunnel"; map: Readonly<Record<string, FieldClass>> }[] = [
  { map: SECRET_CLASS },
  { container: "ssl", map: SSL_FIELDS },
  { container: "sshTunnel", map: SSH_TUNNEL_FIELDS },
];

/** The secret field names of one level's map. */
function secretsOf(map: Readonly<Record<string, FieldClass>>): string[] {
  return Object.keys(map).filter((key) => map[key] === "secret");
}

/** A level's path prefix: "" at the root, "ssl." or "sshTunnel." below it. */
function prefixOf(container: string | undefined): string {
  return container === undefined ? "" : `${container}.`;
}

/** Every path P7's classification maps call secret, at the three levels walkSecretFields covers: the root, "ssl." and "sshTunnel.". */
export const SECRET_PATHS: ReadonlySet<string> = new Set(
  LEVELS.flatMap(({ container, map }) => secretsOf(map).map((key) => `${prefixOf(container)}${key}`)),
);

/**
 * The form of a field an engine declares for itself, the SDK schema's `$defs.declaredFieldName` pattern, which a unit
 * test holds equal to the schema's.
 */
export const DECLARED_FIELD_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;

/**
 * The members of a stored connection that are no connection field (the SDK schema's `$defs.connectionRecordMember`),
 * which no engine declares as a field of its own. Keyed by the SDK's type, so a member it gains or loses fails the
 * typecheck here.
 */
const RECORD_MEMBERS: Readonly<Record<ConnectionRecordMember, true>> = Object.freeze({
  id: true,
  name: true,
  type: true,
  createdAt: true,
  color: true,
  environment: true,
  group: true,
  ssl: true,
  sshTunnel: true,
  queryTimeout: true,
  skipObjectScan: true,
  readOnly: true,
  managed: true,
  seedId: true,
  agentUser: true,
  agentPassword: true,
  agentReadRoots: true,
  mcp: true,
  agentColumnValues: true,
  roles: true,
  literal: true,
  kubernetesSecret: true,
  sharedWithNonAdminRoles: true,
  access: true,
  grantLevel: true,
  secretFields: true,
});

/**
 * Whether `path` can name a field an engine declares for itself, the names the SDK's validator admits
 * (`declared-field-reserved`): a root path of the declared form that is none of Studio's connection fields (every
 * member P7's root map classifies, the read roots among them), no member of a stored connection, and no name of
 * Object.prototype.
 */
export function isDeclaredFieldPath(path: string): boolean {
  return (
    DECLARED_FIELD_NAME.test(path) &&
    !Object.hasOwn(SECRET_CLASS, path) &&
    !Object.hasOwn(RECORD_MEMBERS, path) &&
    !(path in Object.prototype)
  );
}

/** The secret paths a record carries as keys, whatever their values (rule 9 refuses "" and non-strings too, which the walk skips). */
export function secretPathsIn(record: Readonly<Record<string, unknown>>): string[] {
  const paths: string[] = [];
  for (const { container, map } of LEVELS) {
    const holder = container === undefined ? record : record[container];
    // A container that is not an object holds no path.
    if (!isPlainObject(holder)) continue;
    for (const key of secretsOf(map)) if (Object.hasOwn(holder, key)) paths.push(`${prefixOf(container)}${key}`);
  }
  return paths;
}

/** "connection/<id>/<path>"; throws Error('"<id>" is not a connection id.') off ID_PATTERN. */
export function secretKey(id: string, path: string): string {
  if (!ID_PATTERN.test(id)) throw new Error(`"${id}" is not a connection id.`);
  return `${KEY_PREFIX}${id}/${path}`;
}

/** The id of a key of the form "connection/<id>/<non-empty rest>", else undefined. */
export function idOfSecretKey(key: string): string | undefined {
  if (!key.startsWith(KEY_PREFIX)) return undefined;
  const rest = key.slice(KEY_PREFIX.length);
  // An id holds no "/", so the first one ends it.
  const slash = rest.indexOf("/");
  if (slash === -1 || slash === rest.length - 1) return undefined;
  const id = rest.slice(0, slash);
  return ID_PATTERN.test(id) ? id : undefined;
}
