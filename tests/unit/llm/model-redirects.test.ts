/**
 * What a model call sends on when the model's server answers with a redirect, for every provider kind and every way a
 * call is made. The servers and the clients are real. The kinds come from the agent's registry, which is total over
 * `LLMProviderType`, so a kind added later is asked here too.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createAgentModel } from "@/lib/agent/model-adapter";
import { AGENT_PROVIDER_ADAPTERS, type AgentFetch } from "@/lib/agent/provider-registry";
import { createLLMProvider } from "@/lib/llm/factory";
import type { LLMConfig, LLMProviderType } from "@/lib/llm/types";
import { logger } from "@/lib/logger";
import { type Arrival, type RedirectingServers, startRedirectingServers } from "../../helpers/redirecting-servers";

const KINDS = Object.keys(AGENT_PROVIDER_ADAPTERS) as LLMProviderType[];
const QUESTION = "how many orders are open";

/** What the runtime writes for the connection itself, whatever the caller sends. */
const TRANSPORT = ["accept-encoding", "accept-language", "connection", "content-length", "host", "sec-fetch-mode"];
const sentHeaders = ({ headers }: Arrival) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !TRANSPORT.includes(name)));

async function ask(config: LLMConfig): Promise<void> {
  const provider = await createLLMProvider(config);
  await new Response(await provider.stream({ messages: [{ role: "user", content: QUESTION }] })).text();
}

async function drive(config: LLMConfig, fetch?: AgentFetch): Promise<void> {
  const { model } = await createAgentModel({ resolved: config, fetch });
  const { stream } = await model.doStream({ prompt: [{ role: "user", content: [{ type: "text", text: QUESTION }] }] });
  await stream.cancel();
}

let servers: RedirectingServers;
beforeAll(async () => {
  servers = await startRedirectingServers();
});
afterAll(() => servers.stop());

let warned: ReturnType<typeof spyOn>;
beforeEach(() => {
  warned = spyOn(logger, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  warned.mockRestore();
});

const configFor = (provider: LLMProviderType): LLMConfig => ({
  provider,
  apiKey: randomUUID(),
  model: "m",
  apiUrl: `${servers.first}/v1beta`,
});

describe.each(KINDS)("%s", (kind) => {
  describe.each([
    ["a chat answer", ask],
    ["the agent", drive],
  ] as const)("%s", (_, call) => {
    test("another origin gets the question, and no header but what describes it", async () => {
      servers.redirect({ "/v1beta*": { status: 307, location: `${servers.second}/moved` } });
      const config = configFor(kind);
      await call(config);

      const [asked, landed, ...more] = servers.arrivals;
      expect(more).toEqual([]);
      expect(landed).toMatchObject({ origin: servers.second, method: "POST", path: "/moved", body: asked.body });
      expect(landed.body).toContain(QUESTION);
      expect(Object.keys(sentHeaders(landed)).toSorted()).toEqual(["accept", "content-type", "user-agent"]);
      expect(JSON.stringify(landed)).not.toContain(config.apiKey as string);
      expect(warned.mock.calls).toEqual([
        [expect.stringContaining("another origin"), { provider: kind, from: servers.first, to: servers.second }],
      ]);
    });

    test("the same origin gets everything the first address got", async () => {
      servers.redirect({ "/v1beta*": { status: 308, location: "/moved" } });
      await call(configFor(kind));

      const [asked, landed, ...more] = servers.arrivals;
      expect(more).toEqual([]);
      expect(landed).toMatchObject({ origin: servers.first, method: "POST", path: "/moved", body: asked.body });
      expect(sentHeaders(landed)).toEqual(sentHeaders(asked));
    });
  });

  test("a transport handed to the agent carries each request of a redirect", async () => {
    servers.redirect({ "/v1beta*": { status: 307, location: `${servers.second}/moved` } });
    const config = configFor(kind);
    const carried: string[] = [];
    await drive(config, (input, init) => {
      carried.push(String(input));
      return fetch(input, init);
    });

    expect(carried).toEqual(servers.arrivals.map(({ origin, path }) => `${origin}${path}`));
    expect(carried).toHaveLength(2);
    expect(JSON.stringify(servers.arrivals[1])).not.toContain(config.apiKey as string);
  });

  test("the question about the window stays with the first origin", async () => {
    servers.redirect({ "/*": { status: 307, location: `${servers.second}/moved` } });
    await AGENT_PROVIDER_ADAPTERS[kind].readWindow(configFor(kind), {});

    expect(servers.arrivals.length).toBeGreaterThan(0);
    expect(new Set(servers.arrivals.map(({ origin }) => origin))).toEqual(new Set([servers.first]));
  });
});
