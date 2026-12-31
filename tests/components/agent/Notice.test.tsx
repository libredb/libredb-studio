import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { FactLines, Notice } from "@/components/agent/Notice";
import type { AgentTurnFailure } from "@/components/agent/turn-types";

afterEach(cleanup);

const failure = (over: Partial<AgentTurnFailure> = {}): AgentTurnFailure => ({
  cause: "model-timeout",
  tokens: null,
  sentence: null,
  packageSentence: null,
  modelError: null,
  ...over,
});
const notice = (over: Partial<React.ComponentProps<typeof Notice>> = {}) =>
  render(<Notice failure={failure()} connection="shop_db" model="m" keeps={false} actions={{}} {...over} />);

describe("a question that was not answered", () => {
  test("the sentence is an alert, and says that what was read is kept only where something is", () => {
    expect(notice().getByRole("alert").textContent).toBe("The model did not answer in time.");
    cleanup();
    expect(notice({ keeps: true }).container.textContent).toContain("What it read so far is kept below.");
  });

  test("one that was read again after a reload is not announced a second time", () => {
    expect(notice({ announced: false }).queryByRole("alert")).toBeNull();
  });

  test("Ask again calls once, and is absent without a host", () => {
    const again = mock(() => {});
    const { getByRole } = notice({ actions: { "ask-again": again } });
    const button = getByRole("button", { name: "Ask again" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(again).toHaveBeenCalledTimes(1);
    cleanup();
    expect(notice().queryByRole("button")).toBeNull();
  });

  test("Ask again that was refused can be pressed again", async () => {
    const again = mock(async () => false);
    const { getByRole } = notice({ actions: { "ask-again": again } });
    const button = getByRole("button", { name: "Ask again" });
    await act(async () => fireEvent.click(button));
    await act(async () => fireEvent.click(button));
    expect(again).toHaveBeenCalledTimes(2);
  });

  test("what the server said of a conversation it could not read is in Details, for an administrator only", () => {
    const unread = failure({ cause: "conversation-not-read", sentence: "The ledger is locked." });
    const { getByRole, container } = notice({ failure: unread, details: "qwen3.6" });
    expect(container.textContent).not.toContain("The ledger is locked.");
    fireEvent.click(getByRole("button", { name: "Details" }));
    expect(container.querySelector("blockquote")?.textContent).toBe("The ledger is locked.");
    cleanup();
    expect(notice({ failure: unread }).queryByRole("button", { name: "Details" })).toBeNull();
  });

  test("Check again can be pressed again", () => {
    const check = mock(() => {});
    const { getByRole } = notice({
      failure: failure({ cause: "context-window-too-small", sentence: "Too small." }),
      actions: { "check-again": check },
      fix: "Set it higher.",
    });
    fireEvent.click(getByRole("button", { name: "Check again" }));
    fireEvent.click(getByRole("button", { name: "Check again" }));
    expect(check).toHaveBeenCalledTimes(2);
    const fold = getByRole("button", { name: "How to fix it" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(document.getElementById(fold.getAttribute("aria-controls") ?? "")?.textContent).toBe("Set it higher.");
  });

  test("Details is for whoever can use them, and everybody else is told whom to ask", () => {
    const failed = failure({ cause: "model-unauthorized" });
    const admin = notice({ failure: failed, details: "Studio asks m at http://m:1." });
    expect(admin.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(admin.container.textContent).not.toContain("An administrator");
    cleanup();
    expect(notice({ failure: failed }).container.textContent).toContain(
      "An administrator can check the model settings.",
    );
  });

  test("the model server's error stands in Details, quoted, whatever can be done about the failure", () => {
    const said = { status: 401, code: "invalid_api_key", message: "Incorrect <b>key</b>." };
    const admin = notice({
      failure: failure({ cause: "model-unauthorized", modelError: said }),
      details: "Studio asks m at http://m:1.",
    });
    fireEvent.click(admin.getByRole("button", { name: "Details" }));
    expect(admin.container.textContent).toContain("Studio asks m at http://m:1.");
    expect(admin.container.textContent).toContain("The model server said (401, invalid_api_key):");
    expect(admin.container.querySelector("blockquote")?.textContent).toBe("Incorrect <b>key</b>.");
    cleanup();

    const unreachable = failure({ cause: "model-unreachable", modelError: { message: "connect ECONNREFUSED" } });
    const view = notice({ failure: unreachable, actions: { "ask-again": () => {} } });
    expect(view.getByRole("button", { name: "Ask again" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Details" }));
    expect(view.container.textContent).toContain("The error:");
    expect(view.container.textContent).toContain("connect ECONNREFUSED");
    cleanup();

    const other = notice({ failure: failure({ cause: "model-unreachable" }), details: "Studio asks m." });
    expect(other.queryByRole("button", { name: "Details" })).toBeNull();
  });

  test("a package's own words are quoted under their label", () => {
    const { container } = notice({
      failure: failure({ cause: "agent-principal-refused", packageSentence: "Use <b>a reader</b>." }),
    });
    expect(container.textContent).toContain("The provider package says:");
    expect(container.querySelector("blockquote")?.textContent).toBe("Use <b>a reader</b>.");
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("facts", () => {
  test("each stands on a line of its own, and none draws nothing", () => {
    const { container } = render(<FactLines facts={[{ kind: "no-query" }, { kind: "reply-cut" }]} />);
    expect([...container.querySelectorAll("li")].map((line) => line.textContent)).toEqual([
      "No query was run for this answer.",
      "The answer was cut at the model's limit.",
    ]);
    cleanup();
    expect(render(<FactLines facts={[]} />).container.innerHTML).toBe("");
  });
});
