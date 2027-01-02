/**
 * What an explicit sign-out does to this browser's copy of the workspace.
 *
 * In server storage mode the browser copy belongs to the signed-in account, so signing out
 * pushes whatever is still waiting to be pushed while the session cookie is still valid, ends
 * the session, and only then clears the copy. A push that did not land does not stop the sign-out,
 * also when it failed because the session had already ended: the copy is kept for this account with
 * the collections that were not pushed, which the same account's next sign-in here sends
 * (`useStorageSync`), and the page says so (`CHANGES_KEPT`). A sign-out the server
 * refused while the session goes on leaves the copy in place. In local mode the browser copy is
 * the only one and stays, except for the agent's last conversation, which only the account that signed out can open.
 *
 * Every sign-out path goes through `releaseAccountWorkspace()` with its POST /api/auth/logout, except
 * `endSessionInPlace()` (src/components/admin/end-session.ts): its page stays open because something typed on it is not
 * saved, and the copy stays too, as after a session that ran out.
 * Only the Studio page mounts `useStorageSync`, which registers itself here while it is mounted;
 * the admin dashboard and the launch page push nothing, and keep a copy that holds what the server has not taken.
 */

import {
  claimAccountWorkspace,
  forgetAgentConversations,
  forgetAgentThread,
  isServerStorageRefused,
  recordedConnections,
  resetAccountWorkspace,
  unsentCollections,
} from "./local-storage";
import { isServerBoundCopy, readSignedInOwner, readStorageMode, SessionEndedError } from "./workspace-owner";

/** What every sign-out says when `changesKept` is true. */
export const CHANGES_KEPT =
  "Some changes could not be saved to server storage. This browser keeps them for the next sign-in of this account here; a different account signing in here first discards them.";

/** The mounted sync, as a sign-out sees it. */
export interface WorkspaceSync {
  /** Pushes every pending collection and holds later changes; rejects when one did not land. */
  flush(): Promise<void>;
  /** Pushes again: the sign-out did not happen and the session goes on. */
  resume(): void;
}

/** How a sign-out ended. */
export interface SignOutResult {
  /** The session is over: the sign-out succeeded, or no session was left after it. */
  signedOut: boolean;
  /** The successful POST /api/auth/logout answer, whose body may name the provider's sign-out address. */
  response: Response | null;
  /** Changes the server has not taken stay in this browser's copy for the account that signed out: say `CHANGES_KEPT`. */
  changesKept: boolean;
}

let mountedSync: WorkspaceSync | null = null;

/** Register the mounted sync. Returns the unregister function. */
export function registerWorkspaceSync(sync: WorkspaceSync): () => void {
  mountedSync = sync;
  return () => {
    if (mountedSync === sync) mountedSync = null;
  };
}

/** Whether GET /api/auth/me says no session is left. Not knowing counts as a session that goes on. */
async function sessionHasEnded(): Promise<boolean> {
  try {
    await readSignedInOwner();
    return false;
  } catch (err) {
    return err instanceof SessionEndedError;
  }
}

/** Makes unclaimed local-mode data the signed-in account's. With no session left there is no account to keep it for. */
async function claimForSignedInAccount(): Promise<void> {
  try {
    claimAccountWorkspace(await readSignedInOwner());
  } catch (err) {
    if (!(err instanceof SessionEndedError)) throw err;
  }
}

/**
 * Runs `signOut`. A refused or failed one is still a sign-out when no session is left after it (the
 * server ended the session and the answer was an error or was lost); otherwise the sync resumes.
 */
async function endSession(
  signOut: () => Promise<Response>,
  sync: WorkspaceSync | null,
  changesKept: boolean,
): Promise<SignOutResult> {
  const response = await signOut().catch(() => null);
  if (response?.ok) return { signedOut: true, response, changesKept };
  if (await sessionHasEnded()) return { signedOut: true, response: null, changesKept };
  sync?.resume();
  return { signedOut: false, response: null, changesKept: false };
}

/**
 * Server mode: push what is pending, run `signOut`, and once the session is over clear this
 * browser's copy, marked so nothing written to it afterwards reaches the next account.
 * A pending push that did not land keeps the copy (`changesKept`), without `signOut` when the session
 * had already ended; so does whatever else the server has not taken: what another tab recorded, a connection it
 * could not store, and on
 * a page with no sync local-mode data. Local mode, or a storage mode that cannot be read for a copy
 * never bound to a server account (`isServerBoundCopy`), which has nothing to push: only
 * `signOut`, and the agent's last conversation is forgotten. Rejects, before `signOut` runs, when the
 * storage mode cannot be read for a copy bound to a server account, or the account cannot be read
 * that local-mode data is kept for, so the caller reports a failed sign-out.
 */
export async function releaseAccountWorkspace(signOut: () => Promise<Response>): Promise<SignOutResult> {
  const mode = await readStorageMode().catch((err: unknown) => {
    if (isServerBoundCopy()) throw err;
    return "local" as const;
  });
  if (mode !== "server") {
    const ended = await endSession(signOut, null, false);
    if (ended.signedOut) {
      forgetAgentThread();
      forgetAgentConversations();
    }
    return ended;
  }

  const sync = mountedSync;
  let changesKept = false;
  if (sync) {
    try {
      await sync.flush();
    } catch {
      changesKept = true;
      if (await sessionHasEnded()) return { signedOut: true, response: null, changesKept };
    }
  }
  // A page with no sync (the admin dashboard) can push neither what an earlier sign-out kept nor
  // local-mode data, and one with a sync does not push what another tab could not, so the copy is
  // kept for this account rather than cleared with them. A copy the server takes nothing from has no
  // such changes: what was made in it stays in this browser until the sign-out, as the notice says.
  const unsent = unsentCollections().length > 0 || recordedConnections() !== null;
  if (unsent && !isServerStorageRefused()) changesKept = true;
  // Local-mode data no page has claimed (the launch page has no gate) stays for the account that signs out.
  if (changesKept && !isServerBoundCopy()) await claimForSignedInAccount();
  const result = await endSession(signOut, sync, changesKept);
  if (result.signedOut && !changesKept) resetAccountWorkspace(null);
  return result;
}
