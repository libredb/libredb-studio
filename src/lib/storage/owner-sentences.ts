import type { OwnerClaimConflictReason } from "./types";

/**
 * Why the store refused a decision on an earlier key. The route answers one for a decision by name, and the Storage
 * owners tab shows one for each key "Approve all uncontested" left out. It imports types only, so the browser loads it
 * without the store.
 */
export const OWNER_CONFLICT_SENTENCES: Record<OwnerClaimConflictReason, string> = {
  "claim-missing": "No sign-in has offered this claim.",
  "claim-settled": "This claim is decided already.",
  "claim-open": "A claim on this key still waits for a decision. Approve or reject it first.",
  "subject-bound": "This user already received the rows of another key, and a user receives one key only.",
  contested: "Another user offered for this key too, so it is approved for one of them by name.",
  "key-empty": "This key has no saved work.",
  "subject-has-rows": "This user has saved work of their own already, and the two are never merged.",
};
