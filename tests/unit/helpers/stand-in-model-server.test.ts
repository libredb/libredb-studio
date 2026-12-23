import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { streamText, tool } from "ai";
import { z } from "zod";
import { createAgentModel } from "@/lib/agent/model-adapter";
import { PROBE_TOOL_NAME, probeAgentModel } from "@/lib/agent/capability-probe";
import { modelWindowAnswer, windowForQuestion } from "@/lib/agent/model-window";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import {
  type StandInModelServer,
  type StandInOptions,
  startStandInModelServer,
} from "../../helpers/stand-in-model-server";

/** The stand-in is held to what Studio's own code reads from it: its window readers and its model calls. */

let server: StandInModelServer;
let running = false;

async function start(options: StandInOptions = {}): Promise<void> {
  server = await startStandInModelServer(options);
  running = true;
  configureAgentModel();
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_MODEL = server.model;
  process.env.LLM_API_URL = server.baseUrl;
}

afterEach(async () => {
  restoreAgentModel();
  if (running) await server.stop();
  running = false;
});

/** One streamed turn through the agent's own model, with a tool offered. */
async function turn(prompt: string) {
  const { model } = await createAgentModel();
  let failure: unknown;
  const result = streamText({
    model,
    prompt,
    maxRetries: 0,
    tools: { inspect_schema: tool({ description: "Reads the schema.", inputSchema: z.object({}) }) },
    onError: ({ error }) => {
      failure = error;
    },
  });
  let text = "";
  const calls: string[] = [];
  let input: number | undefined;
  for await (const part of result.fullStream) {
    if (part.type === "text-delta") text += part.text;
    if (part.type === "tool-call") calls.push(part.toolName);
    if (part.type === "finish") input = part.totalUsage.inputTokens;
  }
  return { text, calls, input, failure };
}

