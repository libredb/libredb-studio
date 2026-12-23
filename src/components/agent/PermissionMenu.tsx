import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentPermission } from "@/lib/agent/types";
import { NAMES, permissionLocked } from "./copy";
import { PERMISSIONS } from "./permission-labels";
import type { PermissionChoice } from "./permissions";

/** What the agent may do with the next question, each choice beside the sentence that says what it reads. */
export function PermissionMenu({
  choices,
  permission,
  locked,
  onChange,
}: {
  readonly choices: readonly PermissionChoice[];
  readonly permission: AgentPermission;
  /** A question is being answered with this one, so it is not changed now. */
  readonly locked: boolean;
  readonly onChange: (permission: AgentPermission) => void;
}) {
  const { name } = PERMISSIONS[permission];
  const [open, setOpen] = useState(false);
  // Closed for good: one that came back after the answer would take the focus, and the next Enter would choose in it.
  if (locked && open) setOpen(false);
  return (
    <DropdownMenu open={open && !locked} onOpenChange={(next) => setOpen(next && !locked)}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="agent-permission"
          aria-label={`${NAMES.permission}: ${locked ? permissionLocked(permission) : name}`}
          // Not `disabled`, so that it can say why.
          aria-disabled={locked}
          className="-ml-1 h-7 gap-1 px-1.5 text-xs font-normal text-fg-secondary has-[>svg]:px-1.5 aria-disabled:opacity-50"
        >
          {name}
          <ChevronDown aria-hidden strokeWidth={1.5} className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" aria-label={NAMES.permission} className="w-80 max-w-[90vw]">
        <DropdownMenuRadioGroup
          value={permission}
          onValueChange={(next) => {
            const chosen = choices.find((choice) => choice.permission === next);
            if (chosen !== undefined) onChange(chosen.permission);
          }}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.permission}
              value={choice.permission}
              disabled={!choice.available}
              textValue={choice.name}
            >
              <span className="min-w-0">
                <span className="block text-sm">{choice.name}</span>
                <span className="block text-xs text-fg-secondary">{choice.body}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
