/**
 * What a run's ending records of the model server's error (#3891): what the server said, bounded, and never the key it
 * was called with. The failures are the real SDK's, over a scripted transport.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateText } from "ai";
import { randomUUID } from "node:crypto";
import { createAgentModel, mapAgentModelError } from "@/lib/agent/model-adapter";
import { MODEL_ERROR_CHARACTERS, modelErrorOf } from "@/lib/agent/model-error";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import { LLMConfigError } from "@/lib/llm/types";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";

const QUESTION = "how many orders were shipped";
let key = "";
let password = "";

beforeEach(() => {
  configureAgentModel();
  key = `sk-${randomUUID()}`;
  password = randomUUID();
  process.env.LLM_API_KEY = key;
});
afterEach(restoreAgentModel);

const scrub = () => ({ type: undefined, forms: secretForms([password]) });

/** What the ending records after a model server answered `body` with `status`. */
async function recorded(status: number, body: unknown, headers: Record<string, string> = {}) {
  const answer = new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    statusText: "Refused",
    headers: { "content-type": "application/json", ...headers },
  });
  const { model } = await createAgentModel({
    config: { provider: "custom", apiKey: key, model: "m", apiUrl: "http://model.test/v1" },
    fetch: (async () => answer) as unknown as typeof fetch,
  });
  const failure = await generateText({ model, prompt: QUESTION, maxRetries: 0 }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).not.toBeNull();
  return modelErrorOf(mapAgentModelError(failure, "custom"), scrub());
}

describe("what the model server said", () => {
  test("its status, its code and its message, and nothing of the request or a header", async () => {
    const error = await recorded(
      403,
      { error: { message: "This key may not use m.", type: "invalid_request_error", code: "model_not_allowed" } },
      { "x-request-id": "req-1" },
    );
    expect(error).toEqual({ status: 403, code: "model_not_allowed", message: "This key may not use m." });
  });

  test.each([
    ["an error that is a text", { error: "model not found" }, { status: 500, message: "model not found" }],
    [
      "an error whose code is a number beside a name",
      { error: { message: "Boom", code: 500, status: "INTERNAL" } },
      { status: 500, code: "INTERNAL", message: "Boom" },
    ],
    ["a page that is no JSON", "<html>bad gateway</html>", { status: 500, message: "Refused" }],
  ])("%s", async (_, body, expected) => {
    expect(await recorded(500, body)).toEqual(expected);
  });

  test("a server that could not be reached has no status", () => {
    const refused = mapAgentModelError(new Error("connect ECONNREFUSED 127.0.0.1:1"), "custom");
    expect(modelErrorOf(refused, scrub())).toEqual({ message: "connect ECONNREFUSED 127.0.0.1:1" });
  });

  test("a long message is cut and says so", async () => {
    const error = await recorded(500, { error: { message: "x".repeat(MODEL_ERROR_CHARACTERS + 1) } });
    expect(error?.message).toBe(`${"x".repeat(MODEL_ERROR_CHARACTERS)} (cut here by Studio)`);
    const whole = "x".repeat(MODEL_ERROR_CHARACTERS);
    expect((await recorded(500, { error: { message: whole } }))?.message).toBe(whole);
  });

  test("a setting Studio refused and a failure of its own are nothing a server said", () => {
    expect(modelErrorOf(new LLMConfigError("LLM_MODEL_EFFORT is wrong"), scrub())).toBeUndefined();
    expect(modelErrorOf(new Error("a fault"), scrub())).toBeUndefined();
  });
});

describe("the key is never recorded", () => {
  test("a server that answers 401 and repeats it, in any form", async () => {
    for (const form of secretForms([key])) {
      const error = await recorded(401, { error: { message: `Bad key ${form}`, code: `no_${form}` } });
      expect(JSON.stringify(error)).not.toContain(form);
      expect(error).toEqual({ status: 401, message: expect.stringContaining("contained the key of the model server") });
    }
  });

  test("a key behind the place of the cut", async () => {
    const error = await recorded(401, { error: { message: `${"x".repeat(MODEL_ERROR_CHARACTERS - 4)}${key}` } });
    expect(JSON.stringify(error)).not.toContain(key.slice(0, 4));
  });

  test("a part of it that the server left readable", async () => {
    for (const part of [`${key.slice(0, 7)}********${key.slice(-4)}.`, `sk-...${key.slice(-4)},`]) {
      const error = await recorded(401, { error: { message: `Incorrect API key provided: ${part} Find yours.` } });
      expect(error?.message).toBe("Incorrect API key provided: *** Find yours.");
    }
  });

  test("a key in the address of the model server", async () => {
    const inAddress = randomUUID();
    process.env.LLM_API_URL = `http://studio:${inAddress}@model.test/v1`;
    const error = await recorded(500, { error: { message: `no route to studio:${inAddress}` } });
    expect(JSON.stringify(error)).not.toContain(inAddress);
  });

  test("nor a credential of the connection the question was about", async () => {
    const error = await recorded(500, { error: { message: `cannot read ${password}` } });
    expect(error?.message).toBe(PROVIDER_TEXT_WITHHELD);
  });
});
