"use client";

import { type ReactElement, useCallback, useRef } from "react";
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

/** The sentence under the box, empty while there is nothing to say. */
function lineOf({ status, names, failure }: ContainerList): string {
  if (status === "waiting") return `${names.length} found. Press List to choose.`;
  if (status === "empty") return "The server listed no name this account can see.";
  return failure ?? "";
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
  const { config, field, descriptor, onChange } = control;
  const list = useContainerList({ ...source, field });
  /** Set by the pointer that closed the menu, until its press ends: such a tap on List ends in a click of the button. */
  const closingPress = useRef(false);
  const endClosingPress = useCallback(() => {
    closingPress.current = false;
  }, []);
  const reading = list.status === "reading";
  const line = lineOf(list);
  const lineId = `${field}-list`;
  return (
    <ConnectionFieldControl
      {...control}
      onChange={(changed, value) => {
        // A failure speaks of the name that was there, as a test result does.
        if (list.status === "failed") list.close();
        onChange(changed, value);
      }}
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
              // A press is a whole click. The menu's trigger would act on the pointer going down, which is also how a
              // touch that scrolls the form begins; it skips an event that is prevented.
              onPointerDown={(e) => {
                e.preventDefault();
                endClosingPress();
              }}
              // Preventing it also cancels the press's own focus, and a focus left in the box typed in last would read
              // as someone still typing when the names arrive. Taken before the click, so the box left has settled.
              onPointerUp={(e) => e.currentTarget.focus()}
              onClick={() => {
                if (!closingPress.current) list.press();
              }}
              className="h-10 shrink-0 px-4 border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg-bright hover:bg-fill dark:hover:bg-fill text-xs font-medium"
            >
              {reading ? "Reading..." : "List"}
            </Button>
          </DropdownMenuTrigger>
          {/* No wider than the field's row, in the dialog and in the drawer of a narrow screen. */}
          <DropdownMenuContent
            align="end"
            onPointerDownOutside={({ detail }) => {
              // A menu that closed and still animates out reports a press too, which closes nothing, and only a press of
              // the main button ends in a click.
              if (list.status !== "open" || detail.originalEvent.button !== 0) return;
              closingPress.current = true;
              // On the document, so the button's own handler has read the mark by then.
              document.addEventListener("click", endClosingPress, { once: true });
              document.addEventListener("pointercancel", endClosingPress, { once: true });
            }}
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
