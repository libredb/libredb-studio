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

/** Asks before Admin is left while something typed on Settings is not saved. */
export function LeaveConfirm({
  action,
  onLeave,
  onStay,
}: {
  /** What leaving does, as its button says it. */
  action: string;
  onLeave: () => void;
  onStay: () => void;
}) {
  const returnFocus = useReturnFocus();
  return (
    <AlertDialog open onOpenChange={(open) => !open && onStay()}>
      <AlertDialogContent className="border-hairline-strong bg-surface sm:max-w-md" {...returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-fg">Leave Admin?</AlertDialogTitle>
          <AlertDialogDescription className="text-fg-tertiary">
            What you typed on Settings is not saved and will be lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            type="button"
            className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary"
          >
            Stay on Admin
          </AlertDialogCancel>
          <Button type="button" className="bg-brand-solid text-white hover:bg-brand-solid-hover" onClick={onLeave}>
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
