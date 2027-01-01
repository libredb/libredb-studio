/**
 * What the storage owner notice says of a hold, kept apart from the notice so the sync hook reads the same words
 * without loading a component. It imports types only.
 */
import type { OwnerRefusalReason } from "./local-storage";

/** A hold as the sync hook reports it (`StorageHold`), typed here so this module imports no hook and no UI. */
type HeldCopy =
  | {
      readonly reason: OwnerRefusalReason | "unread" | "ready";
      readonly legacyKeys: readonly string[];
      readonly addsOnly?: true;
    }
  | { readonly reason: "failed"; readonly error: string; readonly storageFull: boolean };

/** What the join keeps of a copy that never held the account's rows (src/lib/storage/join-copy.ts). */
const SERVER_VERSION_STAYS =
  "An entry or a setting the account already has keeps the server's version, so edits and deletions of saved entries made meanwhile are not kept.";

/** What each hold says: a title, why, and what happens to the changes made meanwhile. */
export function holdText(hold: HeldCopy): { title: string; text: string } {
  switch (hold.reason) {
    case "pending":
      return {
        title: "Your saved work waits for confirmation.",
        text: `Saved work from before the upgrade is filed under ${hold.legacyKeys.join(", ") || "an earlier name"}. An administrator has to confirm it belongs to this account. Until then, changes you make stay in this browser only. They are replaced once the saved work is confirmed, and signing out removes them.`,
      };
    case "issuer":
      return {
        title: "This account has no server storage.",
        text: "It was signed in by another issuer than the one OIDC_ISSUER names. Ask your administrator to set OIDC_ISSUER to the issuer of your account. Until then, changes you make stay in this browser only. Saved work on the server may replace them later, and signing out removes them.",
      };
    case "unread":
      return {
        title: "Your saved work could not be read yet.",
        text: `The server did not hand it over, and is asked again by itself. Until it does, changes you make stay in this browser only. ${
          hold.addsOnly
            ? `Afterwards, new entries are added to your saved work. ${SERVER_VERSION_STAYS} If saved work from before the upgrade came back to this account, it replaces all of these changes.`
            : "They are saved to the server afterwards, unless saved work from before the upgrade came back to this account: that replaces them."
        }`,
      };
    case "ready":
      return {
        title: "Your saved work is ready.",
        text: `The server answers again. Reload the page to use it. ${
          hold.addsOnly
            ? `New entries you added in this browser are added to it. ${SERVER_VERSION_STAYS}`
            : "Changes you made in this browser are saved to the server then."
        }`,
      };
    case "moved":
      return {
        title: "Your saved work is ready.",
        text: "Saved work from before the upgrade came back to this account. Reload the page to use it. It replaces the changes you made in this browser, and signing out removes them.",
      };
    case "failed":
      return {
        title: "This browser's saved work could not be opened.",
        text: `${hold.storageFull ? "This site's browser storage is full: the" : "The"} browser reported "${hold.error}". Nothing is sent to the server from this page, and a change made here may not be kept. ${
          hold.storageFull
            ? "Make room first, for example by closing editor tabs or deleting entries you added only in this browser, then reload the page."
            : "Reload the page to try again."
        }`,
      };
  }
}

/** What the notice says of a hold, title and text, as one paragraph: what a flush on hold answers (`useStorageSync`). */
export function storageHoldSentence(hold: HeldCopy): string {
  const { title, text } = holdText(hold);
  return `${title} ${text}`;
}
