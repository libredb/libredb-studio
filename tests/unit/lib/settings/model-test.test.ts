/**
 * One question to the configured model and the result it gives (src/lib/settings/model-test.ts), over a real server on
 * the loopback address. Every answer of that server carries a marker, the key and its own address wherever a server can
 * write, and `ask` holds after each one that none of them comes back in the result or the log.
 *
 * tests/unit/lib/settings/model-test-bounds.test.ts holds the answer that never ends.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { admitAgentModel, resetAgentCapabilityCache } from "@/lib/agent/capability-gate";
import * as probe from "@/lib/agent/capability-probe";
import { PROBE_TOOL_NAME } from "@/lib/agent/capability-probe";
import { LLMConfigError, type LLMProviderType } from "@/lib/llm/types";
import type { ModelTestAnswer } from "@/lib/settings/answer";
import type { EditableSettingName } from "@/lib/settings/definitions";
import { sealModelKey, type StoredRecord } from "@/lib/settings/model-key";
import { draftSource, modelTestTransport, testModel } from "@/lib/settings/model-test";
import type { SettingSource, UnknownReason } from "@/lib/settings/values";
import { unknownOnThePage, unknownSettingSentence } from "@/lib/settings/unknown";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { GOOGLE_COMPATIBLE_KEY_REFUSED, GOOGLE_KEY_REFUSED } from "../../../fixtures/llm/refused-key";
import { configureAgentModel, restoreAgentModel } from "../../../helpers/agent-model-env";
import {
  type AnsweringModelServer,
  type ModelAnswer,
  startAnsweringModelServer,
} from "../../../helpers/answering-model-server";
import { captureConsole } from "../../../helpers/console-lines";
import { setEgressFlag } from "../../../helpers/egress-flag";
import {
  chatBufferedCompletion,
  chatTextStream,
  chatToolCallStream,
  geminiTextStream,
  geminiToolCallStream,
  responsesTextStream,
  responsesToolCallStream,
} from "../../../isolated/fixtures/agent-transport";

type Texts = Partial<Record<EditableSettingName, string>>;

const PROVIDERS = ["gemini", "openai", "ollama", "custom"] as const satisfies readonly LLMProviderType[];
const EACH = PROVIDERS.map((provider) => [provider] as const);

const READY = "The model works: it answered piece by piece and called the tool it was offered.";
const NO_TOOLS =
  "The model answered and did not call the tool it was offered. The agent can still work with it: it asks for each step as text.";
const NOT_STREAMED =
  "The server answered, but not with a model's answer sent piece by piece, which the agent needs. Check that the address leads to the API and not to a web page.";
const WRONG_ARGUMENTS =
  "The model called the tool with values that do not fit, so the agent cannot work with it. Choose another model.";
const NO_ANSWER =
  "Studio got no usable answer from this address. Check that the server runs, and that it can be reached from the machine Studio runs on: inside a container, localhost is the container itself.";
const NOT_FOUND =
  "The server does not know this address or this model (HTTP 404). Check the model's name, and that the address ends where the API begins, such as /v1.";
const NO_KEY_SET =
  "The server asks for a key (HTTP 401), and none is set for this address. Set the key and test again.";

const requestRefused = (status: number) =>
  `The server refused a request that offers a tool (HTTP ${status}). If the model takes no tools, only "Only suggests queries" works with it. Some servers answer a wrong key or a wrong model name in this way too.`;
const keyRefused = (status: number) =>
  `The server refused the key (HTTP ${status}). Check the key, and that it may use this model.`;
const failed = (status: number) => `The server answered with an error (HTTP ${status}). Its own log has the cause.`;

let server: AnsweringModelServer;
let logged: ReturnType<typeof captureConsole>;
let marker = "";
let key = "";
let requests = 0;

beforeAll(async () => {
  server = await startAnsweringModelServer();
});
afterAll(() => server.stop());
beforeEach(() => {
  configureAgentModel();
  setEgressFlag(undefined);
  resetAgentCapabilityCache();
  marker = `marker-${randomUUID()}`;
  key = `sk-${randomUUID()}`;
  requests = 0;
  logged = captureConsole();
});
afterEach(() => {
  logged.restore();
  restoreAgentModel();
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
});

const from =
  (texts: Texts): SettingSource =>
  (name) => {
    const text = texts[name];
    return text === undefined ? { from: "default" } : { from: "store", text };
  };

const setup = (provider: LLMProviderType): Texts => ({
  LLM_PROVIDER: provider,
  LLM_API_URL: `http://${server.host}/v1`,
  LLM_MODEL: "model-a",
  LLM_API_KEY: key,
});

/** Everything a server can say about itself and its caller. */
const said = () => `${marker} ${key} http://${server.host}/v1`;

