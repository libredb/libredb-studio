import type { CredentialWarning } from "@/lib/db/credential-warnings";

/**
 * Synthetic credential warnings, handed to the readers of src/lib/db/credential-warnings.ts or declared by a planted
 * package engine, so the mechanism is exercised apart from any provider's data.
 */
/**
 * The synthetic pair's password: a named stand-in, as every new test fixture in this repository uses, and never a
 * realistic value such as a vendor's published default. It differs from the field name `password`, so a test can
 * prove that a refusal never echoes it.
 */
export const SYNTHETIC_PASSWORD = "password-second";

export const SYNTHETIC_PAIR = {
  kind: "pair",
  user: "root",
  password: SYNTHETIC_PASSWORD,
  message: "This user and password are a published default, so anyone who knows the product knows them.",
} as const satisfies CredentialWarning;

export const SYNTHETIC_NO_SECRET = {
  kind: "no-secret",
  message:
    "This connection type accepts a connection with no secret, so a read-only seed without one promises a boundary the server does not keep.",
} as const satisfies CredentialWarning;

export const SYNTHETIC_JWT = {
  kind: "jwt",
  noExp: true,
  access: ["m", "absent"],
  message: "This token declares no expiry, or manage access over everything.",
} as const satisfies CredentialWarning;
