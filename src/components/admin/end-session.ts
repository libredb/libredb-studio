import { appFetch } from "@/lib/config/base-path";
import { releaseAccountWorkspace } from "@/lib/storage/sign-out";

/** How a sign-out from Admin ended. */
export interface EndedSession {
  /**
   * With OIDC, the provider's sign-out address. The local cookie is gone either way, but the session at the provider
   * ends only if the browser visits it.
   */
  readonly redirectUrl: string | null;
  /** This browser keeps changes the server has not taken: say `CHANGES_KEPT` (src/lib/storage/sign-out.ts). */
  readonly changesKept: boolean;
}

/**
 * Ends the session of a page that stays open because it holds typed text; throws when it goes on. The browser copy of the
 * workspace stays the account's, as after a session that ran out: the same account goes on with it, and a sign-in of
 * another one clears it, which reloads this page.
 */
export async function endSessionInPlace(): Promise<void> {
  const response = await appFetch("/api/auth/logout", { method: "POST" });
  if (!response.ok) throw new Error("Sign-out did not complete");
}

/**
 * Ends the session; throws when it goes on. In server storage mode the browser copy belongs to the signed-in account:
 * once the session ended it is cleared, or kept when it holds changes the server has not taken.
 */
export async function endSession(): Promise<EndedSession> {
  const { signedOut, response, changesKept } = await releaseAccountWorkspace(() =>
    appFetch("/api/auth/logout", { method: "POST" }),
  );
  if (!signedOut) throw new Error("Sign-out did not complete");
  const data: { redirectUrl?: string } = response ? await response.json() : {};
  return { redirectUrl: data.redirectUrl ?? null, changesKept };
}