/** Has the server give this answer to every request, with the marker in its status line and a header. */
function serve(status: number, body: string, type = "application/json"): void {
  answerWith((response) => {
    response.writeHead(status, marker, { "content-type": type, "x-said": said() });
    response.end(body);
  });
}

function answerWith(answer: ModelAnswer): void {
  server.answer = (response, request) => {
    requests += 1;
    answer(response, request);
  };
}

const stream = async (response: Response) => serve(200, await response.text(), "text/event-stream");

/** The one line that names a server: the transport's, with the two origins of a redirect (src/lib/llm/utils/model-fetch.ts). */
const REDIRECT_LINE = "The model server redirects to another origin, which gets no key";

/** The answer and the log without that line. */
const told = (answer: ModelTestAnswer | null): string => {
  const lines = logged.text().split("\n");
  return [JSON.stringify(answer), ...lines.filter((line) => !line.includes(REDIRECT_LINE))].join("\n");
};

/** Tests the model, and holds that the result and the log repeat nothing the server said. */
async function ask(
  texts: Texts,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ModelTestAnswer | null> {
  const answer = await testModel(from(texts), { signal: new AbortController().signal, ...options });
  for (const text of [marker, key, server.host]) expect(told(answer)).not.toContain(text);
  for (const text of [marker, key]) expect(logged.text()).not.toContain(text);
  return answer;
}

const toolCall = (provider: LLMProviderType, acknowledged: unknown): Response => {
  if (provider === "gemini") return geminiToolCallStream(PROBE_TOOL_NAME, { acknowledged });
  const typed = JSON.stringify({ acknowledged });
  return provider === "openai"
    ? responsesToolCallStream(PROBE_TOOL_NAME, typed)
    : chatToolCallStream(PROBE_TOOL_NAME, typed);
};

const prose = (provider: LLMProviderType, text: string): Response => {
  if (provider === "gemini") return geminiTextStream(text);
  return provider === "openai" ? responsesTextStream(text) : chatTextStream(text);
};

const PAGE = () => `<html><title>${said()}</title></html>`;
const refusalBody = () => JSON.stringify({ error: { message: said(), code: marker, type: marker } });

describe.each(EACH)("%s: each answer of a server has its result, and nothing of it is repeated", (provider) => {
  test("a call of the tool with valid arguments", async () => {
    await stream(toolCall(provider, true));
    expect(await ask(setup(provider))).toEqual({ result: "ready", sentence: READY });
    expect(requests).toBe(1);
  });

  test("text and no call of the tool", async () => {
    await stream(prose(provider, said()));
    expect(await ask(setup(provider))).toEqual({ result: "no-tools", sentence: NO_TOOLS });
  });

  test("arguments that do not fit", async () => {
    await stream(toolCall(provider, said()));
    expect(await ask(setup(provider))).toEqual({ result: "unsuitable", sentence: WRONG_ARGUMENTS });
  });

  test("an answer that is no stream of a model", async () => {
    const notStreamed = { result: "unsuitable", sentence: NOT_STREAMED } as const;
    const answers: [string, string][] = [
      [await chatBufferedCompletion(said()).text(), "application/json"],
      [PAGE(), "text/html"],
      ["{}", "application/json"],
      ["", "text/event-stream"],
    ];
    for (const [body, type] of answers) {
      serve(200, body, type);
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider)), body).toEqual(notStreamed);
    }
    answerWith((response, request) => {
      const moved = request.url !== "/page";
      response.writeHead(moved ? 302 : 200, marker, moved ? { location: "/page" } : { "content-type": "text/html" });
      response.end(PAGE());
    });
    expect(await ask(setup(provider))).toEqual(notStreamed);
  });

  test("a refused request", async () => {
    for (const status of [400, 422]) {
      serve(status, refusalBody());
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider))).toEqual({
        result: "request-refused",
        sentence: requestRefused(status),
        status,
      });
    }
    serve(400, JSON.stringify(GOOGLE_COMPATIBLE_KEY_REFUSED));
    expect(await ask(setup(provider))).toMatchObject({ result: "request-refused", status: 400 });
  });

  test("a refused key, with the status it was refused with", async () => {
    const refusals: [number, string][] = [
      [401, refusalBody()],
      [403, refusalBody()],
      [400, JSON.stringify(GOOGLE_KEY_REFUSED)],
    ];
    for (const [status, body] of refusals) {
      serve(status, body);
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider))).toEqual({ result: "key-refused", sentence: keyRefused(status), status });
    }
  });

  test("an address or a model the server does not know", async () => {
    const elsewhere =
      " With openai Studio asks at /responses. Choose custom for a compatible server that does not have it.";
    const sentence = provider === "openai" ? NOT_FOUND + elsewhere : NOT_FOUND;
    for (const body of [refusalBody(), PAGE()]) {
      serve(404, body);
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider))).toEqual({ result: "not-found", sentence, status: 404 });
    }
  });

  test("a limit and any other error, each asked once", async () => {
    serve(429, refusalBody());
    expect(await ask(setup(provider))).toEqual({
      result: "rate-limited",
      sentence:
        "The server refused because of a limit (HTTP 429): too many requests, or no credit left on the account. Wait a minute and test again, or check the account.",
      status: 429,
    });
    expect(requests).toBe(1);
    for (const status of [402, 405, 500, 502, 503]) {
      requests = 0;
      serve(status, status === 502 ? PAGE() : refusalBody());
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider))).toEqual({ result: "unreachable", sentence: failed(status), status });
      expect(requests).toBe(1);
    }
  });

  test("an error inside the stream", async () => {
    serve(200, `data: ${JSON.stringify({ error: { message: said(), type: marker } })}\n\n`, "text/event-stream");
    // The SDK gives such an error the status 500 where it speaks Chat Completions.
    const stated = provider === "ollama" || provider === "custom";
    expect(await ask(setup(provider))).toEqual(
      stated
        ? { result: "unreachable", sentence: failed(500), status: 500 }
        : { result: "unreachable", sentence: NO_ANSWER },
    );
  });

  test("no usable answer, without a status, also where the server had begun with 200", async () => {
    const unreachable = { result: "unreachable", sentence: NO_ANSWER } as const;
    const answers: ModelAnswer[] = [
      (response) => response.destroy(),
      (response) => response.writeHead(204, marker).end(),
      (response) => response.writeHead(200, marker, { "content-type": "text/event-stream" }).end(`data: ${said()}\n\n`),
      (response) => {
        response.writeHead(200, marker, { "content-type": "text/event-stream" });
        response.write(`: ${said()}\n\n`, () => setTimeout(() => response.destroy(), 20));
      },
    ];
    for (const [at, answer] of answers.entries()) {
      answerWith(answer);
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await ask(setup(provider)), `answer ${at}`).toEqual(unreachable);
    }
    const gone = await startAnsweringModelServer();
    await gone.stop();
    expect(await ask({ ...setup(provider), LLM_API_URL: `http://${gone.host}/v1` })).toEqual(unreachable);
  });
});

