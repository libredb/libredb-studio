/**
 * The manifest validator the testing kits' card and reading checks read a package's manifest with:
 * `compileManifestValidator` over the SDK's own schema text, compiled once per process on the first check and reused
 * by every check after it, because each compile costs over 100 ms. It is compiled on first use rather than at load, so
 * the testing entry's other importers never pay for it.
 *
 * Its `let` is the one top-level `let` in SDK source, listed in tests/sdk-purity.test.ts. The testing entry never runs
 * in Studio's process (tests/unit/package-imports.test.ts), and the validator answers each call from that call alone,
 * so no check reads what another left.
 */
import { MANIFEST_SCHEMA_TEXT } from "../manifest/manifest-schema.generated";
import { compileManifestValidator, type ManifestValidator } from "../manifest/validate";

let compiled: ManifestValidator | undefined;

/** The testing kits' manifest validator, compiled on the first call of the process. */
export function kitManifestValidator(): ManifestValidator {
  compiled ??= compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
  return compiled;
}
