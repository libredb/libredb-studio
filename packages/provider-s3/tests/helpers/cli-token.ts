/**
 * Starting tokens in the AWS CLI's spelling, built at run time. The CLI writes `base64(json.dumps(...))`, and
 * Python's `json.dumps` separates members with ", " and a name from its value with ": ". A test that needs a token
 * the CLI wrote builds it here from its JSON text, with a service token from `serviceToken()`, generated per call,
 * so no token literal stands in the source.
 */
import { randomBytes } from "node:crypto";

/** An opaque service continuation token, shaped as MinIO writes one: the base64 of 32 random bytes. */
export function serviceToken(): string {
  return randomBytes(32).toString("base64");
}

/** The token the CLI writes for a JSON text: its UTF-8 bytes in standard base64 with padding. */
export function cliTokenOf(json: string): string {
  return Buffer.from(json, "utf8").toString("base64");
}

/**
 * The CLI's token for a service token, with `boto_truncate_amount` when one is given. The service token is written
 * by `JSON.stringify`, which spells a base64 token as `json.dumps` does.
 */
export function cliToken(service: string, truncateAmount?: number): string {
  const amount = truncateAmount === undefined ? "" : `, "boto_truncate_amount": ${truncateAmount}`;
  return cliTokenOf(`{"ContinuationToken": ${JSON.stringify(service)}${amount}}`);
}