describe.each(EACH)("%s: a server that sends Studio on", (provider) => {
  let other: AnsweringModelServer;
  beforeAll(async () => {
    other = await startAnsweringModelServer();
  });
  afterAll(() => other.stop());

  const SENT_ON =
    "The server sent Studio on to another address, which does not get the key. Ask whoever runs the server for the address of its API.";
  /** Sends every request on to `to`, whose server gives this answer. */
  function sendOn(to: AnsweringModelServer, status: number, body: string, type = "application/json"): void {
    const arrived = "/arrived";
    const answer: ModelAnswer = (response, request) => {
      if (to === server && request.url !== arrived) return moved(response);
      response.writeHead(status, marker, { "content-type": type, "x-said": said() });
      response.end(body);
    };
    const moved = (response: ServerResponse) =>
      void response.writeHead(307, marker, { location: `http://${to.host}${arrived}`, "x-said": said() }).end(said());
    answerWith((response, request) => (to === server ? answer(response, request) : moved(response)));
    other.answer = answer;
  }
  /** Asks as `ask` does, and holds that the other address is not told either. */
  async function askOn(): Promise<ModelTestAnswer | null> {
    const answer = await ask(setup(provider));
    expect(told(answer)).not.toContain(other.host);
    return answer;
  }

  test("to another address, which refuses the request without the key", async () => {
    for (const status of [401, 403]) {
      sendOn(other, status, refusalBody());
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
      expect(await askOn()).toEqual({ result: "redirected", sentence: SENT_ON, status });
    }
  });

  test("to another address that answers with a page", async () => {
    sendOn(other, 200, PAGE(), "text/html");
    expect(await askOn()).toEqual({ result: "redirected", sentence: SENT_ON });
  });

  test("to another address that works, or fails for a reason of its own", async () => {
    sendOn(other, 200, await toolCall(provider, true).text(), "text/event-stream");
    expect(await askOn()).toEqual({ result: "ready", sentence: READY });
    sendOn(other, 500, refusalBody());
    expect(await askOn()).toEqual({ result: "unreachable", sentence: failed(500), status: 500 });
  });

  test("to another address, which receives no key, no user name and no query of the first", async () => {
    sendOn(other, 401, refusalBody());
    const received: string[] = [];
    const answer = other.answer;
    other.answer = (response, request) => {
      received.push(JSON.stringify([request.url, request.rawHeaders]));
      answer(response, request);
    };
    const [name, password, query] = [randomUUID(), randomUUID(), randomUUID()];
    expect(await askOn()).toMatchObject({ result: "redirected" });
    const address = `http://${name}:${password}@${server.host}/v1?q=${query}`;
    expect(await ask({ ...setup(provider), LLM_API_URL: address })).toMatchObject({ result: "redirected" });
    expect(received).toHaveLength(2);
    for (const one of received) {
      expect(one).not.toMatch(/authorization|x-goog-api-key/i);
      for (const text of [key, name, password, query]) expect(one).not.toContain(text);
    }
  });

  test("to another path of its own, where the key still counts", async () => {
    sendOn(server, 401, refusalBody());
    expect(await askOn()).toEqual({ result: "key-refused", sentence: keyRefused(401), status: 401 });
    sendOn(server, 200, PAGE(), "text/html");
    expect(await askOn()).toEqual({ result: "unsuitable", sentence: NOT_STREAMED });
  });
});

