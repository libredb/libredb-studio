"use client";

import { useState, type ReactNode } from "react";
import { FormError } from "@/components/typed-confirm";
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
import { Spinner } from "@/components/ui/spinner";
import { useReturnFocus } from "@/hooks/use-return-focus";

/**
 * The confirmation of a decision on an earlier key: none can be taken back. A refusal stays inside the dialog, next to
 * the button that caused it. Deleting asks for the key to be typed instead (`TypedConfirmDialog`).
 */
export function OwnerDecisionDialog({
  title,
  description,
  children,
  confirmLabel,
  destructive,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  children?: ReactNode;
  confirmLabel: string;
  destructive: boolean;
  /** Resolves to the sentence to show, or null when the decision was made. */
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnFocus = useReturnFocus();

  async function confirm() {
    setBusy(true);
    const failure = await onConfirm();
    setBusy(false);
    setError(failure);
    if (failure === null) onClose();
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="border-hairline-strong bg-surface sm:max-w-md" {...returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-fg">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-fg-tertiary break-words">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <FormError message={error} />
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
          >
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            disabled={busy}
            className={
              destructive
                ? "bg-danger-solid text-white hover:bg-danger-solid-hover"
                : "bg-brand-solid text-white hover:bg-brand-solid-hover"
            }
            onClick={() => void confirm()}
          >
            {busy ? <Spinner aria-hidden /> : null}
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
