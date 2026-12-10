/**
 * BigQuery's credential policy, composed over the package's Google sign-in (./google-credentials.ts and
 * ./google-token-source.ts): which credential a connection uses, and when.
 *
 * - A credential in the password field: a service-account key JSON, an authorized-user JSON or an access token,
 *   parsed and used; it needs no server setting.
 * - An external-account JSON (Workload Identity Federation) in the password field: accepted only on a server-written
 *   connection (the open's policy says `managed` and not `literalSeedFile`: a seed file's row not read in literal mode,
 *   a governed connection or a discovered one),
 *   refused by name on any other before any of its other fields is read; it needs no server setting either.
 * - An empty field: refused for a connection a browser sent and for a row of a seed file read in literal mode (the
 *   open's policy says `literalSeedFile`); for an operator seed (the open's policy says `managed`, which Studio's host
 *   states false for every browser-sent connection) refused unless BIGQUERY_SERVER_CREDENTIALS is exactly "true", and
 *   then the server's own identity in ADC order. The resolver passes the open's policy flags it was given, so the
 *   literal-mode flag reaches the gate.
 *
 * The environment is read only through the call's declared reader (`ctx.env`), once per open, into a frozen snapshot
 * of the names the manifest declares (`bigQueryEnvironment`), so a changed environment applies to the next open; the
 * file system, the home directory and the platform are the process's own, read when a connection resolves.
 * BIGQUERY_EMULATOR_HOST is the transport's rule, not this module's: the credential is still resolved under it, and no
 * token is minted.
 *
 * A copy of the legacy provider's policy (src/lib/db/providers/sql/bigquery/credential-policy.ts at 99045ca7a): the
 * legacy read process.env at each connect and handed the token source Studio's transport factory and egress decision;
 * this takes the snapshot, the SDK's transport factory and the call's socket egress lookup.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { createTextTransport, type LookupSource } from "@libredb/provider-sdk/net";
import {
  GOOGLE_ADC_ENV_NAMES,
  type GoogleCredentialIo,
  type GoogleCredentialRules,
  type GoogleCredentialsOf,
  resolveGoogleCredential,
} from "./google-credentials";
import type { GoogleTokenSourceDeps } from "./google-token-source";
import type { AuthEnv, ServerIdentityRecord } from "./server-identity-gate";

const SERVER_CREDENTIALS_ENV = "BIGQUERY_SERVER_CREDENTIALS";
const EMULATOR_HOST_ENV = "BIGQUERY_EMULATOR_HOST";
const TOKEN_RESPONSE_BYTES = 64 * 1024;

export const BIGQUERY_SCOPE = "https://www.googleapis.com/auth/bigquery";

/**
 * Every environment variable the package reads, each declared in the manifest's `runtime.env`: the server-identity
 * opt-in, the emulator's host, and the variables of the ADC chain.
 */
export const BIGQUERY_ENV_NAMES: readonly string[] = Object.freeze([
  SERVER_CREDENTIALS_ENV,
  EMULATOR_HOST_ENV,
  ...GOOGLE_ADC_ENV_NAMES,
]);

const BIGQUERY_KINDS = Object.freeze([
  "service_account",
  "authorized_user",
  "external_account",
  "access_token",
] as const);
type BigQueryKind = (typeof BIGQUERY_KINDS)[number];
/** BigQuery's credentials: a kind another provider lists never reaches this type. */
export type BigQueryCredentials = GoogleCredentialsOf<BigQueryKind | "metadata">;

export const BIGQUERY_CREDENTIAL_SENTENCES = Object.freeze({
  browserEmpty:
    "BigQuery needs a service-account key or an access token in the password field: the server's own credentials are used only for operator-seeded connections",
  seedWithoutOptIn: `BigQuery needs a service-account key in the password field. To use the server's own credentials (ADC or Workload Identity) instead, set ${SERVER_CREDENTIALS_ENV}=true on the server.`,
  literalSeedFile:
    "BigQuery needs a service-account key or an access token in the password field: the server's own credentials are not used for a connection read from a seed file in literal mode (SEED_LITERAL_VALUES)",
});

const S = BIGQUERY_CREDENTIAL_SENTENCES;

/**
 * A letter first, so "." and "..", which encodeURIComponent keeps and which would climb out of /projects/ in a URL
 * path, never pass; then letters, digits, colons (a legacy domain prefix), dots and hyphens.
 */
const PROJECT_ID = /^[a-z][a-z0-9:.-]{0,200}$/i;

/** BigQuery's project id rule: null when the id passes, else the reason. */
export function projectIdRefusal(id: string): string | null {
  return PROJECT_ID.test(id) ? null : "a letter, then at most 200 letters, digits, colons, dots or hyphens";
}

export const BIGQUERY_CREDENTIAL_RULES: GoogleCredentialRules<BigQueryKind> = Object.freeze({
  accepts: BIGQUERY_KINDS,
  quotaProjectRefusal: projectIdRefusal,
  serverIdentity: Object.freeze({
    optIn: SERVER_CREDENTIALS_ENV,
    unmanaged: S.browserEmpty,
    literalSeedFile: S.literalSeedFile,
    withoutOptIn: S.seedWithoutOptIn,
  }),
});

/**
 * The environment of one open: each name of BIGQUERY_ENV_NAMES read once through the call's declared reader, into a
 * frozen record that holds only the names the environment sets.
 *
 * @throws {UndeclaredEnvironmentError} From the reader, for a name the manifest does not declare, which is never read.
 */
export function bigQueryEnvironment(env: EnvReader): AuthEnv {
  const snapshot: Record<string, string> = {};
  for (const name of BIGQUERY_ENV_NAMES) {
    const value = env.get(name);
    if (value !== undefined) snapshot[name] = value;
  }
  return Object.freeze(snapshot);
}

/** The ADC chain's IO over an open's environment snapshot, and the process's own files, home directory and platform. */
export function bigQueryCredentialIo(env: AuthEnv): GoogleCredentialIo {
  return {
    env,
    readFile: (path) => readFileSync(path, "utf8"),
    homeDir: homedir,
    platform: process.platform,
  };
}

export function resolveBigQueryCredential(
  connection: { readonly password?: string } & ServerIdentityRecord,
  io: GoogleCredentialIo,
): BigQueryCredentials {
  return resolveGoogleCredential(connection, BIGQUERY_CREDENTIAL_RULES, io);
}

/**
 * The token source's deps: BigQuery's scope, the wall clock, `createTransport` (the SDK's createTextTransport in
 * production, a test's recording factory otherwise), `lookup`, the call's socket egress lookup the token lane dials
 * through, and `metadataLookup`, the open's metadata egress lookup the metadata lane dials through, or null where the
 * open holds no metadata egress service.
 */
export function bigQueryTokenSourceDeps(
  lookup: LookupSource,
  metadataLookup: LookupSource | null,
  createTransport: GoogleTokenSourceDeps["createTransport"] = createTextTransport,
): GoogleTokenSourceDeps {
  return {
    scope: BIGQUERY_SCOPE,
    maxResponseBytes: TOKEN_RESPONSE_BYTES,
    now: () => Date.now(),
    timeoutSignal: (ms) => AbortSignal.timeout(ms),
    createTransport,
    lookup,
    metadataLookup,
  };
}
