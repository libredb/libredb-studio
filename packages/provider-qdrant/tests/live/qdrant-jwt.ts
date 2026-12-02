/**
 * The JWTs the keyed fixture server (`qdrant-auth`, tests/fixtures/docker/README.md) accepts, minted at run time from
 * its admin key: HS256 over the claims alone, as the server checks them, so the same key and claims always give the
 * same token. No token is ever written to the repository; a live check, or the seed file of the Studio it reads, takes
 * each one from the environment of the run that minted it.
 */
import { createHmac } from "node:crypto";

/** The claims of the JWT that writes `docs`, which agent mode's open must refuse. */
export const JWT_WRITE_DOCS = { access: [{ collection: "docs", access: "rw" }] };
/** The claims of the JWT that reads `plain` alone. */
export const JWT_READ_PLAIN = { access: [{ collection: "plain", access: "r" }] };

/** A JWT the server accepts: HS256 over `claims`, signed with `adminKey`. */
export function mintJwt(claims: object, adminKey: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
  return `${signed}.${createHmac("sha256", adminKey).update(signed).digest("base64url")}`;
}
