/**
 * Whose browser copy this is, in server storage mode. The copy belongs to the signed-in account:
 * every page that reads it (the editor, the admin dashboard, monitoring), and every settings page a
 * sign-in can land on, first makes it the signed-in account's (`claimAccountWorkspace`), so a
 * different account starts from its own server data.
 */

import { appFetch } from "@/lib/config/base-path";
import { logger } from "@/lib/logger";
import { claimAccountWorkspace, holdBrowserCopy, SERVER_MIGRATED_KEY, WORKSPACE_OWNER_KEY } from "./local-storage";
import type { SessionOwnerState } from "./session-owner";
import type { StorageConfigResponse } from "./types";

/** GET /api/auth/me answered 401: there is no session any more, so no account is signed in. */
export class SessionEndedError extends Error {
  constructor() {
    super("The session has ended");
    this.name = "SessionEndedError";
  }
}

/**
 * The signed-in account's username, from GET /api/auth/me. Throws when it cannot be read:
 * `SessionEndedError` when the session has ended, an ordinary error otherwise.
 */
export async function readSignedInUsername(): Promise<string> {
  const res = await appFetch("/api/auth/me");
  if (res.status === 401) throw new SessionEndedError();
  if (!res.ok) throw new Error(`Could not read the signed-in account: HTTP ${res.status}`);
  const body = (await res.json()) as { user?: { username?: unknown } };
  const username = body.user?.username;
  if (typeof username !== "string" || username === "") {
    throw new Error("Could not read the signed-in account: no username");
  }
  return username;
}

/**
 * Whether the signed-in user's earlier rows wait for a decision, from GET /api/storage/owner. Throws when the server
 * does not say: the caller must not guess, since a push could then replace rows that are about to come back.
 */
export async function readStorageOwnerState(): Promise<SessionOwnerState> {
  const res = await appFetch("/api/storage/owner");
  if (!res.ok) throw new Error(`Could not read the storage owner: HTTP ${res.status}`);
  const body = (await res.json()) as SessionOwnerState;
  if (body.state !== "ready" && body.state !== "pending" && body.state !== "issuer") {
    throw new Error("Could not read the storage owner: no known state");
  }
  return body;
}

/**
 * For a page that changes the browser copy with no sync of its own (the admin pages): record that the copy is held
 * while the signed-in user's earlier rows wait, so the editor's next load lets the rows that came back win. A read
 * that fails records it too. An answer of `ready` leaves an earlier record for that load to settle.
 */
export async function holdWaitingCopy(): Promise<void> {
  try {
    const { state } = await readStorageOwnerState();
    if (state !== "ready") holdBrowserCopy(state);
  } catch (err) {
    logger.warn("Could not read whether saved work waits for a decision", {
      error: err instanceof Error ? err.message : String(err),
    });
    holdBrowserCopy("unread");
  }
}

/**
 * Whether server storage mode is on, from GET /api/storage/config. A storage mode that cannot be
 * read throws when the copy carries an owner or the migration flag, which only server mode
 * writes, so such a copy is never handled unchecked; a copy with neither counts as local mode, as
 * `useStorageSync` counts it.
 */
export async function readServerMode(): Promise<boolean> {
  try {
    const res = await appFetch("/api/storage/config");
    if (!res.ok) throw new Error(`Storage mode unavailable: HTTP ${res.status}`);
    return ((await res.json()) as StorageConfigResponse).serverMode;
  } catch (err) {
    if (isServerBoundCopy()) throw err;
    return false;
  }
}

/**
 * Server mode: make the browser copy the signed-in account's before a page reads it. Local mode:
 * nothing. Throws in server mode when the signed-in account cannot be read: the copy must not be
 * used. A storage mode that cannot be read is judged as `readServerMode` judges it. Answers the
 * account the copy now belongs to, or null when no account was matched (local mode).
 */
export async function claimWorkspaceForSignedInAccount(): Promise<string | null> {
  if (!(await readServerMode())) return null;
  const username = await readSignedInUsername();
  claimAccountWorkspace(username);
  return username;
}

function isServerBoundCopy(): boolean {
  return localStorage.getItem(WORKSPACE_OWNER_KEY) !== null || localStorage.getItem(SERVER_MIGRATED_KEY) !== null;
}
