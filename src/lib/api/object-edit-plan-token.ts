/**
 * @file The seal that makes a plan UNFORGEABLE while leaving it READABLE (#789 Phase 3, ruling 1a as
 * adjudicated: "opaque" means sealed, not unreadable).
 *
 * What forging buys, stated honestly, because the next reader will otherwise reduce this to
 * "arbitrary SQL execution", find it is already possible, and delete the check. On a SQL engine it
 * buys nothing against the database: MEASURED through the product with three controls, a
 * `user`-role session created and dropped a function through `POST /api/db/query`, both with an
 * inline caller-supplied connection carrying superuser credentials and with a managed seed
 * connection whose roles admit `*`. What it buys is a LIE IN THE AUDIT: the apply route records
 * the object path, the kind and the strategy and may never record the statement, so a forged plan
 * would write a true-looking row about an object that was never touched. And on the key-value engine of the
 * day-one set the premise does not hold at all: that measurement covers SQL engines, so for the one non-SQL engine
 * in that set this may be a genuinely new capability and the token is a real boundary.
 */
import { SignJWT, jwtVerify } from "jose";
import { sessionPrincipal } from "@/lib/session-principal";
import { getJwtSecret } from "@/lib/config/auth-env";
import type { ObjectEditPlan } from "@/lib/db/types";
import { sha256Hex } from "@/lib/api/utf16-digest";

/**
 * Fifteen minutes, carried as the JWS `exp` so `jose` owns the clock, with one measured basis and
 * one honest limit.
 *
 * The basis: the provider cache evicts on 30 idle minutes (`IDLE_TIMEOUT_MS` in `src/lib/db/idle-sweep.ts`), so a plan
 * cannot ordinarily outlive its issuing provider by much. The limit: a reconnect can replace the
 * instance sooner, which is why a `connection`-scoped revision needs more than a TTL and does not
 * ship. Five minutes was considered and rejected: the browser probe opened a real 975,134-character
 * definition rendering 13,009 lines, and a reader who spends six minutes on that diff and then
 * presses Apply must not meet a dead end. The TTL bounds REPLAY and is not the lost-update
 * protection, which is the revision.
 */
export const PLAN_TOKEN_TTL_SECONDS = 900;

/**
 * The label the signing key is derived under, and the whole of what makes a session cookie not a
 * plan token: the key is HMAC(JWT_SECRET, this label), so neither credential verifies as the other.
 * Changing this string invalidates every plan token in flight, which is the intended cost of a `v2`
 * if the claim set ever changes shape.
 */
const PLAN_KEY_LABEL = "libredb.object-edit.plan.v1";

/**
 * The plan's top-level fields, driven explicitly so a new one cannot join the type without joining
 * the walk. The line below fails to COMPILE when it does.
 */
export const PLAN_FIELDS = [
  "planVersion",
  "planId",
  "issuedAt",
  "connectionFingerprint",
  "type",
  "path",
  "kind",
  "partId",
  "strategy",
  "unit",
  "session",
  "revision",
  "consequences",
] as const;
type PlanFieldsAreExhaustive = Exclude<keyof ObjectEditPlan, (typeof PLAN_FIELDS)[number]> extends never ? true : never;
const planFieldsAreExhaustive: PlanFieldsAreExhaustive = true;
// Read once so the constant is not dead: the assignment above is the check, and this keeps the
// unused-variable rule from deleting it.
void planFieldsAreExhaustive;

/**
 * Every leaf of the plan, as `{ path, value }`, walked in a DETERMINISTIC order at every depth.
 *
 * NEVER `JSON.stringify`: key order surviving a `JSON.parse`/`JSON.stringify` round trip is a V8
 * behaviour rather than a contract, and this product is already measured re-spelling a payload on a
 * round trip (`1.0E30` becomes `1e+30` and map key order changes on the search providers' source
 * read). A canonical-JSON digest would therefore answer "forged" for a correct client.
 *
 * The top level is driven from `PLAN_FIELDS` and every level below it sorts its own keys, so the
 * walk is order-independent without being order-blind. Two SYNTHETIC leaves make a DELETION
 * visible, which a walk over present values alone cannot see: an object contributes its sorted key
 * list and an array contributes its length.
 *
 * It is exported because the seal's test enumerates the leaves FROM HERE and tampers with each one
 * by name. A digest that covers twelve of thirteen leaves passes every test that only tampers with
 * the twelve, so the population has to come from the walk rather than from a list somebody typed.
 */
