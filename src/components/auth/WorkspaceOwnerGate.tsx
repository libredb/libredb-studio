"use client";

import { type ReactNode, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { ViewLoading } from "@/components/LazyView";
import { WorkspaceClaimValue } from "@/hooks/use-workspace-claim";
import { onWorkspaceOwnerMismatch, reportSessionEnded } from "@/lib/config/base-path";
import { logger } from "@/lib/logger";
import { WORKSPACE_OWNER_KEY } from "@/lib/storage/local-storage";
import {
  ASK_AGAIN_FIRST_MS,
  ASK_AGAIN_MAX_MS,
  claimWorkspaceForSignedInAccount,
  readSignedInOwner,
  SessionEndedError,
  type WorkspaceClaim,
} from "@/lib/storage/workspace-owner";

type GateState =
  | { readonly step: "checking" }
  | { readonly step: "ready"; readonly claim: WorkspaceClaim }
  | { readonly step: "failed" };

/**
 * Renders a page that reads this browser's copy of the workspace only once the copy is the
 * signed-in account's. In server storage mode the browser copy belongs to the signed-in account,
 * so a copy another account left behind is cleared before the page reads it, and signing in as
 * a different account starts from that account's server data on every such page, not only the
 * editor. The copy is shared by every tab of the browser profile: when another tab records a
 * different owner or clears it (a sign-out, a different account signing in, or a claim for this
 * same account that cleared it first), this page stops rendering and reloads, so the check runs
 * again for the account signed in now. A sign-in can also land where nothing records an owner (an
 * unknown address), so whenever the tab is shown again it asks which account is signed in, and
 * reloads the same way when that is no longer the account it rendered for. A session that has
 * ended, at the first check or when the tab is shown again, shows no page and no message: the tab
 * goes to sign in, as every page does when the server reports an ended session, except a page that
 * holds typed text and says it stays (`onSessionEnded`), which this gate then keeps. In local mode the
 * page renders after the storage mode is known, with the copy as it is. The page is rendered with
 * the claim it was checked for (`useWorkspaceClaim`), so the storage mode is read once each time
 * the page opens and every reader under the gate works from that answer. When the storage mode or
 * the account cannot be read, the page is not shown and the check is made again by itself, after
 * ASK_AGAIN_FIRST_MS and then at doubling waits up to ASK_AGAIN_MAX_MS, until it answers or the
 * page is left.
 */
export function WorkspaceOwnerGate({ children }: Readonly<{ children: ReactNode }>) {
  const [state, setState] = useState<GateState>({ step: "checking" });

  useEffect(() => {
    let cancelled = false;
    let stopListening = () => {};
    let askAgainTimer: ReturnType<typeof setTimeout> | null = null;
    let delay = ASK_AGAIN_FIRST_MS;

    /** Leaves the page when another tab or the server says the copy is no longer `owner`'s. */
    const listen = (owner: string) => {
      let left = false;
      /** Stops rendering the page, once; answers whether this call is the one that did. */
      const drop = () => {
        if (left || cancelled) return false;
        left = true;
        stopListening();
        // At once, so that a page which asks before it is closed is gone when the tab reloads.
        flushSync(() => setState({ step: "checking" }));
        return true;
      };
      const leave = () => {
        if (drop()) window.location.reload();
      };
      const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== WORKSPACE_OWNER_KEY) return;
        // A removed owner key means the copy was cleared, also when another tab claiming for
        // this same account writes the name again right after: this page's data is gone.
        const removed = event.key === WORKSPACE_OWNER_KEY && event.newValue === null;
        if (!removed && localStorage.getItem(WORKSPACE_OWNER_KEY) === owner) return;
        leave();
      };
      const onShown = () => {
        if (document.visibilityState !== "visible") return;
        readSignedInOwner().then(
          (signedIn) => {
            if (signedIn !== owner) leave();
          },
          // Not knowing the account now says nothing about a switch: this page stays as it
          // is, and the next request a page sends meets the session check as usual. A session
          // that has ended is known: the tab goes to sign in and the page goes, unless it stays.
          (err: unknown) => {
            if (err instanceof SessionEndedError) {
              if (!left && !cancelled && !reportSessionEnded()) drop();
              return;
            }
            logger.warn("Could not ask which account is signed in when the tab was shown again", {
              error: err instanceof Error ? err.message : String(err),
            });
          },
        );
      };
      window.addEventListener("storage", onStorage);
      document.addEventListener("visibilitychange", onShown);
      const stopMismatch = onWorkspaceOwnerMismatch(leave);
      stopListening = () => {
        stopMismatch();
        window.removeEventListener("storage", onStorage);
        document.removeEventListener("visibilitychange", onShown);
      };
    };

    const check = () => {
      askAgainTimer = null;
      claimWorkspaceForSignedInAccount().then(
        (claim) => {
          if (cancelled) return;
          setState({ step: "ready", claim });
          if (claim.mode === "server") listen(claim.owner);
        },
        (err: unknown) => {
          if (cancelled) return;
          if (err instanceof SessionEndedError) {
            reportSessionEnded();
            return;
          }
          logger.warn("Could not match this browser's workspace to the signed-in account", {
            error: err instanceof Error ? err.message : String(err),
          });
          setState({ step: "failed" });
          askAgainTimer = setTimeout(check, delay);
          delay = Math.min(delay * 2, ASK_AGAIN_MAX_MS);
        },
      );
    };
    check();
    return () => {
      cancelled = true;
      if (askAgainTimer !== null) clearTimeout(askAgainTimer);
      stopListening();
    };
  }, []);

  if (state.step === "ready") return <WorkspaceClaimValue claim={state.claim}>{children}</WorkspaceClaimValue>;
  if (state.step === "failed") {
    return (
      <p role="alert" className="p-6 text-sm text-danger">
        Studio could not confirm the signed-in account, so this browser&apos;s workspace is not shown. It asks again by
        itself; reload the page to ask now.
      </p>
    );
  }
  return <ViewLoading label="Checking the signed-in account" className="h-screen" />;
}
