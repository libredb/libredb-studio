import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { AdminSettings, SettingsNotice } from "@/hooks/use-admin-settings";
import { adminSectionPath } from "@/lib/admin-sections";
import { signInPath } from "@/lib/api/session-ended";
import { withBasePath } from "@/lib/config/base-path";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { cn } from "@/lib/utils";
import { giveFocus, isFocusLost } from "./use-kept-focus";
import { useShownAgain } from "./use-shown-again";

const QUIET_BUTTON = "border-hairline-strong dark:border-hairline-strong text-fg-tertiary";

export function LoadAgain({
  isBusy,
  onClick,
  className,
}: {
  isBusy: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-disabled={isBusy}
      className={cn(QUIET_BUTTON, "aria-disabled:opacity-50", className)}
      onClick={onClick}
    >
      <RefreshCw aria-hidden className="size-3.5" />
      Load again
    </Button>
  );
}

/** Whether the request was about the page as a whole, and so belongs to no card. */
export function isAboutPage({ names }: SettingsNotice): boolean {
  return names.length === 0;
}

const NOTICE_TEXT: Record<SettingsNotice["kind"], string> = {
  saved: "text-success",
  failed: "text-danger",
  conflict: "text-warning",
};

/** Gives the keyboard to the link that takes the place of the button that was pressed for it. */
function takeLostFocus(link: HTMLAnchorElement | null) {
  if (isFocusLost()) giveFocus(link);
}

/** Leads to the sign-in without leaving the page; `onBack` is called when the person is back on this one. */
export function SignInElsewhere({ onBack }: { onBack: () => void }) {
  useShownAgain(onBack);
  return (
    <a
      ref={takeLostFocus}
      href={withBasePath(signInPath(adminSectionPath("settings")))}
      target="_blank"
      rel="noreferrer"
      className="inline-block text-sm text-brand hover:underline"
    >
      Sign in again in a new tab
    </a>
  );
}

/**
 * What became of a request, beside the button that made it. The element is there before the sentence, because a screen
 * reader reads out only what appears in a live region it already knows. While it is empty it takes no room, but it is
 * not hidden, which would take it from the screen reader too.
 */
export function RequestNotice({
  id,
  edit,
  isHere,
  onReadAgain,
  afterSave,
}: {
  id?: string;
  edit: AdminSettings;
  isHere: (notice: SettingsNotice) => boolean;
  onReadAgain: () => void;
  /** What a person should know once a change is in force. */
  afterSave?: ReactNode;
}) {
  const notice = edit.notice !== null && isHere(edit.notice) ? edit.notice : null;
  return (
    <div id={id} tabIndex={-1} aria-live="polite" className="min-w-0 flex-1 space-y-2 outline-none empty:absolute">
      {notice !== null && <p className={cn("text-sm break-words", NOTICE_TEXT[notice.kind])}>{notice.sentence}</p>}
      {notice?.next === "read-again" && <LoadAgain isBusy={edit.saving} onClick={onReadAgain} />}
      {notice?.kind === "saved" && afterSave}
      {notice?.next === "sign-in" && <SignInElsewhere onBack={onReadAgain} />}
    </div>
  );
}

/** What a saved change of the agent leaves to know: the browser asks for the agent once, when Studio opens. */
export function SeenAfterReload() {
  return (
    <p className="text-sm break-words text-fg-secondary">
      People who have Studio open see the change to the agent after they load the page again.
    </p>
  );
}

export const BOX = "space-y-2 rounded-lg border p-3 text-sm break-words";

/** What holds for every card: why nothing can be saved, that the store does not answer, and the warnings about it. */
export function StoreNotices({
  answer,
  isBusy,
  onReadAgain,
}: {
  answer: SettingsAnswer;
  isBusy: boolean;
  onReadAgain: () => void;
}) {
  const { readOnly, record } = answer;
  // The card of the AI model says it beside the key.
  const warnings = answer.warnings.filter(({ id }) => id !== "key-beside-store");
  // The panel says it of a record that is not in force.
  const silent = record.state === "refused" ? null : record.sentence;
  return (
    <>
      {readOnly !== null && (
        <p className={cn(BOX, "border-hairline-strong bg-panel text-fg-secondary")}>{readOnly.sentence}</p>
      )}
      {silent !== null && (
        <div className={cn(BOX, "border-warning-tint/25 bg-warning-tint/10 text-warning")}>
          <p>{silent}</p>
          <LoadAgain isBusy={isBusy} onClick={onReadAgain} />
        </div>
      )}
      {warnings.length > 0 && (
        <ul
          aria-label="Warnings about the settings store"
          className={cn(BOX, "border-warning-tint/25 bg-warning-tint/10 text-warning")}
        >
          {/* By place: several can have one id, and even the same words. */}
          {warnings.map(({ sentence }, index) => (
            <li key={index}>{sentence}</li>
          ))}
        </ul>
      )}
    </>
  );
}