export function planDigestLeaves(plan: ObjectEditPlan): readonly { readonly path: string; readonly value: string }[] {
  const leaves: { readonly path: string; readonly value: string }[] = [];
  const walk = (path: string, value: unknown): void => {
    if (value === undefined) return;
    if (Array.isArray(value)) {
      leaves.push({ path: `${path}.length`, value: String(value.length) });
      value.forEach((item, index) => walk(`${path}.${index}`, item));
      return;
    }
    if (value !== null && typeof value === "object") {
      // Default (code-point) sort, NOT localeCompare: these are an object's own KEYS being
      // ordered to build the digest this plan is SEALED with, so mint and verify must agree byte
      // for byte on every host. localeCompare would tie the ordering to the host locale and ICU
      // version, and a plan minted on one host could then fail to verify on another. S2871 is
      // suppressed for this file in sonar-project.properties for exactly this reason.
      const keys = Object.keys(value as Record<string, unknown>).sort();
      leaves.push({ path: `${path}.keys`, value: keys.join(",") });
      for (const key of keys) walk(`${path}.${key}`, (value as Record<string, unknown>)[key]);
      return;
    }
    // `${typeof value}:` and not `String(value)` alone. ROUND 1 REVIEW MEASURED the bare form
    // against the shipped module: the number 0 and the string "0" are one leaf, so a client could
    // retype `segments[].start` inside an approved digest and the seal would not move. The plan
    // arrives as JSON, where a type is something the client chose, so the tag is what makes the
    // leaf injective over the values a client can send. `null` is `object:null` and the string
    // "null" is `string:null`, and a string that spells another tag, "number:0", becomes
    // `string:number:0`, so the tag is recoverable from the encoding rather than merely prepended.
    leaves.push({ path, value: `${typeof value}:${String(value)}` });
  };
  for (const field of PLAN_FIELDS) walk(field, (plan as unknown as Record<string, unknown>)[field]);
  return leaves;
}

/** SHA-256 over the length-framed leaves, hex. Length framing is what stops two fields sliding across their boundary. */
export async function digestPlan(plan: ObjectEditPlan): Promise<string> {
  return sha256Hex(
    planDigestLeaves(plan)
      .map((leaf) => frame(leaf.path) + frame(leaf.value))
      .join(""),
  );
}

// The SERVER fingerprint is `src/lib/db/connection-fingerprint.ts`'s and is NOT redefined here:
// Studio writes it onto a provider package's plan from the connection the plan request resolved; this module and
// the routes only VERIFY it. Two definitions of one digest is two chances for them to disagree.

/**
 * The Studio session a plan is built and applied in, as the seal names it: its username, and its principal
 * (src/lib/session-principal.ts) where the session has an identity provider's subject, so a plan built in one Studio session applies only in that session.
 */
export interface PlanSealSession {
  readonly username: string;
  readonly idpSubject?: string;
  readonly idpIssuer?: string;
}

/** The claim beside the username: the principal of a session with a provider subject, and none for any other. */
function sealedSubject(session: PlanSealSession): string | undefined {
  return session.idpSubject === undefined ? undefined : sessionPrincipal(session);
}

/**
 * What a token seals beside the plan: the session that built it, and, for a provider package's plan, `preimage`, the
 * digest of the text the plan read (`digestPreimage`), which the apply compares the object's current text with before
 * it sends anything (`POST` in src/app/api/db/objects/edit-apply/route.ts).
 */
export interface PlanSeal {
  readonly session: PlanSealSession;
  readonly preimage?: string;
}

/**
 * What an apply holds a token to: the fingerprint of the server its request resolved, the session it runs in, and
 * whether the token must seal the text its plan read (`sealed`, a provider package's plan) or must seal none
 * (`none`).
 */
export interface PlanSealExpectation {
  readonly fingerprint: string;
  readonly session: PlanSealSession;
  readonly preimage: "sealed" | "none";
}

/** A token that verifies, with the preimage digest it seals where it seals one; or why it does not verify. */
export type PlanTokenVerdict =
  | { readonly valid: true; readonly preimage?: string }
  | { readonly valid: false; readonly reason: string };

/**
 * The digest a token seals for the text a plan read: SHA-256 over the text's UTF-16 code units, hex, the same digest the
 * apply takes of the text the object holds when it applies, so the two compare byte for byte.
 */
export async function digestPreimage(text: string): Promise<string> {
  return sha256Hex(text);
}