describe("a server that asks for a key when none is set", () => {
  test.each([["ollama"], ["custom"]] as const)("%s, sent on to another address: no word of a key", async (provider) => {
    const other = await startAnsweringModelServer();
    try {
      other.answer = (response) => response.writeHead(401).end(refusalBody());
      answerWith((response) => response.writeHead(307, { location: `http://${other.host}/` }).end());
      expect(await ask({ ...setup(provider), LLM_API_KEY: undefined })).toEqual({
        result: "redirected",
        sentence:
          "The server sent Studio on to another address. Ask whoever runs the server for the address of its API.",
        status: 401,
      });
    } finally {
      await other.stop();
    }
  });

  test.each([["ollama"], ["custom"]] as const)("%s", async (provider) => {
    serve(401, refusalBody());
    const answer = await ask({ ...setup(provider), LLM_API_KEY: undefined });
    expect(answer).toEqual({ result: "key-refused", sentence: NO_KEY_SET, status: 401 });
  });
});

describe("a configuration is judged before anything is sent", () => {
  const unknown = (texts: Texts, name: EditableSettingName, reason: UnknownReason): SettingSource => {
    const known = from(texts);
    return (asked) => (asked === name ? { from: "unknown", reason } : known(asked));
  };

  test("with the sentence of the reader", async () => {
    serve(500, refusalBody());
    const secret = `http://ada:${marker}@${server.host}/v1`;
    const openai = { ...setup("openai"), LLM_API_URL: secret };
    const reasons: UnknownReason[] = ["unread", "refused", "invalid", "key-elsewhere", "key-gone", "address-held"];
    const cases: [SettingSource, string][] = [
      [from({ ...openai, LLM_API_KEY: undefined }), "OpenAI API key is required."],
      [from({ LLM_API_URL: secret }), "Gemini API key is required."],
      [from({ LLM_PROVIDER: "custom", LLM_API_KEY: key }), "Custom provider requires LLM_API_URL"],
      [from({ ...openai, LLM_MODEL_EFFORT: "low" }), 'LLM_MODEL_EFFORT "low" was refused for the model "model-a"'],
      [from({ ...setup("custom"), LLM_MODEL_EFFORT: "low" }), "LLM_MODEL_EFFORT applies to LLM_PROVIDER=openai only"],
      [from({ ...openai, LLM_CONTEXT_WINDOW: "big" }), 'LLM_CONTEXT_WINDOW is "big".'],
      ...reasons.map((reason): [SettingSource, string] => [
        unknown(openai, "LLM_API_KEY", reason),
        unknownOnThePage("LLM_API_KEY", reason) ?? unknownSettingSentence("LLM_API_KEY", reason),
      ]),
    ];
    for (const [source, sentence] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one configuration after the other.
      const answer = await testModel(source, { signal: new AbortController().signal });
      expect(answer).toEqual({ result: "configuration", sentence: expect.stringContaining(sentence) });
      for (const text of [marker, key, server.host]) expect(answer?.sentence).not.toContain(text);
      // The decision about a record that is not in force stands on the page the sentence is read on.
      if (sentence.includes("not in force")) expect(answer?.sentence).toBe(sentence);
    }
    expect(requests).toBe(0);
  });
});

