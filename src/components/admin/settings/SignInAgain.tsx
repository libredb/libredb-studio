import { useState } from "react";
import { endSession, endSessionInPlace } from "@/components/admin/end-session";
import { Button } from "@/components/ui/button";
import { adminSectionPath } from "@/lib/admin-sections";
import { signInPath } from "@/lib/api/session-ended";
import { withBasePath } from "@/lib/config/base-path";
import { useShownAgain } from "./use-shown-again";

/**
 * Says that something needs a recent sign-in, with the way to one. It signs out first, because the sign-in page sends
 * a signed-in person back, and comes back here afterwards, unless an identity provider ends its own session first and
 * decides itself where the browser goes. A page that holds typed text hands in `onSignedOut` and stays, since a new
 * page would lose it. The sign-in may also be made in another tab, so `onBack` is called when this one is shown again.
 */
export function SignInAgain({
  sentence = "This needs a sign-in from the last 10 minutes.",
  onSignedOut,
  onBack,
}: {
  sentence?: string;
  onSignedOut?: () => void;
  onBack: () => void;
}) {
  const [state, setState] = useState<"idle" | "leaving" | "failed">("idle");
  useShownAgain(onBack);

  async function leave() {
    if (state === "leaving") return;
    setState("leaving");
    try {
      if (onSignedOut !== undefined) {
        await endSessionInPlace();
        setState("idle");
        return onSignedOut();
      }
      const { redirectUrl } = await endSession();
      // A full page load, so that nothing of the old session stays. What this browser keeps for the account
      // (`changesKept`) is sent at the sign-in that follows, so there is nothing to say about it.
      window.location.href = redirectUrl ?? withBasePath(signInPath(adminSectionPath("settings")));
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-fg-secondary">{sentence}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={state === "leaving"}
          className="border-hairline-strong dark:border-hairline-strong text-fg-secondary aria-disabled:opacity-50"
          onClick={() => void leave()}
        >
          Sign in again
        </Button>
      </div>
      <p role="alert" className="text-sm text-danger empty:hidden">
        {state === "failed" && "Studio could not sign you out, so you are still signed in as before. Try again."}
      </p>
    </div>
  );
}
