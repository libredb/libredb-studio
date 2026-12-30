"use client";

import { type KeyboardEvent, type ReactElement, useRef } from "react";
import { ConnectionFieldControl, type ConnectionFieldControlProps } from "@/components/ConnectionFieldControl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type ContainerList, nameIn, useContainerList } from "@/hooks/use-container-list";
import { connectionFieldLabel } from "@/lib/db-ui-config";
import type { DrawnField } from "@/lib/db/connection-field-layout";
import { cn } from "@/lib/utils";

/** The keys that press a name in the menu, and with Arrow Down the ones that press List. */
const NAME_KEYS = ["Enter", " "];
const LIST_KEYS = [...NAME_KEYS, "ArrowDown"];

/**
 * Stops the repeats of a held key of `keys`, so that it presses once: each press of List can send the login again, and
 * a server may lock an account after a few it refused. The menu's own handlers skip an event that is prevented.
 */
function pressOnce(e: KeyboardEvent, keys: readonly string[]): void {
  if (e.repeat && keys.includes(e.key)) e.preventDefault();
}

/** What the button shows while the names are read, and the line says to a screen reader, which the button's name hides. */
const READING = "Reading...";

/** The line under the box, empty while there is nothing to say. */
function lineOf({ status, names, failure }: ContainerList): string {
  if (status === "reading") return READING;
  if (status === "waiting") return `${names.length} found. Press List to choose.`;
  if (status === "empty") return "The server listed no name this account can see.";
  return failure ?? "";
}

/**
 * A connection field whose value the server itself can list, such as its database: the field as every other is drawn,
 * with the List button beside its box, the names in a menu under the button and what became of the list under the box.
 */
export function ContainerListControl({
  list: source,
  onPick,
  ...control
}: Omit<ConnectionFieldControlProps<DrawnField>, "beside" | "below" | "describedBy"> & {
  readonly list: Omit<Parameters<typeof useContainerList>[0], "field" | "fieldLeftOut" | "button">;
  /** Called after a name chosen in the menu filled the box, which no change event says. */
  readonly onPick: () => void;
}): ReactElement {
  const { config, field, descriptor, onChange } = control;
  const button = useRef<HTMLButtonElement>(null);
  const list = useContainerList({ ...source, field, fieldLeftOut: config.containerFieldLeftOut === true, button });
  /** Set by the pointer that closed the menu, until List is next pressed: a tap on List that did ends in its click. */
  const closingPress = useRef(false);
  const reading = list.status === "reading";
  const line = lineOf(list);
  const lineId = `${field}-list`;
  /**
   * Writes where this list's login was looked up into the box that says it, where that box is empty: the chosen name
   * would otherwise move the login, and the server may know no such user there.
   */
  const keepLogin = () => {
    const { loginContainer } = config;
    if (loginContainer === undefined) return;
    const typed = source.connection();
    if (nameIn(typed, "user") === "" || nameIn(typed, loginContainer.field) !== "") return;
    onChange(loginContainer.field, list.readIn || loginContainer.unnamed);
  };
  return (
    <ConnectionFieldControl
      {...control}
      onChange={(changed, value) => {
        // A failure speaks of the name that was there, as a test result does.
        if (list.status === "failed") list.close();
        onChange(changed, value);
      }}
      // Not while the names are read: a box is not described by a word that is about to go.
      describedBy={line === "" || reading ? undefined : lineId}
      beside={
        <DropdownMenu open={list.status === "open"} onOpenChange={(open) => (open ? list.press() : list.close())}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={button}
              type="button"
              variant="outline"
              aria-label={`List names for ${connectionFieldLabel(config, field, descriptor.label)}`}
              // Not `disabled`, so that it keeps the focus.
              aria-busy={reading}
              // A press is a whole click. The menu's trigger would act on the pointer going down, which is also how a
              // touch that scrolls the form begins; it skips an event that is prevented.
              onPointerDown={(e) => {
                e.preventDefault();
                closingPress.current = false;
              }}
              // Preventing it also cancels the press's own focus, and a focus left in the box typed in last would keep
              // the names waiting when they arrive. Taken before the click, so the box left has settled.
              onPointerUp={(e) => e.currentTarget.focus()}
              onKeyDown={(e) => pressOnce(e, LIST_KEYS)}
              onClick={(e) => {
                // A click that no pointer made, such as a screen reader's, has a `detail` of 0 and closed nothing.
                if (!closingPress.current || e.detail === 0) list.press();
                closingPress.current = false;
              }}
              className="h-10 shrink-0 px-4 border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg-bright hover:bg-fill dark:hover:bg-fill text-xs font-medium"
            >
              {reading ? READING : "List"}
            </Button>
          </DropdownMenuTrigger>
          {/* No wider than the field's row, in the dialog and in the drawer of a narrow screen. */}
          <DropdownMenuContent
            align="end"
            onPointerDownOutside={() => {
              // A menu that closed and still animates out reports a press too, which closes nothing.
              if (list.status === "open") closingPress.current = true;
            }}
            className="max-w-[min(27rem,calc(100vw-2rem))] max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))]"
          >
            {list.names.map((name) => (
              <DropdownMenuItem
                key={name}
                title={name}
                // The key that pressed List can still be held when the names open under it.
                onKeyDown={(e) => pressOnce(e, NAME_KEYS)}
                onSelect={() => {
                  onChange(field, name);
                  keepLogin();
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
            reading ? "sr-only" : "block text-xs break-words not-empty:mt-2",
            list.status === "failed" ? "text-danger" : "text-fg-muted",
          )}
        >
          {line}
        </output>
      }
    />
  );
}