describe("what the stand-in answers", () => {
  test("the turns of its script in order, with the size of each request", async () => {
    await start({
      script: [{ toolCalls: [{ name: "inspect_schema", arguments: {} }] }, { text: "There are two tables." }],
    });

    const first = await turn("What is in this database?");
    const second = await turn("And now?");

    expect(first).toMatchObject({ text: "", calls: ["inspect_schema"], input: server.turns[0].sentTokens });
    expect(second).toMatchObject({ text: "There are two tables.", calls: [], input: server.turns[1].sentTokens });
    expect(server.turns[0]).toMatchObject({
      messages: [{ role: "user", text: "What is in this database?" }],
      tools: ["inspect_schema"],
    });
  });

  test("a turn past the end of its script is refused, and the refusal names the turn", async () => {
    await start({ script: [{ text: "Only one." }] });
    await turn("one");

    expect(String((await turn("two")).failure)).toContain("no answer for turn 2");
  });

  test("a function decides an answer from what was sent, and play starts a new script", async () => {
    await start({ script: (request) => ({ text: `You said ${request.messages[0].text}` }) });
    expect((await turn("hello")).text).toBe("You said hello");

    server.play([{ text: "new" }]);
    expect(server.requests).toEqual([]);
    expect((await turn("hello")).text).toBe("new");
  });

  test("a reported size can be scripted or left out, and a refusal is an answer too", async () => {
    await start({
      script: [
        { text: "a", reportedInput: 60 },
        { text: "b", reportedInput: "none" },
        { status: 429, body: { error: { message: "too many" } } },
      ],
    });

    expect((await turn("x")).input).toBe(60);
    expect((await turn("x")).input).toBeUndefined();
    expect((await turn("x")).failure).toMatchObject({ statusCode: 429 });
  });

  test("an answer waits as long as it is told to", async () => {
    await start({ script: [{ text: "a text of more than one piece", delayMs: 60, pieceDelayMs: 20 }] });

    const began = performance.now();
    expect((await turn("x")).text).toBe("a text of more than one piece");
    // Three pieces, and a timer may fire a millisecond early.
    expect(performance.now() - began).toBeGreaterThan(110);
  });

  test("the capability probe and the classifier are answered without the script", async () => {
    await start();

    expect((await probeAgentModel(await createAgentModel())).supported).toBe(true);
    const classified = await fetch(`${server.baseUrl}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        messages: [{ role: "system", content: "You classify a database task into exactly one workflow.\n..." }],
      }),
    });

    expect(await classified.json()).toMatchObject({ choices: [{ message: { content: "investigation" } }] });
    expect(server.requests.map((request) => request.purpose)).toEqual(["probe", "classification"]);
  });

  test("the words it knows the probe and the classifier by are the ones Studio sends", () => {
    const helper = readFileSync(path.join(import.meta.dir, "../../helpers/stand-in-model-server.ts"), "utf8");
    const classifier = readFileSync(
      path.join(import.meta.dir, "../../../src/lib/agent/workflow-classifier.ts"),
      "utf8",
    );
    expect(helper).toContain(`"${PROBE_TOOL_NAME}"`);
    expect(classifier).toContain(`"${/CLASSIFIER_WORDS = "(.+)"/.exec(helper)![1]}"`);
  });
});

describe("the window the stand-in states", () => {
  test.each(["vllm", "llama.cpp"] as const)("as %s, and it can be changed while the server runs", async (states) => {
    await start({ states, window: 16_384 });
    expect(await windowForQuestion(1_000)).toEqual({ total: 16_384, basis: "served", overflow: "error" });

    server.window = 32_768;
    expect((await windowForQuestion(1_000)).total).toBe(32_768);
  });

  test("not at all", async () => {
    await start({ states: "nothing" });
    expect((await windowForQuestion(1_000)).basis).toBe("assumed");
  });

  test("as a llama.cpp router, only once a completion loaded the model", async () => {
    await start({ states: "llama.cpp", window: 4_096, loaded: false, script: [{ text: "Done." }] });
    expect((await windowForQuestion(1_000)).basis).toBe("assumed");

    await turn("Hello.");
    expect(await windowForQuestion(1_000)).toEqual({ total: 4_096, basis: "served", overflow: "error" });
  });

  test("as an Ollama, only once the model was asked for", async () => {
    await start({ states: "ollama", window: 4_096, loaded: false });

    expect(await modelWindowAnswer()).toMatchObject({ notLoaded: true });
    expect(await windowForQuestion(1_000)).toEqual({ total: 4_096, basis: "served", overflow: "silent" });
    expect(server.asked).toContain("POST /api/generate");
  });
});

describe("a request that does not fit", () => {
  const long = "word ".repeat(9_000);

  test("is refused with llama.cpp's words, or with the answer it was given", async () => {
    await start({ window: 4_096, script: [{ text: "never" }] });
    const { failure } = await turn(long);
    const sent = server.turns[0].sentTokens;
    expect(sent).toBeGreaterThan(10_000);
    expect(String(failure)).toContain(`request (${sent} tokens) exceeds the available context size`);

    server.overflow = { refuse: { status: 413, body: { error: { message: "too large" } } } };
    expect((await turn(long)).failure).toMatchObject({ statusCode: 413 });
  });

  test("is cut without a word, and the reduced count is reported", async () => {
    await start({ states: "ollama", window: 4_096, script: [{ text: "I cannot see a question." }] });

    const { text, input } = await turn(long);

    expect(text).toBe("I cannot see a question.");
    expect(server.turns[0].sentTokens).toBeGreaterThan(10_000);
    expect(server.turns[0].readTokens).toBeLessThan(100);
    expect(input).toBe(server.turns[0].readTokens);
  });

  test("is measured by the room the server has, where that is less than it states", async () => {
    await start({ window: 32_768, capacity: 4_096, overflow: "cut", script: [{ text: "x" }] });

    expect((await turn(long)).input).toBeLessThan(100);
    expect((await windowForQuestion(1_000)).total).toBe(32_768);
  });
});
