import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";
import type { LLMConfig } from "@/lib/llm/types";
import { modelFetch } from "@/lib/llm/utils/model-fetch";
import { type RedirectingServers, startRedirectingServers } from "../../helpers/redirecting-servers";

let servers: RedirectingServers;
beforeAll(async () => {
  servers = await startRedirectingServers();
});
afterAll(() => servers.stop());

/** Capital letters in place of the digits, so that no part of the key reads the same in the small letters of a host. */
const apiKey = randomUUID().replace(/\d/g, "x").toUpperCase();
const CONFIG: LLMConfig = { provider: "custom", model: "m", apiKey };

let warned: ReturnType<typeof spyOn>;
beforeEach(() => {
  warned = spyOn(logger, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  warned.mockRestore();
});

const send = modelFetch(CONFIG);
const post = (path = "/v1/call", signal?: AbortSignal) =>
  send(`${servers.first}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "studio", "x-any-key": randomUUID() },
    body: '{"a":1}',
    signal,
  });

/** What each request was, with whether it held the header of the first one. */
const requests = () =>
  servers.arrivals.map(({ origin, path, method, body, headers }) => ({
    at: `${origin === servers.first ? "first" : "second"}${path}`,
    method,
    body,
    type: headers["content-type"],
    key: headers["x-any-key"] !== undefined,
  }));

describe("modelFetch", () => {
  test.each([
    [301, "GET", "", undefined],
    [302, "GET", "", undefined],
    [303, "GET", "", undefined],
    [307, "POST", '{"a":1}', "application/json"],
    [308, "POST", '{"a":1}', "application/json"],
  ])("a POST answered with %i goes on as %s", async (status, method, body, type) => {
    servers.redirect({ "/v1/call": { status, location: "/moved" } });
    expect((await post()).status).toBe(200);
    expect(requests()[1]).toEqual({ at: "first/moved", method, body, type, key: true });
    expect(servers.arrivals).toHaveLength(2);
  });

  test("a GET stays one", async () => {
    servers.redirect({ "/v1/call": { status: 303, location: "/moved" } });
    await send(`${servers.first}/v1/call`);
    expect(servers.arrivals.map(({ method }) => method)).toEqual(["GET", "GET"]);
  });

  test("a header that was left out at another origin does not come back at the first", async () => {
    servers.redirect({
      "/v1/call": { status: 307, location: "step" },
      "/v1/step": { status: 307, location: `${servers.second}/on` },
      "/on": { status: 307, location: `${servers.first}/back` },
    });
    await post();
    expect(requests().map(({ at, key }) => [at, key])).toEqual([
      ["first/v1/call", true],
      ["first/v1/step", true],
      ["second/on", false],
      ["first/back", false],
    ]);
  });

  test.each(["first", "second"] as const)("a user name that a redirect to the %s names is not used", async (to) => {
    servers.redirect({ "/v1/call": { status: 307, location: servers[to].replaceAll("//", "//ada:pass@") } });
    expect((await post()).status).toBe(200);
    expect(servers.arrivals[1]).toMatchObject({ origin: servers[to], body: '{"a":1}' });
    expect(servers.arrivals[1].headers.authorization).toBeUndefined();
  });

  // Node's fetch refuses an address with a user name before anything is sent. Bun's sends it as Basic.
  test("the user name of the address stays with its origin", async () => {
    servers.redirect({
      "/v1/call": { status: 307, location: "/moved" },
      "/moved": { status: 307, location: `${servers.second}/on` },
    });
    await send(`${servers.first.replaceAll("//", "//ada:pass@")}/v1/call`);
    const users = servers.arrivals.map(({ headers }) => headers.authorization?.split(" ")[0]);
    expect(users).toEqual(["Basic", "Basic", undefined]);
  });

  test("an answer that names no address is the answer", async () => {
    servers.redirect({ "/v1/call": { status: 307 } });
    expect((await post()).status).toBe(307);
  });

  test.each([
    ["not a web address", "file:///etc/hostname", "redirect to an address that is not http or https"],
    ["not an address", "http://", "redirect to an address that is not http or https"],
  ])("a redirect to what is %s fails as an unreachable server does", async (_, location, reason) => {
    servers.redirect({ "/v1/call": { status: 307, location } });
    const failure = (await post().catch((error: unknown) => error)) as Error;
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure.message).toBe("fetch failed");
    expect((failure.cause as Error).message).toBe(reason);
    expect(servers.arrivals).toHaveLength(1);
  });

  test("twenty redirects are followed and no more", async () => {
    servers.redirect({ "/v1/call": { status: 307, location: "/v1/call" } });
    const failure = (await post().catch((error: unknown) => error)) as Error;
    expect(failure.message).toBe("fetch failed");
    expect((failure.cause as Error).message).toBe("redirect count exceeded");
    expect(servers.arrivals).toHaveLength(21);
  });

  test("an abort between two requests ends the call", async () => {
    servers.redirect({ "/v1/call": { status: 307, location: "/moved" } });
    const controller = new AbortController();
    const carried = modelFetch(CONFIG, async (address, init) => {
      const response = await fetch(address, init);
      controller.abort();
      return response;
    });
    await expect(
      carried(`${servers.first}/v1/call`, { method: "POST", body: "x", signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(servers.arrivals).toHaveLength(1);
  });

  // A caller that keeps one half of a split body holds the cancel of the other half open, as Next does for a GET.
  test("a redirect whose body is not given up yet is followed", async () => {
    const halves: unknown[] = [];
    const steps = [redirectTo("/login"), redirectTo("/login/form"), new Response("form")];
    const carried = modelFetch(CONFIG, async () => {
      const response = steps.shift() as Response;
      const [half, kept] = (response.body as ReadableStream<Uint8Array>).tee();
      halves.push(kept);
      return new Response(half, response);
    });
    const answer = await Promise.race([carried("https://h.test/v1", { method: "POST", body: "x" }), Bun.sleep(1000)]);
    expect(await answer?.text()).toBe("form");
    expect(halves).toHaveLength(3);
  });

  test("a redirect whose body cannot be given up is followed", async () => {
    const broken = new ReadableStream({ cancel: () => Promise.reject(new Error("closed")) });
    const { response } = await follow("https://h.test/v1", [
      new Response(broken, { status: 307, headers: { location: "/on" } }),
    ]);
    expect(response.status).toBe(200);
  });

  test.each([
    ["scheme", "http://h.test/b"],
    ["host", "https://g.test/b"],
    ["port", "https://h.test:8443/b"],
  ])("another %s is another origin", async (_, location) => {
    const { asked } = await follow("https://h.test/a", [redirectTo(location, 307)]);
    expect(asked.map(({ url, key }) => [url, key])).toEqual([
      ["https://h.test/a", true],
      [location, false],
    ]);
  });

  test("a Location is read against the address that answered it", async () => {
    const { asked } = await follow("https://h.test/v1/call", [
      redirectTo("https://g.test/deep/on"),
      redirectTo("step"),
    ]);
    expect(asked.map(({ url }) => url)).toEqual([
      "https://h.test/v1/call",
      "https://g.test/deep/on",
      "https://g.test/deep/step",
    ]);
  });

  test("the user name and the password of the address stay inside its origin, and do not come back to it", async () => {
    const password = randomUUID();
    const { asked } = await follow(`https://ada:${password}@h.test/a`, [
      redirectTo("/b"),
      redirectTo("https://g.test/c"),
      redirectTo("https://h.test/d"),
    ]);
    expect(asked.map(({ url }) => url)).toEqual([
      `https://ada:${password}@h.test/a`,
      `https://ada:${password}@h.test/b`,
      "https://g.test/c",
      "https://h.test/d",
    ]);
  });
});

