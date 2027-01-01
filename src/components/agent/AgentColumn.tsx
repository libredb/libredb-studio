import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import type { AgentSide } from "./use-agent-side";

/** The panel's width when it opens. Its text needs it, whatever the window has. */
const PANEL_PX = 400;
const PANEL_MIN_PX = 300;
/** What a hidden panel leaves at the edge: the strip with its name, which shows it again. */
const STRIP_PX = 36;

/**
 * The agent's place in the row beside the editor, hidden and shown by its buttons or by dragging its edge. Its width is
 * in pixels also when the window changes: as a share of the row, a smaller window could make it narrow enough to hide.
 */
export function AgentColumn({ side, children }: { readonly side: AgentSide; readonly children: ReactNode }) {
  const { isHidden, onHiddenChange, toggle } = side;
  const panel = useRef<PanelImperativeHandle>(null);
  const openPx = useRef(PANEL_PX);
  const [firstPx] = useState(isHidden ? STRIP_PX : PANEL_PX);

  // Before the browser draws, so that the strip is never as wide as the panel. Not on the first draw, whose width is
  // `firstPx`: the library knows the panel only after it. Once a drag hid or showed it, it has its width already.
  const wasHidden = useRef(isHidden);
  useLayoutEffect(() => {
    if (wasHidden.current === isHidden) return;
    wasHidden.current = isHidden;
    if (panel.current !== null && panel.current.isCollapsed() !== isHidden) {
      if (isHidden) panel.current.collapse();
      else panel.current.resize(openPx.current);
    }
    // The pressed button is gone, and the one in its place takes the focus unless something else has it.
    if (document.activeElement === document.body) toggle.current?.focus();
  }, [isHidden, toggle]);

  return (
    <>
      <ResizableHandle className="w-1 bg-transparent hover:bg-brand-tint/30 transition-colors" />
      <ResizablePanel
        id="studio-agent"
        panelRef={panel}
        defaultSize={firstPx}
        minSize={PANEL_MIN_PX}
        maxSize="45"
        collapsible
        collapsedSize={STRIP_PX}
        groupResizeBehavior="preserve-pixel-size"
        onResize={({ inPixels }) => {
          const isStrip = panel.current?.isCollapsed() ?? isHidden;
          if (!isStrip) openPx.current = inPixels;
          if (isStrip !== isHidden) onHiddenChange(isStrip);
        }}
      >
        {children}
      </ResizablePanel>
    </>
  );
}
