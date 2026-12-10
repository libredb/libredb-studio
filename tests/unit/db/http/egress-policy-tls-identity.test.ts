/**
 * `httpTransportFetch` handed a TLS identity (src/lib/db/http/egress-policy.ts): an https request through an SSH tunnel
 * dials the tunnel's local forward, so the URL's host is 127.0.0.1 and the certificate must be checked against the
 * tunnel's far end instead. With an identity the request takes node:https on either egress path and checks the
 * certificate against it; with none, or over plain http, each request takes the path it took before.
 *
 * Every handshake here is real, against a local listener presenting a leaf of a run-time CA (tests/helpers/tunnel-tls.ts).
 * The transport adds no CA of its own: the runtime's store is the trust, as it is for the runtime's fetch. The store is
 * read only when a process starts, so `node:https`'s request is wrapped to add the run-time CA in its place; on the
 * guarded path the wrapper also replaces the guard's lookup by one that answers 127.0.0.1, so the request dials the local
 * listener while the URL still names the public host the guard checked. The runner starts a process per file, so the wrapper reaches no other test file.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { LookupFunction } from "node:net";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import {
  FAR_END_HOST,
  type TlsListener,
  type TunnelTlsCertificates,
  tlsListener,
  tunnelTlsCertificates,
} from "../../../helpers/tunnel-tls";

let certificates: TunnelTlsCertificates;

/** Answers 127.0.0.1 for every name, in both of the lookup's callback shapes. */
const answersLoopback = ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
}) as unknown as LookupFunction;
/** The options of every request handed to node:https, as the transport built them. */
const httpsRequests: RequestOptions[] = [];

const realHttps = { ...(await import("node:https")) };
mock.module("node:https", () => ({
  ...realHttps,
  request: (options: RequestOptions, onResponse: (incoming: IncomingMessage) => void): ClientRequest => {
    httpsRequests.push(options);
    const local = options.lookup === undefined ? {} : { lookup: answersLoopback };
    return realHttps.request({ ...options, ...local, ca: certificates.ca }, onResponse);
  },
}));

/** Every URL handed to the runtime's fetch. */
const fetched: string[] = [];
globalThis.fetch = (async (input: string | URL) => {
  fetched.push(String(input));
  return new Response("fetched");
}) as unknown as typeof fetch;

const { httpTransportFetch } = await import("@/lib/db/http/egress-policy");

/** Presents the impostor's leaf, which names only the local forward. */
let local: TlsListener;
/** Presents the far end's own leaf, which names only db.far.test. */
let far: TlsListener;

beforeAll(async () => {
  certificates = tunnelTlsCertificates();
  local = await tlsListener({ leaf: certificates.local, preamble: "none" });
  far = await tlsListener({ leaf: certificates.far, preamble: "none" });
});

afterAll(async () => {
  await Promise.all([local.close(), far.close()]);
});

afterEach(() => {
  httpsRequests.length = 0;
  fetched.length = 0;
});

/** Runs `send`, which the listener ends by closing the connection, and answers how it ended. */
async function outcome(send: () => Promise<Response>): Promise<{ code: string | undefined; message: string }> {
  try {
    await send();
  } catch (error) {
    return { code: (error as { code?: string }).code, message: (error as Error).message };
  }
  return { code: undefined, message: "answered" };
}

/** How many connections `listener` saw take its certificate while `run` ran. */
async function applicationDataDuring(listener: TlsListener, run: () => Promise<unknown>): Promise<number> {
  const before = listener.applicationData();
  await run();
  return listener.applicationData() - before;
}

const IDENTITY = { identity: FAR_END_HOST };

/**
 * The refusal of a certificate that does not name the identity: the name checked, in Studio's own words, with no code
 * a caller would read as the runtime's and none of the names the certificate carries.
 */
const NAME_REFUSAL = {
  code: undefined,
  message: `the server's certificate does not name ${FAR_END_HOST}, the host the SSH tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID)`,
};

describe("httpTransportFetch with a TLS identity", () => {
  test("refuses a certificate that names only the address dialled, on the path that allows private hosts", async () => {
    let ended: Awaited<ReturnType<typeof outcome>> | undefined;
    const taken = await applicationDataDuring(local, async () => {
      ended = await outcome(() =>
        httpTransportFetch(`https://127.0.0.1:${local.port}/query`, {}, ALLOWS_PRIVATE_HOSTS, IDENTITY),
      );
    });
    expect(taken).toBe(0);
    expect(ended).toEqual(NAME_REFUSAL);
    expect(fetched).toEqual([]);
  });

  test("accepts a certificate that names the identity, dialled at the URL's address, on the path that allows private hosts", async () => {
    const taken = await applicationDataDuring(far, () =>
      outcome(() => httpTransportFetch(`https://127.0.0.1:${far.port}/query`, {}, ALLOWS_PRIVATE_HOSTS, IDENTITY)),
    );
    expect(taken).toBe(1);
    expect(httpsRequests).toHaveLength(1);
    expect(httpsRequests[0]).toMatchObject({
      hostname: "127.0.0.1",
      rejectUnauthorized: true,
      servername: FAR_END_HOST,
    });
    expect(httpsRequests[0].lookup).toBeUndefined();
    expect(fetched).toEqual([]);
  });

  test("checks the certificate against the identity on the guarded path, keeping the guard's lookup", async () => {
    const takenLocal = await applicationDataDuring(local, async () => {
      const ended = await outcome(() =>
        httpTransportFetch(`https://db.example.com:${local.port}/query`, {}, BLOCKS_PRIVATE_HOSTS, IDENTITY),
      );
      expect(ended).toEqual(NAME_REFUSAL);
    });
    expect(takenLocal).toBe(0);
    const takenFar = await applicationDataDuring(far, () =>
      outcome(() => httpTransportFetch(`https://db.example.com:${far.port}/query`, {}, BLOCKS_PRIVATE_HOSTS, IDENTITY)),
    );
    expect(takenFar).toBe(1);
    expect(httpsRequests.map((options) => options.servername)).toEqual([FAR_END_HOST, FAR_END_HOST]);
    expect(httpsRequests.every((options) => options.lookup !== undefined && options.agent === false)).toBe(true);
  });

  test("keeps the runtime's fetch for a plain http URL, which carries no certificate", async () => {
    const response = await httpTransportFetch("http://127.0.0.1:9/query", {}, ALLOWS_PRIVATE_HOSTS, IDENTITY);
    expect(await response.text()).toBe("fetched");
    expect(fetched).toEqual(["http://127.0.0.1:9/query"]);
    expect(httpsRequests).toEqual([]);
  });
});

describe("httpTransportFetch with no TLS identity", () => {
  test("keeps the runtime's fetch, which checks the URL's own host, on the path that allows private hosts", async () => {
    const response = await httpTransportFetch("https://db.example.com/query", {}, ALLOWS_PRIVATE_HOSTS, null);
    expect(await response.text()).toBe("fetched");
    expect(fetched).toEqual(["https://db.example.com/query"]);
    expect(httpsRequests).toEqual([]);
  });

  test("checks the URL's own host on the guarded path, sending no other server name", async () => {
    const taken = await applicationDataDuring(far, () =>
      outcome(() => httpTransportFetch(`https://db.example.com:${far.port}/query`, {}, BLOCKS_PRIVATE_HOSTS, null)),
    );
    expect(taken).toBe(0);
    expect(httpsRequests).toHaveLength(1);
    expect(httpsRequests[0].servername).toBeUndefined();
    expect(httpsRequests[0].checkServerIdentity).toBeUndefined();
  });
});
