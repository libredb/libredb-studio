import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { FactLines, Notice } from "@/components/agent/Notice";
import type { AgentTurnFailure } from "@/components/agent/turn";

afterEach(cleanup);

const failure = (over: Partial<AgentTurnFailure> = {}): AgentTurnFailure => ({
  cause: "model-timeout",
  tokens: null,
  sentence: null,
  packageSentence: null,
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
