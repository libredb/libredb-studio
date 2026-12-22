/**
 * Whose browser copy this is, in server storage mode. The copy belongs to the signed-in account:
 * every page that reads it (the editor, the admin dashboard, monitoring), and every settings page a
 * sign-in can land on, first makes it the signed-in account's (`claimAccountWorkspace`), so a
 * different account starts from its own server data.
 */

import { appFetch } from "@/lib/config/base-path";
import { type SessionIdentity, sessionPrincipal } from "@/lib/session-principal";
import { claimAccountWorkspace, SERVER_MIGRATED_KEY, WORKSPACE_OWNER_KEY } from "./local-storage";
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
 * The name the browser copy is kept under for the signed-in account, from GET /api/auth/me: its username, or the
 * identity provider's subject at its issuer where the session has one, since two people can share a username there
 * (src/lib/session-principal.ts). The proxy compares the owner header with the same value. Throws when it cannot be read:
 * `SessionEndedError` when the session has ended, an ordinary error otherwise.
 */
export async function readSignedInOwner(): Promise<string> {
  const res = await appFetch("/api/auth/me");
  if (res.status === 401) throw new SessionEndedError();
  if (!res.ok) throw new Error(`Could not read the signed-in account: HTTP ${res.status}`);
  const body = (await res.json()) as { user?: Partial<SessionIdentity> };
  const { username, idpSubject, idpIssuer } = body.user ?? {};
  if (typeof username !== "string" || username === "") {
    throw new Error("Could not read the signed-in account: no username");
  }
  return sessionPrincipal({ username, idpSubject, idpIssuer });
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

/** The first wait before a failed read is asked again; each further failure doubles it. */
export const ASK_AGAIN_FIRST_MS = 1000;
/** The longest wait between two asks, so a long outage settles into a slow poll. */
export const ASK_AGAIN_MAX_MS = 30_000;

/**
 * The page's storage mode: `server` and `local` as GET /api/storage/config answered, and `unread` for a mode that
 * could not be read on a copy never bound to a server account, which the page handles as local mode.
 */
export type StorageMode = "server" | "local" | "unread";

/** What a page is rendered for: in server mode, the account the browser copy now belongs to. */
export type WorkspaceClaim =
  { readonly mode: "server"; readonly owner: string } | { readonly mode: "local" | "unread" };

/**
 * The storage mode, from GET /api/storage/config, the one read of it a page makes when it opens. A storage mode that
 * cannot be read throws when the copy carries an owner or the migration flag, which only server mode writes, so such
 * a copy is never handled unchecked; a copy with neither is `unread`.
 */
export async function readStorageMode(): Promise<StorageMode> {
  try {
    const res = await appFetch("/api/storage/config");
    if (!res.ok) throw new Error(`Storage mode unavailable: HTTP ${res.status}`);
    return ((await res.json()) as StorageConfigResponse).serverMode ? "server" : "local";
  } catch (err) {
    if (isServerBoundCopy()) throw err;
    return "unread";
  }
}

/**
 * Server mode: make the browser copy the signed-in account's before a page reads it, and answer that account. Local
 * mode, and a storage mode `readStorageMode` names unread: nothing changes. Throws in server mode when the signed-in
 * account cannot be read, and when `readStorageMode` throws: the copy must not be used.
 */
export async function claimWorkspaceForSignedInAccount(): Promise<WorkspaceClaim> {
  const mode = await readStorageMode();
  if (mode !== "server") return { mode };
  const owner = await readSignedInOwner();
  claimAccountWorkspace(owner);
  return { mode, owner };
}

function isServerBoundCopy(): boolean {
  return localStorage.getItem(WORKSPACE_OWNER_KEY) !== null || localStorage.getItem(SERVER_MIGRATED_KEY) !== null;
}
