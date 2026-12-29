/**
 * The boot check of STORAGE_LEGACY_OWNER_PROOF (docs/STORAGE.md, Rows filed under an earlier key), run by
 * src/instrumentation.ts after the preflights that settle the sign-in mode. The setting states something about whose
 * saved work is whose, so a value that cannot be read, and one set where no sign-in reads it, refuses the boot by name
 * instead of being passed over.
 *
 * It lives apart from ./legacy-owner.ts so that `process.exit` and the banner stay out of the sign-in path.
 */
import { legacyOwnerProof } from "./legacy-owner";
import { ownerClaimsApply } from "./owner-key";
import { SERVER_STORES } from "./provider-type";

const NOT_APPLIED = `STORAGE_LEGACY_OWNER_PROOF is set, but it is read only with NEXT_PUBLIC_AUTH_PROVIDER=oidc, STORAGE_PROVIDER=${SERVER_STORES} and no GOVERNANCE_SOURCE; unset it`;

function problem(): string | null {
  try {
    return legacyOwnerProof() === "review" || ownerClaimsApply() ? null : NOT_APPLIED;
  } catch (error) {
    return (error as Error).message;
  }
}

export function verifyLegacyOwnerProofAtBoot(): boolean {
  const found = problem();
  if (found === null) return true;
  console.error(
    [
      "",
      "============================================================",
      " LibreDB Studio cannot start: STORAGE_LEGACY_OWNER_PROOF cannot be used",
      ` ${found}`,
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}
