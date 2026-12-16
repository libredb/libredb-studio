import type { OwnerKeyEntry, OwnerKeyState } from "@/lib/storage/owner-decisions";
import type { OwnerClaimEvidence, OwnerClaimState } from "@/lib/storage/types";

/** The words the Storage owners tab uses for what the store records (docs/STORAGE.md, Rows filed under an earlier key). */

const SUCCESS = "bg-success-tint/10 text-success border border-success-tint/20 text-xs";
const WARNING = "bg-warning-tint/10 text-warning border border-warning-tint/20 text-xs";
const DANGER = "bg-danger-tint/10 text-danger border border-danger-tint/20 text-xs";
const NEUTRAL = "bg-fill text-fg-muted border border-hairline text-xs";

interface Label {
  label: string;
  className: string;
}

/** Each kind of evidence, how much it is worth, and why. */
export const EVIDENCE: Record<OwnerClaimEvidence, Label & { text: string }> = {
  subject: {
    label: "Strong evidence",
    className: SUCCESS,
    text: "The key is this user's own id at the identity provider.",
  },
  "verified-email": {
    label: "Some evidence",
    className: WARNING,
    text: "The key is this user's email, and the provider marks it verified. It does not say who had the address before.",
  },
  email: {
    label: "Weak evidence",
    className: WARNING,
    text: "The key is this user's email, and the provider does not say whether it is verified.",
  },
  "unverified-email": {
    label: "Proves nothing",
    className: DANGER,
    text: "The key is this user's email, but the provider marks it unverified. Anyone may have entered it, so it proves nothing.",
  },
  username: {
    label: "Proves nothing",
    className: DANGER,
    text: "The key is this user's username at the provider. Users can often choose it, so it proves nothing.",
  },
};

/** Each state of a key, with the states that need someone's attention first: the tab lists them in this order. */
export const KEY_STATES: Record<OwnerKeyState, Label & { text: string }> = {
  blocked: {
    label: "Blocked",
    className: DANGER,
    text: "An approval moved nothing, because some saved values do not open with the current encryption key or a connection cannot be sealed again. Restore the earlier key and approve again, approve without the unreadable values, or reject.",
  },
  contested: {
    label: "Contested",
    className: WARNING,
    text: "More than one user signed in with this key, and their names can be the same. Look each subject up at the identity provider, find out whose saved work it is, and approve only that user.",
  },
  pending: {
    label: "Waiting",
    className: WARNING,
    text: "One user signed in with this key and cannot use server storage until you decide.",
  },
  reappeared: {
    label: "Rows reappeared",
    className: DANGER,
    text: "This key was moved, and an earlier version of Studio saved under it again. Stop that server first. Nobody can receive these rows, so you can only delete them.",
  },
  unclaimed: {
    label: "Unclaimed",
    className: NEUTRAL,
    text: "No user waits for this saved work. It stays here until its user signs in or you delete it.",
  },
  moved: { label: "Moved", className: SUCCESS, text: "This saved work belongs to the approved user now." },
};

export const CLAIM_STATES: Record<OwnerClaimState, Label> = {
  pending: { label: "Waiting", className: WARNING },
  blocked: { label: "Blocked", className: DANGER },
  moved: { label: "Approved", className: SUCCESS },
  refused: { label: "Refused", className: NEUTRAL },
};

const ORDER = Object.keys(KEY_STATES) as OwnerKeyState[];

/** The keys with what needs attention first, each group in the order the server gave. */
export function byAttention(keys: readonly OwnerKeyEntry[]): OwnerKeyEntry[] {
  return keys.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
}

/** The collections of a key as words, such as "connections, saved queries". */
export function collectionsText(collections: readonly string[]): string {
  return collections.map((name) => name.replaceAll("_", " ")).join(", ");
}

/** The time of an ISO timestamp for the reader. */
export function timeText(iso: string): string {
  return new Date(iso).toLocaleString();
}