export async function mintPlanToken(
  plan: ObjectEditPlan,
  seal: PlanSeal,
  clock: () => number = Date.now,
): Promise<string> {
  const issuedAt = Math.floor(clock() / 1000);
  const subject = sealedSubject(seal.session);
  // The DIGEST rather than the plan's bytes, so the token stays a few hundred bytes whatever the
  // plan weighs, and a maximal plan does not become a maximal header. The session's subject and the
  // preimage are claims only where they have a value, so a verify reads an absent claim as absent.
  return new SignJWT({
    digest: await digestPlan(plan),
    fingerprint: plan.connectionFingerprint,
    planVersion: plan.planVersion,
    user: seal.session.username,
    ...(subject === undefined ? {} : { subject }),
    ...(seal.preimage === undefined ? {} : { preimage: seal.preimage }),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + PLAN_TOKEN_TTL_SECONDS)
    .sign(await planSigningKey());
}

/**
 * The seven conditions, IN THIS ORDER, each with its own sentence, because a client's next action
 * differs per condition and a shared sentence would force string matching in the browser: the
 * token itself and its expiry, the plan's digest, the server, the version, the Studio session that
 * built it, and the read of the object it seals or does not seal, as `expected` says.
 */
export async function verifyPlanToken(
  token: string,
  plan: ObjectEditPlan,
  expected: PlanSealExpectation,
  clock: () => number = Date.now,
): Promise<PlanTokenVerdict> {
  const { fingerprint, session } = expected;
  let claims: Record<string, unknown>;
  try {
    const { payload } = await jwtVerify(token, await planSigningKey(), { currentDate: new Date(clock()) });
    claims = payload as Record<string, unknown>;
  } catch (error) {
    // Expiry is the one failure `jose` reports that a reader can act on differently, so it is
    // told apart HERE and every other failure answers the same sentence: expired, forged, signed
    // with the session key, or not a token at all. Telling those apart would only help a forger.
    return {
      valid: false,
      reason: isExpiry(error) ? "this preview has expired" : "this preview could not be verified",
    };
  }
  if (claims.digest !== (await digestPlan(plan))) {
    return { valid: false, reason: "this preview no longer matches the plan it was issued for" };
  }
  if (plan.connectionFingerprint !== fingerprint || claims.fingerprint !== fingerprint) {
    return { valid: false, reason: "this preview was built against a different connection" };
  }
  if (claims.planVersion !== 1 || plan.planVersion !== 1) {
    return { valid: false, reason: "this preview was issued by a different version of this server" };
  }
  if (claims.user !== session.username || claims.subject !== sealedSubject(session)) {
    return { valid: false, reason: "this preview was built in another Studio session" };
  }
  const { preimage } = claims;
  if (expected.preimage === "none") {
    return preimage === undefined
      ? { valid: true }
      : { valid: false, reason: "this preview was issued for an apply of another kind" };
  }
  if (typeof preimage !== "string") {
    return {
      valid: false,
      reason: "this preview was issued without the text it read, so the object cannot be compared",
    };
  }
  return { valid: true, preimage };
}

/**
 * Length framing. `${value.length}:${value}` is what stops two adjacent fields sliding across
 * their boundary, so that one leaf's tail plus the next leaf's head can never spell the same
 * concatenation as some other pair of values.
 *
 * THE ORIGINAL FORM OF THIS BLOCK CLAIMED, in a measurement's voice, that no pair of
 * `ObjectEditPlan` values collides unframed because every leaf carries a structural path literal
 * and the type has no data-derived path segment. That claim is REFUTED BY RUNNING, node against
 * this walk, and the refuting pair is in the seal's test: `kind` and `partId` are both plain
 * `string` on `ObjectEditPlan` and both are engine-derived, so a value CAN absorb the next leaf's
 * path literal. `kind: "XpartIdstring:Y", partId: "P"` and `kind: "X", partId: "YpartIdstring:P"`
 * concatenate to the same unframed bytes and are told apart framed. The framing is therefore load
 * bearing over a live population of this very plan type, and not a principle kept for later.
 *
 * The pair carries the value tag `string:` inside it because `planDigestLeaves` emits
 * `${typeof value}:${String(value)}`; the earlier, untagged spelling of the same pair is
 * `kind: "XpartIdY", partId: "P"` against `kind: "X", partId: "YpartIdP"`.
 */
function frame(value: string): string {
  return `${value.length}:${value}`;
}

/**
 * HMAC(JWT_SECRET, label), the same derivation `src/lib/agent/drive-token.ts` uses for its own
 * label: a key that can neither mint nor verify a session, so a session cookie is not a plan token
 * and a plan token is not a session.
 *
 * Derived per call rather than cached, for the reason recorded there: it is two symmetric
 * operations on 32 bytes, while a cache would hold a key that outlived a rotated secret.
 */
async function planSigningKey(): Promise<Uint8Array> {
  const secret = getJwtSecret();
  // Copied into its own buffer: `BufferSource` requires an `ArrayBuffer`, and a Uint8Array's
  // backing store is typed as possibly shared.
  const raw = secret.slice().buffer as ArrayBuffer;
  const base = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await crypto.subtle.sign("HMAC", base, new TextEncoder().encode(PLAN_KEY_LABEL));
  return new Uint8Array(derived);
}

/** `jose` publishes expiry as a `code` on the error, which is the only failure a reader can act on differently. */
function isExpiry(error: unknown): boolean {
  return (error as { code?: string }).code === "ERR_JWT_EXPIRED";
}