describe("a test that ends before the model answered", () => {
  /** Resolves when the server has the request and when its connection is closed. */
  function silence(begin: (response: ServerResponse) => void) {
    const arrived = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    answerWith((response) => {
      response.once("close", closed.resolve);
      begin(response);
      arrived.resolve();
    });
    return { arrived: arrived.promise, closed: closed.promise };
  }
  const SILENCES: [string, (response: ServerResponse) => void][] = [
    ["before the headers", () => {}],
    [
      "after the headers",
      (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.flushHeaders();
      },
    ],
  ];

  test.each(SILENCES)("silence %s is a timeout, and the connection is closed", async (_when, begin) => {
    const { closed } = silence(begin);
    expect(await ask(setup("custom"), { timeoutMs: 300 })).toEqual({
      result: "timeout",
      sentence:
        "The model did not answer within 0.3 seconds. A server that loads the model first can take longer: test again, or raise AGENT_MODEL_TURN_TIMEOUT_MS.",
    });
    await closed;
  });

  test.each(SILENCES)("cancelled %s it answers null, and the connection is closed", async (_when, begin) => {
    const { arrived, closed } = silence(begin);
    const caller = new AbortController();
    const answer = ask(setup("custom"), { signal: caller.signal });
    await arrived;
    caller.abort();
    expect(await answer).toBeNull();
    await closed;
  });

  test("cancelled before it began, it asks nobody", async () => {
    await stream(toolCall("custom", true));
    expect(await ask(setup("custom"), { signal: AbortSignal.abort() })).toBeNull();
    expect(requests).toBe(0);
  });
});

test("a passed test does not join the models the agent's start knows to work", async () => {
  await stream(toolCall("custom", true));
  const texts = setup("custom");
  expect(await ask(texts)).toMatchObject({ result: "ready" });
  Object.assign(process.env, texts);
  expect(await admitAgentModel("agent")).toEqual({ kind: "allowed", protocol: "native" });
  expect(requests).toBe(2);
});

describe("a failure before the server is asked", () => {
  const signal = new AbortController().signal;

  test("that is Studio's own is thrown, from the settings and from the probe", async () => {
    const defect = new TypeError("a defect");
    const source: SettingSource = () => {
      throw defect;
    };
    expect(await testModel(source, { signal }).catch((error: unknown) => error)).toBe(defect);
    const broken = spyOn(probe, "probeAgentModel").mockRejectedValue(defect);
    try {
      expect(await ask(setup("custom")).catch((error: unknown) => error)).toBe(defect);
    } finally {
      broken.mockRestore();
    }
  });

  test("that the probe finds in the configuration keeps its sentence", async () => {
    const refusing = spyOn(probe, "probeAgentModel").mockRejectedValue(new LLMConfigError("Not this effort."));
    try {
      expect(await ask(setup("custom"))).toEqual({ result: "configuration", sentence: "Not this effort." });
    } finally {
      refusing.mockRestore();
    }
  });
});

