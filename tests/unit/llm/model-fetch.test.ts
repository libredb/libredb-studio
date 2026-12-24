import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { modelFetch } from "@/lib/llm/utils/model-fetch";
import { type RedirectingServers, startRedirectingServers } from "../../helpers/redirecting-servers";

let servers: RedirectingServers;
beforeAll(async () => {
  servers = await startRedirectingServers();
});
afterAll(() => servers.stop());

const send = modelFetch();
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
    const carried = modelFetch(async (address, init) => {
      const response = await fetch(address, init);
      controller.abort();
      return response;
    });
    await expect(
      carried(`${servers.first}/v1/call`, { method: "POST", body: "x", signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
    expect(servers.arrivals).toHaveLength(1);
  });
});
