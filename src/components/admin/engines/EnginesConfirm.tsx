import type { ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useReturnFocus } from "@/hooks/use-return-focus";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { stoppedConnections, unreadLists } from "./engines-model";
import { BROWSERS_NOT_COUNTED, stopText, stopTitle, unreadTexts } from "./engines-texts";

/**
 * Names the connections that stop opening when the engines `goes` go out of use, by the person who has them, and the
 * lists of connections that could not be read, before that is saved. A way back gives its own title and says first what
 * it changes.
 */
export function EnginesConfirm({
  answer,
  goes,
  action,
  title,
  children,
  onCancel,
  onConfirm,
}: {
  answer: EnginesAnswer;
  goes: readonly string[];
  /** What confirming does, as its button says it. */
  action: string;
  title?: string;
  children?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const returnFocus = useReturnFocus();
  const stopped = stoppedConnections(answer, goes);
  const count = stopped.reduce((sum, { connections }) => sum + connections.length, 0);
  const unread = unreadTexts(unreadLists(answer));
  const mayStop = count > 0 || (goes.length > 0 && unread.length > 0);
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] border-hairline-strong bg-surface sm:max-w-2xl"
        {...returnFocus}
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle className="text-fg">{title ?? stopTitle(count)}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-1 break-words text-fg-tertiary">
              {children}
              {title !== undefined && count > 0 && <p>{`${stopTitle(count)}.`}</p>}
              {mayStop && <p>{stopText(count)}</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {goes.length > 0 && (
          <section
            aria-label="Connections"
            // The keyboard scrolls it, which not every browser gives a box that scrolls.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="max-h-64 min-h-0 space-y-3 overflow-y-auto rounded-sm text-sm text-fg-secondary outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
          >
            {count > 0 && (
              <dl className="space-y-2">
                {stopped.map(({ owner, connections }) => (
                  <div key={owner ?? ""} className="sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-3">
                    <dt className="break-words text-fg-tertiary">{owner ?? "Set up by the operator"}</dt>
                    <dd className="break-words text-fg">{connections.join(", ")}</dd>
                  </div>
                ))}
              </dl>
            )}
            {unread.map((text) => (
              <p key={text} className="break-words text-warning">
                {text}
              </p>
            ))}
            <p className="text-xs">{BROWSERS_NOT_COUNTED}</p>
          </section>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
          >
            Cancel
          </AlertDialogCancel>
          <Button type="button" className="bg-brand-solid text-white hover:bg-brand-solid-hover" onClick={onConfirm}>
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