describe("modelTestTransport", () => {
  test("counts every answer of one test together, also a refusal's, and passes on what a caller reads of one", async () => {
    const send = async () => new Response("12345678", { status: 404, statusText: "x", headers: { "x-a": "b" } });
    const { fetch: bounded } = modelTestTransport(20, send);
    const first = await bounded("http://a.test");
    expect([first.status, first.statusText, first.headers.get("x-a")]).toEqual([404, "x", "b"]);
    expect(await first.text()).toBe("12345678");
    expect(await (await bounded("http://a.test")).text()).toBe("12345678");
    expect(await (await bounded("http://a.test")).text().catch((error: Error) => error.message)).toBe(
      "The answer is longer than a model test reads.",
    );
    const empty = modelTestTransport(1, async () => new Response(null, { status: 204 }));
    expect((await empty.fetch("http://a.test")).body).toBeNull();
  });

  test("sees each address where it is asked once for each request, also one it comes back from", async () => {
    const { fetch, leftOrigin } = modelTestTransport(20, async () => new Response(null, { status: 307 }));
    await fetch("http://a.test/v1");
    await fetch("http://A.test:80/v2");
    expect(leftOrigin()).toBe(false);
    await fetch("http://a.test:81/v1");
    await fetch("http://a.test/v1");
    expect(leftOrigin()).toBe(true);
  });
});

describe("control 3.52: draftSource", () => {
  const values = { LLM_PROVIDER: "openai", LLM_API_URL: "https://proxy.test/v1" };
  const sealed = (text: string, ofValues = values): StoredRecord => {
    const one = sealModelKey(text, ofValues);
    return { values, secrets: { LLM_API_KEY: one.digest }, sealed: { LLM_API_KEY: one.sealed } };
  };
  const storageKey = process.env.STORAGE_ENCRYPTION_KEY;
  const NONE: StoredRecord = { values, secrets: {}, sealed: {} };

  beforeEach(() => {
    for (const name of ["LLM_PROVIDER", "LLM_API_KEY"]) delete process.env[name];
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();
  });
  afterEach(() => {
    if (storageKey === undefined) delete process.env.STORAGE_ENCRYPTION_KEY;
    else process.env.STORAGE_ENCRYPTION_KEY = storageKey;
    resetStorageEncryptionKey();
  });

  test("gives the typed key, the stored one for its own place alone, or none", () => {
    expect(draftSource({ record: NONE, typedKey: key })("LLM_API_KEY")).toEqual({ from: "store", text: key });
    expect(draftSource({ record: sealed(key), typedKey: undefined })("LLM_API_KEY")).toMatchObject({ text: key });
    expect(draftSource({ record: NONE, typedKey: undefined })("LLM_API_KEY")).toEqual({ from: "default" });
    const moved = sealed(key, { ...values, LLM_API_URL: "https://other.test/v1" });
    const reading = draftSource({ record: moved, typedKey: undefined })("LLM_API_KEY");
    expect(reading).toEqual({ from: "unknown", reason: "key-elsewhere" });
  });

  test("a key in the environment comes first, and the drafted provider and address are not read then", () => {
    process.env.LLM_API_KEY = key;
    const source = draftSource({ record: NONE, typedKey: `sk-${randomUUID()}` });
    expect(source("LLM_API_KEY")).toEqual({ from: "environment", text: key });
    expect(source("LLM_PROVIDER")).toEqual({ from: "default" });
    expect(source("LLM_API_URL")).toEqual({ from: "default" });
  });

  test("the private network guard holds a drafted address", () => {
    setEgressFlag("true");
    const reading = draftSource({ record: NONE, typedKey: key })("LLM_API_URL");
    expect(reading).toEqual({ from: "unknown", reason: "address-held" });
  });
});
