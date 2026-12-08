/**
 * Snowflake's connection fields as the open reads them, and the seed check that makes the same checks at seed load.
 *
 * The open reads the account, the user, the sign-in method and its credential, then the role, in that order, each
 * refused with its own sentence (`SNOWFLAKE_FIELD_SENTENCES`) before any socket. The seed check, for the function
 * table's slot `/connection/connectionString/seedCheck`, which the package's table exports under the name the manifest
 * states there (`seedCheck`), makes the same checks on a seed entry, skipping a field whose value Studio resolves only
 * after the load (a credential reference).
 *
 * A copy of the legacy provider's `readSettings` (src/lib/db/providers/sql/snowflake/index.ts at fd6431523) and of
 * its seed check `snowflakeLoadRefusals` (src/lib/db/providers/sql/snowflake/connection-string.ts at fd6431523), the
 * account read from the Account field alone and the seed entry read as the SDK hands it.
 */
import type { ConnectionFieldValues, SeedCheckEntry, SeedRefusal } from "@libredb/provider-sdk/calls";
import { snowflakeEndpoint, type SnowflakeEndpoint } from "./account";
import { checkSnowflakeAccount, SNOWFLAKE_FIELD_SENTENCES, SNOWFLAKE_SIGN_IN_DEFAULT } from "./account-host";
import { SnowflakeError } from "./errors";
import { pasteReader } from "./paste";
import { planStatement, renderPlan } from "./plan";
import { snowflakeDeclareFromSample, snowflakeLiteral } from "./sql-writing";

/** The sign-in methods a connection may name. */
const SIGN_IN_METHODS: ReadonlySet<string> = new Set(["keypair", "pat"]);

/** The connection's values the open reads, each refused before any socket. */
export interface SnowflakeSettings {
  readonly endpoint: SnowflakeEndpoint;
  readonly user: string;
  readonly role: string;
  readonly method: "keypair" | "pat";
}

const isBlank = (value: unknown): boolean => typeof value !== "string" || value.trim() === "";

/**
 * A name field as Snowflake should read it: without the whitespace around it, which no unquoted name holds and which
 * Snowflake reads as part of the name, so a trailing space made a registered key, a granted role or an existing
 * warehouse read as absent (SF-012). A quoted name keeps the spaces inside its quotes. A value that is no text reads
 * as absent.
 */
export function unpadded(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

/**
 * The passphrase without the line break a paste or a file read leaves at its end. Only CR and LF are removed: a space
 * may be part of a passphrase, and removing one would open no key that the exact text does not.
 */
export function withoutLineEnd(value: unknown): unknown {
  return typeof value === "string" ? value.replace(/[\r\n]+$/, "") : value;
}

function refuse(sentence: string): never {
  throw new SnowflakeError("config", sentence);
}

/**
 * The account, the user, the sign-in method and its credential, then the role, in that order. An absent method reads
 * as `SNOWFLAKE_SIGN_IN_DEFAULT`, the key pair; a seed can write any other string, which is refused.
 */
export function readSettings(connection: ConnectionFieldValues): SnowflakeSettings {
  const endpoint = snowflakeEndpoint(connection.host);
  if (isBlank(connection.user)) refuse(SNOWFLAKE_FIELD_SENTENCES.userEmpty);
  const method: unknown = connection.authMethod ?? SNOWFLAKE_SIGN_IN_DEFAULT;
  if (typeof method !== "string" || !SIGN_IN_METHODS.has(method)) refuse(SNOWFLAKE_FIELD_SENTENCES.method);
  if (method === "keypair" && isBlank(connection.privateKey)) refuse(SNOWFLAKE_FIELD_SENTENCES.keyEmpty);
  if (method === "pat" && isBlank(connection.password)) refuse(SNOWFLAKE_FIELD_SENTENCES.tokenEmpty);
  if (isBlank(connection.role)) refuse(SNOWFLAKE_FIELD_SENTENCES.roleEmpty);
  return {
    endpoint,
    user: (connection.user as string).trim(),
    role: (connection.role as string).trim(),
    method: method as "keypair" | "pat",
  };
}

/**
 * The seed load's check of a Snowflake entry: the open's checks before any socket (the account by
 * `checkSnowflakeAccount`, then the user, the sign-in method, the credential that method needs and the role), each
 * skipped for a field Studio has not resolved at the load. The key and the token are secrets Studio never hands, so
 * each is read by whether the entry writes it not blank (`nonBlankSecrets`, a reference among them). Every refusal is
 * the open's own sentence, which quotes no value of the entry.
 */
export function snowflakeSeedCheck(entry: SeedCheckEntry): readonly SeedRefusal[] {
  const { fields, unjudged, nonBlankSecrets } = entry;
  const judged = (field: string): boolean => !unjudged.includes(field);
  const found: SeedRefusal[] = [];
  if (judged("host")) {
    const host = fields.host;
    const reading = checkSnowflakeAccount(typeof host === "string" ? host : "");
    if (!reading.ok) found.push({ field: "host", sentence: reading.refusal });
  }
  if (judged("user") && isBlank(fields.user))
    found.push({ field: "user", sentence: SNOWFLAKE_FIELD_SENTENCES.userEmpty });
  if (judged("authMethod")) {
    const method = fields.authMethod ?? SNOWFLAKE_SIGN_IN_DEFAULT;
    if (method !== "keypair" && method !== "pat") {
      found.push({ field: "authMethod", sentence: SNOWFLAKE_FIELD_SENTENCES.method });
    } else if (method === "keypair" && !nonBlankSecrets.includes("privateKey")) {
      found.push({ field: "privateKey", sentence: SNOWFLAKE_FIELD_SENTENCES.keyEmpty });
    } else if (method === "pat" && !nonBlankSecrets.includes("password")) {
      found.push({ field: "password", sentence: SNOWFLAKE_FIELD_SENTENCES.tokenEmpty });
    }
  }
  if (judged("role") && isBlank(fields.role))
    found.push({ field: "role", sentence: SNOWFLAKE_FIELD_SENTENCES.roleEmpty });
  return found;
}

/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Snowflake's one
 * engine exports its seed check, named at `/connection/connectionString/seedCheck`, its paste reader (./paste), named
 * at `/connection/connectionString/paste/reader`, its export's typed literal and VECTOR declaration (./sql-writing),
 * named at `/sqlWriting/export/typedLiteral` and `/sqlWriting/export/declareFromSample`, and its plan's statement
 * function and renderer (./plan), named at `/editor/plan/statement` and `/editor/plan/render`. Studio's host calls each
 * on its server, never through the record.
 */
export const SNOWFLAKE_FUNCTIONS = Object.freeze({
  snowflake: Object.freeze({
    seedCheck: snowflakeSeedCheck,
    pasteReader,
    snowflakeLiteral,
    snowflakeDeclareFromSample,
    planStatement,
    renderPlan,
  }),
});