const redirectTo = (location: string, status = 302) => new Response("moved", { status, headers: { location } });

/** What was asked, and the answer, when the servers answer with `redirects` in turn and then with 200. */
async function follow(address: string, redirects: Response[], config = CONFIG) {
  const asked: { url: string; key: boolean }[] = [];
  const carried = modelFetch(config, async (url, init) => {
    asked.push({ url: String(url), key: new Headers(init?.headers).has("x-any-key") });
    return redirects.shift() ?? new Response("answer");
  });
  const response = await carried(address, { method: "POST", headers: { "x-any-key": randomUUID() }, body: "x" });
  return { asked, response };
}

describe("the log of a redirect", () => {
  const WITHHELD = /^\(Studio withheld this text/;

  test("names both origins and nothing else of the addresses, once for each change of origin", async () => {
    const secret = randomUUID();
    await follow(`https://ada:${secret}@h.test/${secret}?q=${secret}`, [
      redirectTo("/same", 307),
      redirectTo(`http://eve:${secret}@g.test:8080/${secret}?q=${secret}#${secret}`, 307),
    ]);
    expect(warned.mock.calls).toEqual([
      [
        "The model server redirects to another origin, which gets no key",
        { provider: "custom", from: "https://h.test", to: "http://g.test:8080" },
      ],
    ]);
  });

  test("says nothing about a redirect inside one origin", async () => {
    await follow("https://h.test/a", [redirectTo("/b"), redirectTo("https://h.test:443/c")]);
    expect(warned).not.toHaveBeenCalled();
  });

  // The server that redirects names the next host, and it has the key. A URL writes a host in small letters.
  test.each([
    ["the key", (key: string) => key],
    ["a part of the key", (key: string) => key.slice(3, 20)],
  ])("does not show %s in a host name, as the next origin or as the one before it", async (_, shown) => {
    const named = shown(apiKey);
    await follow("https://h.test/a", [redirectTo(`https://x${named}.g.test/b`), redirectTo("https://g.test/c")]);
    expect(warned).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warned.mock.calls).toLowerCase()).not.toContain(named.toLowerCase());
  });

  test("does not show the user name, the password or the query of the address in a host name", async () => {
    const parts = ["User-", "Word-", "Token="].map((start) => `${start}${randomUUID()}`);
    const address = `https://${parts[0]}:${parts[1]}@h.test/v1?${parts[2]}`;
    for (const part of parts) {
      warned.mockClear();
      await follow(address, [redirectTo(`https://${part}.g.test/b`)], { ...CONFIG, apiUrl: address });
      expect(warned.mock.calls[0][1]).toEqual({
        provider: "custom",
        from: "https://h.test",
        to: expect.stringMatching(WITHHELD),
      });
    }
  });
});
