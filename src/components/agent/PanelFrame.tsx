import { PanelRightClose, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { BUTTONS, NAMES } from "./copy";
import type { AgentSide } from "./use-agent-side";

/** The panel under 768 px: a sheet the shell opens and closes. */
export interface AgentSheet {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

function HideButton({ onHiddenChange, toggle }: AgentSide) {
  return (
    <Button
      ref={toggle}
      type="button"
      variant="ghost"
      size="icon-sm"
      className="size-7"
      aria-label={BUTTONS.hidePanel}
      title={BUTTONS.hidePanel}
      onClick={() => onHiddenChange(true)}
    >
      <PanelRightClose aria-hidden strokeWidth={1.5} className="size-4" />
    </Button>
  );
}

/** The panel's header and what stands under it, beside the editor or, with `sheet`, over the whole height of a phone. */
export function PanelFrame({
  about,
  buttons,
  sheet,
  side,
  onEscape,
  children,
}: {
  /** What the header says beside "Agent": the connection, or that these are the conversations. */
  readonly about: string | null;
  readonly buttons?: ReactNode;
  readonly sheet?: AgentSheet;
  /** Where the panel can be hidden: beside the editor. A sheet closes instead. */
  readonly side?: AgentSide;
  /** What Escape closes before it closes the sheet. */
  readonly onEscape?: () => void;
  readonly children: ReactNode;
}) {
  /** What had the focus when the sheet opened. The sheet has no trigger of its own to give it back to. */
  const opener = useRef<Element | null>(null);
  const frame = useRef<HTMLElement>(null);
  // The sheet hears Escape itself, wherever its focus is.
  const inPlace = sheet === undefined;
  useEffect(() => {
    const element = frame.current;
    if (!inPlace || onEscape === undefined) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onEscape();
    };
    element?.addEventListener("keydown", onKeyDown);
    return () => element?.removeEventListener("keydown", onKeyDown);
  }, [inPlace, onEscape]);
  const content = (
    <section
      ref={frame}
      aria-label={NAMES.panel}
      data-testid="agent-panel"
      className="flex h-full min-h-0 flex-col bg-surface"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-hairline bg-surface pr-1.5 pl-3">
        <h2 className="shrink-0 text-sm font-medium text-fg">{NAMES.panel}</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-secondary" title={about ?? undefined}>
          {about}
        </span>
        {buttons}
        {side !== undefined && <HideButton {...side} />}
        {sheet !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7"
            aria-label={BUTTONS.closePanel}
            onClick={() => sheet.onOpenChange(false)}
          >
            <X aria-hidden strokeWidth={1.5} className="size-4" />
          </Button>
        )}
      </header>
      {children}
    </section>
  );
  if (sheet === undefined) return content;
  return (
    <Sheet open={sheet.open} onOpenChange={sheet.onOpenChange}>
      <SheetContent
        side="bottom"
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (onEscape === undefined) return;
          event.preventDefault();
          onEscape();
        }}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // An answer that was written into the editor has given the focus to it while the sheet went away.
          if (document.activeElement !== document.body) return;
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
        data-testid="agent-sheet"
        // The sheet's own floating close would stand on the header's buttons; the header has one.
        className="h-dvh gap-0 border-0 bg-surface p-0 [&>button]:hidden"
      >
        <SheetTitle className="sr-only">{NAMES.panel}</SheetTitle>
        {content}
      </SheetContent>
    </Sheet>
  );
}
