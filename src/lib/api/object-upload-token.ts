/**
 * @file The seals of an upload: what one request of the upload route (`POST /api/db/objects/upload`) hands the browser
 * for the next one to send back.
 *
 * A look answers a LOOK token, sealed over the object, by its path and kind, and what was there; a whole and a begin take
 * only that, so what they write to is what the person was shown, and a file whose target changed in between is refused by
 * the provider. A begin answers an UPLOAD token, sealed over the same object, the file's size and the provider's own text
 * for the upload; each part, the finish and the abort take only that, so none can name another object, another size or an
 * upload Studio did not begin. Studio keeps nothing between two requests, so an upload outlives a restart.
 *
 * Both are bound to the server the request resolved (`fingerprint`) and to the Studio session's person, as an edit plan's
 * seal is (./object-edit-plan-token), whose reasons hold here: a forged one would be a true-looking audit row about an
 * object that was never written.
 *
 * The claims are the values themselves, readable by whoever holds the token, since the next request needs them and the
 * browser is not to be asked for them: the object's name, which the person typed, its revision, and the provider's text
 * for the upload, which grants nothing without the connection's credential.
 */
import type { UploadExpected } from "@libredb/provider-sdk/calls";
import { jwtVerify, SignJWT } from "jose";
import type { PlanSealSession } from "@/lib/api/object-edit-plan-token";
import { getJwtSecret } from "@/lib/config/auth-env";
import { sessionPrincipal } from "@/lib/session-principal";

/** A quarter of an hour, as an edit plan's: long enough to read what is replaced and type a connection's name. */
export const LOOK_TOKEN_TTL_SECONDS = 900;

/** Twelve hours: the largest file the default limit admits, over a connection of about 50 KB/s. */
export const UPLOAD_TOKEN_TTL_SECONDS = 12 * 60 * 60;

/**
 * The label the signing key is derived under, HMAC(JWT_SECRET, this label), so neither a session cookie nor another token
 * of this server verifies as an upload's, and neither of these as one of those.
 */
const UPLOAD_KEY_LABEL = "libredb.object-upload.v1";

/** What a look seals: the object, and what was there. */
export interface LookSeal {
  readonly path: readonly string[];
  readonly kind: string;
  readonly expected: UploadExpected;
}

/** What a begin seals: the look's, and the upload it began. */
export interface UploadSeal extends LookSeal {
  /** Studio's own id of the upload, which its audit events and query events share and its place in the limits is held by. */
  readonly id: string;
  /** The file's size in bytes. */
  readonly size: number;
  /** The provider's own text for the upload. */
  readonly upload: string;
}

/** The seals by the token they are sealed in. */
interface Seals {
  readonly look: LookSeal;
  readonly upload: UploadSeal;
}

/** Who a token is for: the server its request resolved, and the Studio session's person. */
export interface UploadSealHolder {
  readonly fingerprint: string;
  readonly session: PlanSealSession;
}

/** What a token that verifies seals, or why it does not verify. */
export type UploadTokenVerdict<Seal> =
  { readonly valid: true; readonly seal: Seal } | { readonly valid: false; readonly reason: string };

const LIFETIMES: Readonly<Record<keyof Seals, number>> = Object.freeze({
  look: LOOK_TOKEN_TTL_SECONDS,
  upload: UPLOAD_TOKEN_TTL_SECONDS,
});

/** Why a token does not verify, by what it seals: another next step each. */
const REASONS: Readonly<Record<keyof Seals, { readonly expired: string; readonly unverified: string }>> = Object.freeze(
  {
    look: {
      expired: "what Studio read of this object is older than a quarter of an hour, so it has to look again",
      unverified: "what Studio read of this object could not be verified, so it has to look again",
    },
    upload: {
      expired: "this upload was begun more than twelve hours ago, so it has to be started again",
      unverified: "this upload could not be verified, so it has to be started again",
    },
  },
);

/** The token of `seal`, a look's or an upload's, for `holder`. */
export async function mintUploadToken<Kind extends keyof Seals>(
  kind: Kind,
  seal: Seals[Kind],
  holder: UploadSealHolder,
  clock: () => number = Date.now,
): Promise<string> {
  const issuedAt = Math.floor(clock() / 1000);
  return new SignJWT({
    seals: kind,
    seal,
    fingerprint: holder.fingerprint,
    principal: sessionPrincipal(holder.session),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + LIFETIMES[kind])
    .sign(await signingKey());
}

/**
 * What `token` seals, where it is one of `kind` this server minted for `holder` and has not expired. A token that was
 * changed, one of the other kind and any other text are told apart only from an expired one: the rest would help a forger.
 */
export async function verifyUploadToken<Kind extends keyof Seals>(
  kind: Kind,
  token: string,
  holder: UploadSealHolder,
  clock: () => number = Date.now,
): Promise<UploadTokenVerdict<Seals[Kind]>> {
  let claims: Record<string, unknown>;
  try {
    const { payload } = await jwtVerify(token, await signingKey(), { currentDate: new Date(clock()) });
    claims = payload;
  } catch (error) {
    const expired = (error as { code?: string }).code === "ERR_JWT_EXPIRED";
    return { valid: false, reason: expired ? REASONS[kind].expired : REASONS[kind].unverified };
  }
  if (claims.seals !== kind) return { valid: false, reason: REASONS[kind].unverified };
  if (claims.fingerprint !== holder.fingerprint) {
    return { valid: false, reason: "this upload was prepared on a different connection" };
  }
  if (claims.principal !== sessionPrincipal(holder.session)) {
    return { valid: false, reason: "this upload was prepared in another Studio session" };
  }
  // The signature is this server's, so the seal is what `mintUploadToken` was handed.
  return { valid: true, seal: claims.seal as Seals[Kind] };
}

/** HMAC(JWT_SECRET, label), derived per call, for the reason ./object-edit-plan-token gives: no key outlives a rotated secret. */
async function signingKey(): Promise<Uint8Array> {
  const raw = getJwtSecret().slice().buffer as ArrayBuffer;
  const base = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", base, new TextEncoder().encode(UPLOAD_KEY_LABEL)));
}
