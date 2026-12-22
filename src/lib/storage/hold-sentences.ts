/**
 * What the storage owner notice says of a hold, kept apart from the notice so the sync hook reads the same words
 * without loading a component. It imports types only.
 */
import type { OwnerRefusalReason } from "./local-storage";

/** A hold as the sync hook reports it (`StorageHold`), typed here so this module imports no hook and no UI. */
type HeldCopy =
  | { readonly reason: OwnerRefusalReason | "unread" | "ready"; readonly legacyKeys: readonly string[] }
  | { readonly reason: "failed"; readonly error: string };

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
        text: "The server did not hand it over, and is asked again by itself. Until it does, changes you make stay in this browser only. They are saved to the server afterwards, unless saved work from before the upgrade came back to this account: that replaces them.",
      };
    case "ready":
      return {
        title: "Your saved work is ready.",
        text: "The server answers again. Reload the page to use it. What you added in this browser meanwhile is added to it.",
      };
    case "moved":
      return {
        title: "Your saved work is ready.",
        text: "Saved work from before the upgrade came back to this account. Reload the page to use it. It replaces the changes you made in this browser, and signing out removes them.",
      };
    case "failed":
      return {
        title: "This browser's saved work could not be opened.",
        text: `The browser reported "${hold.error}". Nothing is sent to the server from this page, and a change made here may not be kept. Reload the page to try again.`,
      };
  }
}

/** What the notice says of a hold, title and text, as one paragraph: what a flush on hold answers (`useStorageSync`). */
export function storageHoldSentence(hold: HeldCopy): string {
  const { title, text } = holdText(hold);
  return `${title} ${text}`;
}
