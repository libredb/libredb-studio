"use client";

import type { ReactElement } from "react";
import { ConnectionFieldControl, type ConnectionFieldControlProps } from "@/components/ConnectionFieldControl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type ContainerList, useContainerList } from "@/hooks/use-container-list";
import { connectionFieldLabel } from "@/lib/db-ui-config";
import type { DrawnField } from "@/lib/db/connection-field-layout";
import { cn } from "@/lib/utils";

/**
 * The sentence under the box. A failure's words are the server's own, and where the box holds a name a second sentence
 * says what to do if that name is the cause, which the browser cannot tell.
 */
function lineOf({ status, names, failure }: ContainerList, value: string): string {
  if (status === "waiting") return `${names.length} found. Press List to choose.`;
  if (status === "empty") return "The server listed no name this account can see.";
  if (failure === null) return "";
  if (value.trim() === "") return failure;
  return `${failure}${failure.endsWith(".") ? "" : "."} If the name in the box is wrong, empty it and press List again.`;
}

/**
 * A connection field whose value the server itself can list, such as its database: the field as every other is drawn,
 * with the List button beside its box, the names in a menu under the button and what became of the list under the box.
 */
export function ContainerListControl<Field extends DrawnField>({
  list: source,
  onPick,
  ...control
}: Omit<ConnectionFieldControlProps<Field>, "beside" | "below" | "describedBy"> & {
  readonly list: Omit<Parameters<typeof useContainerList>[0], "field">;
  /** Called after a name chosen in the menu filled the box, which no change event says. */
  readonly onPick: () => void;
}): ReactElement {
  const { config, field, descriptor, value, onChange } = control;
  const list = useContainerList({ ...source, field });
  const reading = list.status === "reading";
  const line = lineOf(list, value);
  const lineId = `${field}-list`;
  return (
    <ConnectionFieldControl
      {...control}
      describedBy={line === "" ? undefined : lineId}
      beside={
        <DropdownMenu open={list.status === "open"} onOpenChange={(open) => (open ? list.press() : list.close())}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              aria-label={`List names for ${connectionFieldLabel(config, field, descriptor.label)}`}
              // Not `disabled`, so that it keeps the focus.
              aria-busy={reading}
              // The menu's trigger cancels the press's own focus, and a focus left in the box typed in last would read
              // as someone still typing when the names arrive.
              onPointerDown={(e) => e.currentTarget.focus()}
              className="h-10 shrink-0 px-4 border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg-bright hover:bg-fill dark:hover:bg-fill text-xs font-medium"
            >
              {reading ? "Reading..." : "List"}
            </Button>
          </DropdownMenuTrigger>
          {/* No wider than the field's row, in the dialog and in the drawer of a narrow screen. */}
          <DropdownMenuContent
            align="end"
            className="max-w-[min(27rem,calc(100vw-2rem))] max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))]"
          >
            {list.names.map((name) => (
              <DropdownMenuItem
                key={name}
                title={name}
                onSelect={() => {
                  onChange(field, name);
                  onPick();
                }}
                className="text-xs"
              >
                <span className="truncate">{name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      }
      below={
        // Mounted while it is empty too, so a screen reader announces the sentence.
        <output
          id={lineId}
          className={cn(
            "block text-xs break-words not-empty:mt-2",
            list.status === "failed" ? "text-danger" : "text-fg-muted",
          )}
        >
          {line}
        </output>
      }
    />
  );
}
