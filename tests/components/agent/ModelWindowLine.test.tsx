import "../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ModelWindowLine } from "@/components/agent/ModelWindowLine";
import type { ModelWindow } from "@/lib/agent/context/window/model-window";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

/** The panel's model line (#3883): the model, and under it one sentence about its window. */

const SERVED: ModelWindow = { total: 32_768, basis: "served", overflow: "error" };

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

const answering = (json: unknown, status = 200) => mockGlobalFetch({ "/api/agent/window": { status, json } });

describe("the panel's model line", () => {
  test("names the model and says how large its window is and who said so", async () => {
    answering({ model: "qwen3.6:35b", window: SERVED });

    const view = render(<ModelWindowLine readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model")).textContent).toBe("Model: qwen3.6:35b");
    expect(view.getByTestId("agent-model-window").textContent).toBe(
      "Context window: 32,768 tokens, read from the model server.",
    );
  });

  test("a model that is not in memory has no window yet, and the line says when it will be read", async () => {
    answering({ model: "qwen3:0.6b", notLoaded: true });

    const view = render(<ModelWindowLine readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe(
      "The window is read when the first question starts.",
    );
  });

  test("says nothing before the server has answered", () => {
    answering({ model: "m", window: SERVED });

    expect(render(<ModelWindowLine readAgainOn="queued" />).container.textContent).toBe("");
  });

  test.each([
    ["a refusal", { error: "The agent runtime is not enabled on this server" }, 404],
    ["a body of another shape", { runId: "arun_1" }, 200],
  ])("%s is said to be unknown and never shown as a number", async (_name, body, status) => {
    answering(body, status);

    const view = render(<ModelWindowLine readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe("The context window could not be read.");
    expect(view.queryByTestId("agent-model")).toBeNull();
  });

  test("a request that does not arrive is said to be unreadable", async () => {
    mockGlobalFetch({
      "/api/agent/window": () => {
        throw new TypeError("network down");
      },
    });

    const view = render(<ModelWindowLine readAgainOn="queued" />);

    expect((await view.findByTestId("agent-model-window")).textContent).toBe("The context window could not be read.");
  });

  test("reads again when a run changes its state, because a question can load the model", async () => {
    let body: unknown = { model: "qwen3:0.6b", notLoaded: true };
    const fetchMock = mockGlobalFetch({ "/api/agent/window": () => ({ json: body }) });
    const view = render(<ModelWindowLine readAgainOn="running" />);
    await view.findByTestId("agent-model-window");

    body = { model: "qwen3:0.6b", window: { ...SERVED, total: 4_096, overflow: "silent" } };
    view.rerender(<ModelWindowLine readAgainOn="succeeded" />);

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
    const view = render(<ModelWindowLine readAgainOn="queued" />);
    view.unmount();
    release();
    await Bun.sleep(0);

    expect(view.container.textContent).toBe("");
  });
});
