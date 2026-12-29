/**
 * What a run's ending records of the model server's error (#3891): what the server said, bounded, and never the key it
 * was called with. The failures are the real SDK's, over a scripted transport.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateText } from "ai";
import { randomUUID } from "node:crypto";
import { createAgentModel, mapAgentModelError } from "@/lib/agent/model-adapter";
import { loggedModelFailure, MODEL_ERROR_CHARACTERS, modelErrorOf } from "@/lib/agent/model-error";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import { LLMConfigError, LLMStreamError } from "@/lib/llm/types";
import { resolveConfig } from "@/lib/llm/utils/config";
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
  return modelErrorOf(mapAgentModelError(failure, "custom"), scrub(), resolveConfig());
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
    expect(modelErrorOf(refused, scrub(), resolveConfig())).toEqual({ message: "connect ECONNREFUSED 127.0.0.1:1" });
  });

  test("a long message is cut and says so", async () => {
    const error = await recorded(500, { error: { message: "x".repeat(MODEL_ERROR_CHARACTERS + 1) } });
    expect(error?.message).toBe(`${"x".repeat(MODEL_ERROR_CHARACTERS)} (cut here by Studio)`);
    const whole = "x".repeat(MODEL_ERROR_CHARACTERS);
    expect((await recorded(500, { error: { message: whole } }))?.message).toBe(whole);
  });

  test("a setting Studio refused and a failure of its own are nothing a server said", () => {
    expect(modelErrorOf(new LLMConfigError("LLM_MODEL_EFFORT is wrong"), scrub(), resolveConfig())).toBeUndefined();
    expect(modelErrorOf(new Error("a fault"), scrub(), resolveConfig())).toBeUndefined();
  });
});

test("what was sent is withheld from an error frame inside a stream too", () => {
  const data = { error: { message: `bad input: ${QUESTION}`, code: "invalid_input" } };
  const frame = Object.assign(new Error("The stream broke."), { data });
  const failure = mapAgentModelError(frame, "custom", [{ role: "user", content: QUESTION }]);
  expect(modelErrorOf(failure, scrub(), resolveConfig())).toEqual({
    code: "invalid_input",
    message: "(Studio withheld this text because it repeated part of the question or of the rows.)",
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
    for (const [part, shown] of [
      [`${key.slice(0, 7)}********${key.slice(-4)}.`, "***"],
      [`sk-...${key.slice(-4)},`, "***,"],
    ]) {
      const error = await recorded(401, { error: { message: `Incorrect API key provided: ${part} Find yours.` } });
      expect(error?.message).toBe(`Incorrect API key provided: ${shown} Find yours.`);
    }
  });

  test("a code that shows a part of it", async () => {
    const error = await recorded(401, { error: { message: "Bad key.", code: `sk-...${key.slice(-4)}` } });
    expect(error).toEqual({ status: 401, message: "Bad key." });
  });

  test("a key in the address of the model server", async () => {
    const inAddress = randomUUID();
    process.env.LLM_API_URL = `http://studio:${inAddress}@model.test/v1`;
    const error = await recorded(500, { error: { message: `no route to studio:${inAddress}` } });
    expect(JSON.stringify(error)).not.toContain(inAddress);
  });

  test("a user name in the address, which some gateways take the key as", async () => {
    const inAddress = `tok-${randomUUID()}`;
    process.env.LLM_API_URL = `http://${inAddress}@model.test/v1`;
    const refused = `Request cannot be constructed from a URL that includes credentials: ${process.env.LLM_API_URL}`;
    const failure = mapAgentModelError(new TypeError(refused), "custom");
    expect(modelErrorOf(failure, scrub(), resolveConfig())?.message).toBe(
      "Request cannot be constructed from a URL that includes credentials: http://model.test/v1",
    );
    expect(String(loggedModelFailure(failure, scrub(), resolveConfig()))).not.toContain(inAddress);
  });

  test("the key the failed question ran with, when another is configured by then", () => {
    const began = resolveConfig();
    process.env.LLM_API_KEY = `sk-${randomUUID()}`;
    const masked = `Refused for ${key.slice(0, 10)}... Check it.`;

    const failure = mapAgentModelError(new Error(`Bad key ${key}`), "custom");
    expect(modelErrorOf(failure, scrub(), began)?.message).toContain("contained the key of the model server");
    expect(String(loggedModelFailure(failure, scrub(), began))).not.toContain(key);
    expect(modelErrorOf(mapAgentModelError(new Error(masked), "custom"), scrub(), began)?.message).toBe(
      "Refused for *** Check it.",
    );
  });

  test("the start of it, where the server masked the rest", async () => {
    for (const dots of ["...", "\u2026"]) {
      const said = `Incorrect API key provided: "${key.slice(0, 10)}${dots}" Check it.`;
      expect((await recorded(401, { error: { message: said } }))?.message).toBe(
        'Incorrect API key provided: "***" Check it.',
      );
    }
    const said = "Still loading model... sk... wait.";
    expect((await recorded(503, { error: { message: said } }))?.message).toBe(said);
  });

  test("nor a credential of the connection the question was about", async () => {
    const error = await recorded(500, { error: { message: `cannot read ${password}` } });
    expect(error?.message).toBe(PROVIDER_TEXT_WITHHELD);
  });

  test("a credential of the connection in a word that is masked anyway is still named as one", async () => {
    const error = await recorded(500, { error: { message: `cannot read ****${password}` } });
    expect(error?.message).toBe(PROVIDER_TEXT_WITHHELD);
  });

  test("a log line keeps the status in front of a text that is withheld", () => {
    const failure = new LLMStreamError(`Bad key ${key}`, "custom");
    failure.stated = { status: 500 };
    expect((loggedModelFailure(failure, scrub(), resolveConfig()) as Error).message).toStartWith(
      "HTTP 500: (Studio withheld",
    );
  });
});

test("a failure from before the configuration was resolved is held to the connection's credentials alone", () => {
  const plain = new LLMConfigError("The model settings could not be read.");
  expect(loggedModelFailure(plain, scrub(), undefined)).toBe(plain);
  const holding = new LLMConfigError(`cannot read ${password}`);
  expect((loggedModelFailure(holding, scrub(), undefined) as Error).message).toBe(PROVIDER_TEXT_WITHHELD);
});
