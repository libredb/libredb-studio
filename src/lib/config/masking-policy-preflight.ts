/**
 * Boot-time check of `MASKING_POLICY_PATH` (#2573).
 *
 * When `MASKING_POLICY_PATH` is set, the file must exist, be readable, parse as YAML or JSON,
 * and validate as a masking policy. Stopping at boot prevents serving a deployment with
 * unintended default masking rules when the operator's policy file has a typo or missing path.
 */

import { loadMaskingPolicyFile, recordBootMaskingPolicyFile } from "@/lib/masking-policy-config";

function refuse(path: string, reason: string): false {
  console.error(
    [
      "",
      "============================================================",
      " LibreDB Studio cannot start: MASKING_POLICY_PATH is invalid",
      ` Path: ${path}`,
      ` Reason: ${reason}`,
      " Fix it either way:",
      "   1. Point MASKING_POLICY_PATH at a valid YAML or JSON masking policy file",
      "   2. Unset MASKING_POLICY_PATH to use the built-in masking defaults",
      "============================================================",
      "",
    ].join("\n"),
  );
  process.exit(1);
  return false;
}

/**
 * Validate `MASKING_POLICY_PATH` at boot and cache the loaded policy for the process lifetime.
 * Returns true when unset/empty or valid; otherwise prints a banner naming the file and reason,
 * exits with status 1 and returns false.
 */
export function verifyMaskingPolicyAtBoot(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const result = loadMaskingPolicyFile(env);
  if (result.kind === "invalid") return refuse(result.path, result.reason);
  if (env === process.env) {
    recordBootMaskingPolicyFile(env.MASKING_POLICY_PATH?.trim() ?? "", result);
  }
  return true;
}
