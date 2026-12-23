import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A control that leads to the agent (#3892). Each place draws it only where its host handed a handler. */
export function AskAgentButton({
  label,
  onPress,
  className,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly className?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("h-7 text-xs font-medium text-fg-muted hover:text-brand gap-2", className)}
      // The handler takes no event: a host may hand one with a parameter of its own.
      onClick={() => onPress()}
    >
      <Bot aria-hidden strokeWidth={1.5} className="w-3 h-3" /> {label}
    </Button>
  );
}
