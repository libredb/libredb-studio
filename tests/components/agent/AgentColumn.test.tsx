/**
 * The agent's place in the row beside the editor: what it asks of the panel library, which needs a real layout and is
 * stood in for here. Its own behaviour is held in a browser (e2e/agent-box.spec.ts).
 */
import "../../setup-dom";

import React, { useEffect, useImperativeHandle, useState } from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import type { PanelProps } from "react-resizable-panels";

const STRIP = 36;
/** The panel the library would draw: its width, and what was asked of it. */
let width = 0;
let drawn: PanelProps;
const collapse = mock(() => resized(STRIP));
const resize = mock((to: number | string) => resized(Number(to)));

function resized(to: number): void {
  width = to;
  drawn.onResize?.({ inPixels: to, asPercentage: 0 }, "studio-agent", undefined);
}

mock.module("@/components/ui/resizable", () => ({
  ResizableHandle: () => <hr />,
  ResizablePanel: ({ children, ...props }: PanelProps) => {
    drawn = props;
    useState(() => (width = Number(props.defaultSize)));
    // The library knows a panel only after the commit that mounts it, and throws when it is asked before.
    const [known] = useState({ current: false });
    useEffect(() => void (known.current = true), [known]);
    const whenKnown =
      <Args extends unknown[], Answer>(act: (...args: Args) => Answer) =>
      (...args: Args): Answer => {
        if (!known.current) throw new Error("Panel constraints not found for Panel studio-agent");
        return act(...args);
      };
    useImperativeHandle(props.panelRef, () => ({
      collapse: whenKnown(collapse),
      resize: whenKnown(resize),
      expand: () => {},
      getSize: () => ({ inPixels: width, asPercentage: 0 }),
      isCollapsed: whenKnown(() => width <= STRIP),
    }));
    return <div>{children}</div>;
  },
}));

const { AgentColumn } = await import("@/components/agent/AgentColumn");

beforeEach(() => {
  collapse.mockClear();
  resize.mockClear();
});
afterEach(cleanup);

const column = (isHidden: boolean) => {
  const onHiddenChange = mock((_: boolean) => {});
  const toggle = React.createRef<HTMLButtonElement>();
  const drawnWith = (hidden: boolean) => (
    <AgentColumn side={{ isHidden: hidden, onHiddenChange, toggle }}>
      <button type="button" ref={toggle} key={String(hidden)}>
        {hidden ? "Show" : "Hide"}
      </button>
    </AgentColumn>
  );
  const view = render(drawnWith(isHidden));
  return { view, onHiddenChange, toggle, again: (hidden: boolean) => view.rerender(drawnWith(hidden)) };
};

describe("the agent's place beside the editor", () => {
  test("begins as wide as its text needs, or as its strip", () => {
    column(false);
    expect(drawn.defaultSize).toBe(400);
    cleanup();
    column(true);
    expect(drawn.defaultSize).toBe(STRIP);
    expect(drawn.collapsedSize).toBe(STRIP);
  });

  test("is hidden and shown with the width it had", () => {
    const { again } = column(false);
    act(() => resized(520));
    again(true);
    expect(collapse).toHaveBeenCalledTimes(1);
    again(false);
    expect(resize.mock.calls).toEqual([[520]]);
  });

  test("one that began as its strip is shown with the width its text needs", () => {
    const { again } = column(true);
    again(false);
    expect(resize.mock.calls).toEqual([[400]]);
  });

  test("dragged to its strip or out of it, it is hidden or shown, and the library is asked nothing", () => {
    const { again, onHiddenChange } = column(false);
    act(() => resized(STRIP));
    expect(onHiddenChange.mock.calls).toEqual([[true]]);
    again(true);
    act(() => resized(300));
    expect(onHiddenChange.mock.calls).toEqual([[true], [false]]);
    again(false);
    expect(collapse).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  test("a change of width alone hides and shows nothing", () => {
    const { onHiddenChange } = column(false);
    act(() => resized(350));
    expect(onHiddenChange).not.toHaveBeenCalled();
  });

  test("the button that took the place of the pressed one has the focus, and a page that opens gives it to none", () => {
    const { again, toggle, view } = column(false);
    expect(document.activeElement).toBe(document.body);
    toggle.current?.focus();
    again(true);
    expect(document.activeElement).toBe(view.getByText("Show"));
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    again(false);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});
