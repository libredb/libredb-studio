/**
 * A text transport refused when it is built leaves no Agent behind: every check of `createTextTransport` runs before
 * the connection's Agent is constructed, the request header names and the signer included.
 *
 * node:http and node:https are mocked with Agents that count their constructions and otherwise are the runtime's own,
 * so a refusal that came after the Agent was built is seen even though such an Agent opens no socket. The runner starts
 * a process per file, so the mock reaches no other test file.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { LookupFunction } from "node:net";

const realHttp = { ...(await import("node:http")) };
const realHttps = { ...(await import("node:https")) };
const constructed = { http: 0, https: 0 };

class CountingHttpAgent extends realHttp.Agent {
  constructor(...args: ConstructorParameters<typeof realHttp.Agent>) {
    super(...args);
    constructed.http += 1;
  }
}

class CountingHttpsAgent extends realHttps.Agent {
  constructor(...args: ConstructorParameters<typeof realHttps.Agent>) {
    super(...args);
    constructed.https += 1;
  }
}

mock.module("node:http", () => ({ ...realHttp, Agent: CountingHttpAgent }));
mock.module("node:https", () => ({ ...realHttps, Agent: CountingHttpsAgent }));

const { createTextTransport, httpOrigin } = await import("@libredb/provider-sdk/net");
type TextOptions = Parameters<typeof createTextTransport>[0];

class CallerRefusal extends Error {}

const failures: TextOptions["failures"] = {
  refusal: (message) => new CallerRefusal(message),
  failure: (_kind, message) => new Error(message),
  unreachable: (endpoint) => new Error(`unreachable ${endpoint}`),
};

/** Never called: no case here opens a socket. */
const lookup = (() => {
  throw new Error("no socket is opened by a transport that is only built");
}) as unknown as LookupFunction;

const transports: Array<{ close(): void }> = [];
afterEach(() => {
  for (const transport of transports.splice(0)) transport.close();
  constructed.http = 0;
  constructed.https = 0;
});

function build(extra: Partial<TextOptions>, scheme: "http" | "https" = "http"): Error | undefined {
  try {
    transports.push(
      createTextTransport({
        origin: httpOrigin(scheme, "db.test", 9000, failures.refusal),
        tls: scheme === "https" ? { rejectUnauthorized: true, identity: "db.test" } : null,
        maxSockets: 1,
        headers: { "x-api": "k" },
        lookup: () => lookup,
        failures,
        ...extra,
      }),
    );
    return undefined;
  } catch (error) {
    return error as Error;
  }
}

describe("a text transport refused when it is built constructs no Agent", () => {
  test.each([
    ["a jsonContentType outside the list", "http", { jsonContentType: "text/plain" }],
    ["an https origin whose verification is not stated", "https", { tls: { identity: "db.test" } }],
    ["a lookup source that answers neither a lookup nor null", "http", { lookup: () => undefined }],
    ["a connection header the transport sets", "http", { headers: { Host: "db.test" } }],
    ["a request header name the connection sets", "http", { requestHeaderNames: ["x-api"] }],
    ["a signer with no names", "http", { signer: { headerNames: [], sign: () => ({}) } }],
    ["a signer naming a connection header", "https", { signer: { headerNames: ["x-api"], sign: () => ({}) } }],
  ] as const)("%s", (_label, scheme, extra) => {
    const error = build(extra as unknown as Partial<TextOptions>, scheme);
    expect({ caller: error instanceof CallerRefusal, constructed }).toEqual({
      caller: true,
      constructed: { http: 0, https: 0 },
    });
  });

  test("a transport that passes every check constructs exactly one, the control for the refusals above", () => {
    expect(build({ signer: { headerNames: ["authorization"], sign: () => ({}) } })).toBeUndefined();
    expect(constructed).toEqual({ http: 1, https: 0 });
    expect(build({}, "https")).toBeUndefined();
    expect(constructed).toEqual({ http: 1, https: 1 });
  });
});
