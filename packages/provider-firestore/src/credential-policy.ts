/**
 * Firestore's credential policy, composed over the package's Google sign-in (./google): which credential a connection
 * uses, and when.
 *
 * - FIRESTORE_EMULATOR_HOST set (server environment only): every connection talks to that emulator, a credential in
 *   the field is refused, and nothing else is read, FIRESTORE_SERVER_CREDENTIALS included.
 * - A credential in the field: it is parsed and used.
 * - An empty field: refused for a connection a browser sent and for a row of a seed file read in literal mode
 *   (SEED_LITERAL_VALUES, the open policy's `literalSeedFile`); for an operator seed (the open policy's `managed`,
 *   which Studio's host sets false on every browser-sent connection) refused unless FIRESTORE_SERVER_CREDENTIALS is
 *   exactly "true", and then the server's own identity in ADC order.
 */
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { validateHost, validatePort } from "@libredb/provider-sdk/net";
import { ENV } from "./constants";
import { type GoogleCredentialRules, type GoogleCredentials, resolveGoogleCredential } from "./google/credentials";
import type { ServerIdentityPolicy } from "./google/server-identity";
import { DatabaseConfigError } from "./kinds";
import { projectIdRefusal } from "./names";
import type { FirestoreSeams } from "./seams";

export interface EmulatorAddress {
  /** URL form: lower case, an IPv6 address in brackets. */
  readonly host: string;
  readonly port: number;
  /** `http://host:port`. */
  readonly origin: string;
  /** `host:port`, as the sentences name it. */
  readonly display: string;
}

export type FirestoreAuth =
  | { readonly mode: "emulator"; readonly emulator: EmulatorAddress }
  | { readonly mode: "google"; readonly credentials: GoogleCredentials };

export const FIRESTORE_CREDENTIAL_SENTENCES = Object.freeze({
  browserEmpty:
    "Paste a service-account key JSON, an authorized-user JSON or an access token: the server's own Google identity is used only for operator-seeded connections",
  seedWithoutOptIn: `Set ${ENV.serverCredentials}=true on the server to let this seeded connection use the server's own Google identity, or set ${ENV.emulatorHost} on the server to an emulator's host:port, which sends every Firestore connection of this server to that emulator`,
  literalSeedFile:
    "Paste a service-account key JSON, an authorized-user JSON or an access token: the server's own Google identity is not used for a connection read from a seed file in literal mode (SEED_LITERAL_VALUES)",
  emulatorCredential: (display: string) =>
    `This server sends every Firestore connection to the emulator at ${display} (${ENV.emulatorHost}): clear the credential field, or ask the operator to unset the variable`,
  emulatorHost: `${ENV.emulatorHost} must be host:port or [ipv6]:port with no scheme, such as 127.0.0.1:8080`,
});

const S = FIRESTORE_CREDENTIAL_SENTENCES;

export const FIRESTORE_CREDENTIAL_RULES: GoogleCredentialRules = Object.freeze({
  quotaProjectRefusal: projectIdRefusal,
  serverIdentity: Object.freeze({
    optIn: ENV.serverCredentials,
    unmanaged: S.browserEmpty,
    literalSeedFile: S.literalSeedFile,
    withoutOptIn: S.seedWithoutOptIn,
  }),
});

/** `host:port` or `[ipv6]:port`: no scheme, no path, no user, a port always. */
const EMULATOR_HOST = /^(\[[^\]]+\]|[^:[\]/@?#\s]+):(\d{1,5})$/;

export function parseEmulatorHost(value: string): EmulatorAddress {
  const match = EMULATOR_HOST.exec(value.trim());
  if (match === null) throw new DatabaseConfigError(S.emulatorHost);
  const refusal = () => new DatabaseConfigError(S.emulatorHost);
  const host = validateHost(match[1], refusal);
  const port = validatePort(match[2], refusal);
  return { host, port, origin: `http://${host}:${port}`, display: `${host}:${port}` };
}

/**
 * The emulator FIRESTORE_EMULATOR_HOST names; null when it is unset or blank; a malformed value is refused.
 * The one place the mode is decided: resolveFirestoreAuth and the provider's constructor both call it.
 */
export function emulatorAddressOf(env: EnvReader): EmulatorAddress | null {
  const value = env.get(ENV.emulatorHost)?.trim();
  return value ? parseEmulatorHost(value) : null;
}

/**
 * The connection's auth from its credential field and the call's open policy.
 *
 * @throws {DatabaseConfigError} When the emulator host is malformed, a credential is pasted while the emulator serves
 * every connection, or the Google sign-in refuses the credential or the server identity.
 */
export function resolveFirestoreAuth(
  credential: string | undefined,
  policy: ServerIdentityPolicy,
  seams: FirestoreSeams,
): FirestoreAuth {
  const password = credential?.trim() ?? "";
  const emulator = emulatorAddressOf(seams.env);
  if (emulator !== null) {
    if (password !== "") throw new DatabaseConfigError(S.emulatorCredential(emulator.display));
    return { mode: "emulator", emulator };
  }
  return {
    mode: "google",
    credentials: resolveGoogleCredential(password, policy, FIRESTORE_CREDENTIAL_RULES, seams),
  };
}
