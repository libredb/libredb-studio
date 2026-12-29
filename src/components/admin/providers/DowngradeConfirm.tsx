"use client";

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

/**
 * The confirmation a plan needs when it moves a package to a lower version than the desired set holds: the server
 * refused the plan as `downgrade-unconfirmed` and named the packages; confirming plans it again with the downgrade
 * confirmed.
 */
export function DowngradeConfirm({
  packages,
  onConfirm,
  onCancel,
}: {
  packages: readonly string[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const returnFocus = useReturnFocus();
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="border-hairline-strong bg-surface sm:max-w-md" {...returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-fg">Plan a downgrade?</AlertDialogTitle>
          <AlertDialogDescription className="text-fg-tertiary">
            The plan moves these packages to a lower version than the desired set holds:
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc pl-5 font-mono text-sm text-fg">
          {packages.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
          >
            Cancel
          </AlertDialogCancel>
          <Button type="button" className="bg-brand-solid text-white hover:bg-brand-solid-hover" onClick={onConfirm}>
            Plan the downgrade
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
