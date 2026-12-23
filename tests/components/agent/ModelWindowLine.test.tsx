import "../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { ModelWindowLine } from "@/components/agent/ModelWindowLine";
import { type ModelWindowView, useModelWindow } from "@/components/agent/use-model-window";
import type { ModelWindow } from "@/lib/agent/context/window/model-window";
import type { AgentRunStatus } from "@/lib/agent/types";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

/** The panel's model line (#3883): the model, and under it one sentence about its window. */

/** How often the line told the panel that the window became large enough after a press. */
let roomRestored = 0;

/** The line as the panel draws it, over the hook that reads the route. */
function Line({ readAgainOn }: { readonly readAgainOn: AgentRunStatus }) {
  const view = useModelWindow(readAgainOn);
  return (
    <>
      <ModelWindowLine view={view} onRoomRestored={() => (roomRestored += 1)} />
      <span data-testid="too-small">{String(view.tooSmall)}</span>
    </>
  );
}

const SERVED: ModelWindow = { total: 32_768, basis: "served", overflow: "error" };

afterEach(() => {
  cleanup();
  roomRestored = 0;
  restoreGlobalFetch();
});

const answering = (json: unknown, status = 200) => mockGlobalFetch({ "/api/agent/window": { status, json } });

describe("the panel's model line", () => {
  test("names the model and says how large its window is and who said so", async () => {
    answering({ model: "qwen3.6:35b", window: SERVED });

    const view = render(<Line readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model")).textContent).toBe("Model: qwen3.6:35b");
    expect(view.getByTestId("agent-model-window").textContent).toBe(
      "Context window: 32,768 tokens, read from the model server.",
    );
  });

  test("a model that is not in memory has no window yet, and the line says when it will be read", async () => {
    answering({ model: "qwen3:0.6b", notLoaded: true });

    const view = render(<Line readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe(
      "The window is read when the first question starts.",
    );
  });

  test("says nothing before the server has answered", () => {
    answering({ model: "m", window: SERVED });

    expect(render(<Line readAgainOn="queued" />).queryByTestId("agent-model-window")).toBeNull();
  });

  test.each([
    ["a refusal", { error: "The agent runtime is not enabled on this server" }, 404],
    ["a body of another shape", { runId: "arun_1" }, 200],
  ])("%s is said to be unknown and never shown as a number", async (_name, body, status) => {
    answering(body, status);

    const view = render(<Line readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe("The context window could not be read.");
    expect(view.queryByTestId("agent-model")).toBeNull();
  });

  test("a request that does not arrive is said to be unreadable", async () => {
    mockGlobalFetch({
      "/api/agent/window": () => {
        throw new TypeError("network down");
      },
    });

    const view = render(<Line readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe("The context window could not be read.");
  });

  test("reads again when a run changes its state, because a question can load the model", async () => {
    let body: unknown = { model: "qwen3:0.6b", notLoaded: true };
    const fetchMock = mockGlobalFetch({ "/api/agent/window": () => ({ json: body }) });
    const view = render(<Line readAgainOn="running" />);
    await view.findByTestId("agent-model-window");

    body = { model: "qwen3:0.6b", window: { ...SERVED, total: 4_096, overflow: "silent" } };
    view.rerender(<Line readAgainOn="succeeded" />);

    await waitFor(() => {
      expect(view.getByTestId("agent-model-window").textContent).toBe(
        "Context window: 4,096 tokens, read from the model server.",
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("an answer that arrives after the panel is gone is dropped", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockGlobalFetch({
      "/api/agent/window": async () => {
        await gate;
        return { json: { model: "m", window: SERVED } };
      },
    });
    const view = render(<Line readAgainOn="queued" />);
    view.unmount();
    release();
    await Bun.sleep(0);

    expect(view.container.textContent).toBe("");
  });
});

/** The three ranges (#3884). */
describe("a window under the size the agent is tested with", () => {
  const FIX = "Set OLLAMA_CONTEXT_LENGTH=32768 on the Ollama server and restart it.";
  const served = (total: number, fix?: string) => ({
    model: "m",
    window: { ...SERVED, total },
    ...(fix === undefined ? {} : { fix }),
  });

  test("32,768 tokens say nothing beyond the model line", async () => {
    answering(served(32_768));
    const view = render(<Line readAgainOn="queued" />);
    await view.findByTestId("agent-model-window");

    expect(view.queryByTestId("agent-window-notice")).toBeNull();
    expect(view.getByTestId("too-small").textContent).toBe("false");
  });

  test.each([16_384, 32_767])(
    "%p tokens have a standing line with the repair, and nothing is refused",
    async (total) => {
      answering(served(total, FIX));
      const view = render(<Line readAgainOn="queued" />);

      const notice = await view.findByTestId("agent-window-notice");
      expect(notice.querySelector("p")?.textContent).toBe(
        `This model is served with ${total.toLocaleString("en-US")} tokens. We test from 32,768.`,
      );
      expect(view.getByTestId("agent-window-fix").textContent).toBe(`How to fix it${FIX}`);
      expect(view.queryByTestId("agent-window-check")).toBeNull();
      expect(view.getByTestId("too-small").textContent).toBe("false");
    },
  );

  test("16,383 tokens are refused, and checking again reads the window without a reload", async () => {
    let body: unknown = served(16_383, FIX);
    const fetchMock = mockGlobalFetch({ "/api/agent/window": () => ({ json: body }) });
    const view = render(<Line readAgainOn="queued" />);

    expect((await view.findByTestId("agent-window-notice")).querySelector("p")?.textContent).toBe(
      "The model server gives this model 16,383 tokens. The agent starts at 16,384 and is tested from 32,768. With 16,383, part of your question can be lost without an error.",
    );
    expect(view.getByTestId("too-small").textContent).toBe("true");

    // Nothing is announced before a person asks: the line is on the page like any other text.
    const status = view.getByRole("status");
    expect(status.textContent).toBe("");

    // Still too small: the button keeps the focus, a second press meanwhile asks nothing, and the result is announced.
    const check = view.getByTestId("agent-window-check") as HTMLButtonElement;
    check.focus();
    fireEvent.click(check);
    expect(check.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(check);
    expect(status.textContent).toBe("Reading the window again.");
    fireEvent.click(check);
    await waitFor(() => expect(check.getAttribute("aria-disabled")).toBe("false"));
    expect(document.activeElement).toBe(check);
    expect(status.textContent).toBe(view.getByTestId("agent-window-notice").querySelector("p")!.textContent);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(roomRestored).toBe(0);

    body = served(32_768);
    fireEvent.click(view.getByTestId("agent-window-check"));
    await waitFor(() => expect(view.queryByTestId("agent-window-notice")).toBeNull());
    expect(view.getByTestId("too-small").textContent).toBe("false");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(view.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Context window: 32,768 tokens, read from the model server.");
    // Told in an effect, which can run after the page has changed.
    await waitFor(() => expect(roomRestored).toBe(1));
  });

  test("a press while the page is still settling from the answer before it is not forgotten", () => {
    const answer = served(16_383, FIX);
    let found = (): void => {};
    /** Presses the button in the commit that drew it, before the effects of that render have run. */
    function PressedAtOnce() {
      const [view, setView] = useState<Omit<ModelWindowView, "checkAgain">>({
        answer,
        tooSmall: true,
        checking: false,
      });
      found = () => setView({ answer: served(32_768), tooSmall: false, checking: false });
      useLayoutEffect(() => document.querySelector<HTMLElement>("[data-testid=agent-window-check]")?.click(), []);
      const checkAgain = () => setView((now) => ({ ...now, checking: true }));
      return <ModelWindowLine view={{ ...view, checkAgain }} onRoomRestored={() => (roomRestored += 1)} />;
    }
    const view = render(<PressedAtOnce />);
    expect(view.getByTestId("agent-window-check").getAttribute("aria-disabled")).toBe("true");

    act(() => found());

    expect(view.queryByTestId("agent-window-notice")).toBeNull();
    expect(roomRestored).toBe(1);
  });

  test("a window that became large enough without a press moves nothing and announces nothing", async () => {
    let body: unknown = served(16_383, FIX);
    mockGlobalFetch({ "/api/agent/window": () => ({ json: body }) });
    const view = render(<Line readAgainOn="queued" />);
    await view.findByTestId("agent-window-check");

    body = served(32_768);
    view.rerender(<Line readAgainOn="running" />);
    await waitFor(() => expect(view.queryByTestId("agent-window-notice")).toBeNull());
    expect(view.getByRole("status").textContent).toBe("");
    expect(roomRestored).toBe(0);
  });

  test.each([
    ["a model that is not in memory", { model: "m", notLoaded: true }],
    ["an answer that could not be read", { error: "x" }],
  ])("%s refuses nothing: the run reads the window itself", async (_name, body) => {
    answering(body);
    const view = render(<Line readAgainOn="queued" />);
    await view.findByTestId("agent-model-window");

    expect(view.queryByTestId("agent-window-notice")).toBeNull();
    expect(view.getByTestId("too-small").textContent).toBe("false");
  });
});
