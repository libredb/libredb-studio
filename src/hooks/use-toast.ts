import { useCallback, type ReactNode } from "react";
import { toast as sonnerToast } from "sonner";

interface ToastParams {
  title: string;
  /** The toast grows with its text; a `BoundedMessage` keeps a long one from growing it past a few lines. */
  description?: ReactNode;
  /** `loading` is a toast that stays until a later toast with its id replaces it. */
  variant?: "default" | "destructive" | "loading";
  /** Replace the toast this id names (one `toast()` returned) instead of adding another. */
  id?: string | number;
  /** A button that answers the toast, which then stays longer. */
  action?: { readonly label: string; readonly onClick: () => void };
}

/** Long enough to read the toast and reach its button. */
const ACTION_MS = 10_000;

export function useToast() {
  const toast = useCallback(({ title, description, variant, id, action }: ToastParams): string | number => {
    const button = {
      action,
      duration: action && ACTION_MS,
      classNames: action && { actionButton: "max-md:h-11!" },
    };
    // `id` only when given, so a plain toast keeps passing `{ description }` alone. One that replaces another states
    // that it has no button, since sonner keeps what the new options leave out.
    const options = {
      description,
      ...(id !== undefined && { id }),
      ...((id !== undefined || action !== undefined) && button),
    };
    if (variant === "destructive") return sonnerToast.error(title, options);
    if (variant === "loading") return sonnerToast.loading(title, options);
    return sonnerToast.success(title, options);
  }, []);

  return { toast };
}
