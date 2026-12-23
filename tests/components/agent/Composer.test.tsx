import "../../setup-dom";

import React, { createRef } from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { Composer } from "@/components/agent/Composer";
import type { AgentPermission } from "@/lib/agent/types";
import { type Draft, EMPTY_DRAFT } from "@/components/agent/conversation-memory";
import { PERMISSIONS } from "@/components/agent/permission-labels";
import { wholeTab } from "@/components/agent/turn-attachments";

const realMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
});

const CHOICES = (["read-data", "suggest-only"] as const).map((permission) => ({
  permission,
  ...PERMISSIONS[permission],
  available: true,
}));

function composer(draft: Partial<Draft> = {}, over: Partial<Parameters<typeof Composer>[0]> = {}) {
  const [onSend, onStop, onChange] = [mock(() => {}), mock(() => {}), mock((_: Partial<Draft>) => {})];
  const onChoose = mock((_: AgentPermission) => {});
  const box = createRef<HTMLTextAreaElement>();
  const view = render(
    <Composer
      box={box}
      draft={{ ...EMPTY_DRAFT, ...draft }}
      placeholder="Ask about shop_db"
      choices={CHOICES}
      permission="read-data"
      working={false}
      stopping={false}
      canSend
      onChange={onChange}
      onChoose={onChoose}
      onSend={onSend}
      onStop={onStop}
      {...over}
    />,
  );
  return { ...view, onSend, onStop, onChange, onChoose, box: box.current as HTMLTextAreaElement };
}

describe("the keys of the box", () => {
  test("Enter sends, and only Enter", () => {
    const { box, onSend } = composer({ text: "Who?" });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(box, { key: "a" });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(box, { key: "Enter", repeat: true });
    expect(onSend).not.toHaveBeenCalled();
    const enter = createEvent.keyDown(box, { key: "Enter" });
    fireEvent(box, enter);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(enter.defaultPrevented).toBe(true);
  });

  test.each(["ctrlKey", "metaKey"])("%s and Enter send, and the page around does not hear them", (modifier) => {
    const run = mock(() => {});
    document.addEventListener("keydown", run);
    const { box, onSend } = composer({ text: "Who?" });
    fireEvent.keyDown(box, { key: "Enter", [modifier]: true });
    document.removeEventListener("keydown", run);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  test("on a touch keyboard Enter adds a line and the button sends", () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("coarse") })) as typeof window.matchMedia;
    const { box, onSend, getByRole, getByText } = composer({ text: "Who?" });
    const enter = createEvent.keyDown(box, { key: "Enter" });
    fireEvent(box, enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(getByRole("button", { name: "Send, can read data" }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(getByText("The Send button sends.")).toBeTruthy();
  });

  test("the box describes its keys", () => {
    const { box, getByText } = composer();
    expect(box.getAttribute("aria-describedby")).toBe(getByText("Enter sends. Shift and Enter add a line.").id);
    expect(box.getAttribute("aria-label")).toBe("Ask about shop_db");
  });
});

describe("Send and Stop", () => {
  test("an empty or blank question cannot be sent", () => {
    const { box, onSend, getByTestId } = composer({ text: "  \n" });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(getByTestId("agent-send"));
    expect(onSend).not.toHaveBeenCalled();
    expect(getByTestId("agent-send").getAttribute("aria-disabled")).toBe("true");
  });

  test("where nothing can be sent the button and the box name the reason, and the box can still be written in", () => {
    const { box, onSend, onChange, getByTestId } = composer({ text: "Who?" }, { canSend: false, describedBy: "why" });
    fireEvent.click(getByTestId("agent-send"));
    expect(onSend).not.toHaveBeenCalled();
    expect(getByTestId("agent-send").getAttribute("aria-describedby")).toBe("why");
    expect(box.getAttribute("aria-describedby")).toContain("why");
    fireEvent.change(box, { target: { value: "Who else?" } });
    expect(onChange).toHaveBeenCalledWith({ text: "Who else?" });
  });

  test("Send is Stop while an answer is written, and a question typed then waits in the box", () => {
    const { box, onSend, onStop, getByRole, queryByTestId, container } = composer({ text: "Next" }, { working: true });
    expect(queryByTestId("agent-send")).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Send when this answer is done, or stop it.");
    const stop = getByRole("button", { name: "Stop" });
    stop.focus();
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });

  test("an empty box says nothing about waiting", () => {
    expect(composer({}, { working: true }).container.textContent).not.toContain("Send when");
  });

  test("after Send the focus is in the box", () => {
    const { box, getByTestId } = composer({ text: "Who?" });
    fireEvent.click(getByTestId("agent-send"));
    expect(document.activeElement).toBe(box);
  });
});

test("an attachment is named and can be taken away", () => {
  const attachments = [wholeTab({ id: "a", name: "Query 1" }, "select 1"), wholeTab({ id: "b", name: "Query 2" }, "x")];
  const { box, onChange, getByRole } = composer({ attachments });
  expect(getByRole("list", { name: "Attached to your question" }).textContent).toBe("Query 1Query 2");
  fireEvent.click(getByRole("button", { name: "Remove Query 1" }));
  expect(onChange).toHaveBeenCalledWith({ attachments: [attachments[1]] });
  expect(document.activeElement).toBe(box);
});
