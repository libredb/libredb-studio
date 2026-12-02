/**
 * MTConnect provider, end to end over answers an MTConnect agent gave.
 *
 * The package's record runs, served through the SDK's `serve` as Studio's host reaches it: the connection, the window
 * read, the guard, the streaming XML reader, the row shapes and the refusals. Only the agent is replaced, by a loopback
 * server that serves the captures in tests/fixtures/mtconnect, so the SDK's text transport runs too and nothing is
 * called through a back door. A request no capture matches fails the case by name rather than being answered with
 * something invented.
 *
 * The captures were taken by the live evidence script (tests/live/mtconnect-evidence.ts, Studio's until the move) from
 * the compose fixture (`mtconnect/agent:2.8.0.4@sha256:c42f9085...`), whose buffer's own edges are read from `current.xml` at run time
 * rather than typed here, and the two sequence numbers the cases use are derived from them the way the evidence script
 * derives them.
 *
 * WHY THE WINDOW HAS ITS OWN BLOCK BELOW: the legacy provider shipped reading the sequence window from `/sample?count=1`,
 * whose Header reports the window of its own ANSWER. It refused every `at` and every `from` above 2, telling the
 * reader the agent's next sequence number was 2, while the same agent answered those requests with 200. The captures
 * hold the difference: four of them carry the same firstSequence and lastSequence and four different nextSequence
 * values, so the cases can assert which Header a window may be read from.
 *
 * WHAT THIS FILE CANNOT SEE: every answer here is of one frozen moment, so the buffer in them never advances, and a
 * session that stayed open while the buffer moved is held by the live check, not here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { type AgentAnswer, type AgentServer, startAgentServer } from "../helpers/agent-server";
import { capture, errorCapture } from "../helpers/captures";
import { servedProvider, type ServedProvider } from "../helpers/served";
import { makeTlsMaterial } from "../helpers/tls-material";
import manifest from "../../libredb-provider.json" with { type: "json" };

/** One Header field of one capture, read rather than typed. */
const sequenceOf = (name: string, key: string): number => {
  const found = new RegExp(`${key}="(\\d+)"`).exec(capture(name));
  if (found === null) throw new Error(`${name}.xml carries no ${key}, and this file reads it`);
  return Number(found[1]);
};

/**
 * The window comes from the capture, not from this file, so re-running the evidence script against a fixture that has
 * been up longer does not turn these cases red for the wrong reason.
 */
const BUFFER = {
  first: sequenceOf("current", "firstSequence"),
  last: sequenceOf("current", "lastSequence"),
  next: sequenceOf("current", "nextSequence"),
} as const;
const AT = BUFFER.last - 5;
const FROM = BUFFER.last - 8;

/** One capture per request, keyed by the request line the agent saw. */
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["/probe", capture("probe")],
  ["/current", capture("current")],
  [`/current?at=${AT}`, capture("current-at")],
  [`/sample?from=${FROM}&count=5`, capture("sample-from")],
  ["/sample?count=1", capture("sample-count-1")],
  ["/sample?count=-5", capture("sample-count-minus")],
  ["/assets", capture("assets")],
  ["/asset/TOOL-1722", capture("asset-tool")],
  [`/current?path=${encodeURIComponent('//DataItem[@category="CONDITION"]')}`, capture("current-condition")],
]);

/**
 * Error documents an agent answered with, served with the agent's own 400. Both are verbatim answers of the demo
 * agent (tests/fixtures/mtconnect/2.8.0.3/README.md). The `path` one is the request it was captured for. The `from` one
 * stands for a buffer that moved on between the window read and the sample.
 */
const REFUSALS: ReadonlyMap<string, string> = new Map([
  [`/current?path=${encodeURIComponent("//DataItem[")}`, errorCapture("error-invalid-xpath")],
  [`/sample?from=${BUFFER.first}&count=5`, errorCapture("error-out-of-range")],
]);

/** A reverse proxy's own page where an observation read was asked for, served as nginx serves one. */
const PROXY_PAGE =
  "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>";
const PROXY_PAGES: ReadonlySet<string> = new Set(["/sample?count=2", `/current?at=${AT - 1}`]);

/** The Path prefix a reverse proxy puts in front of the agent; the fixture server answers under it too. */
const PROXY_PREFIX = "/mtc";

/** A Path prefix under which `/probe` answers a Streams document, which is MTConnect but no device model. */
const NOT_A_MODEL_PREFIX = "/not-a-model";

function answer(line: string): AgentAnswer | undefined {
  if (line === `${NOT_A_MODEL_PREFIX}/probe`) return capture("current");
  const prefix = [PROXY_PREFIX, NOT_A_MODEL_PREFIX].find((each) => line.startsWith(`${each}/`));
  const route = prefix === undefined ? line : line.slice(prefix.length);
  const refusal = REFUSALS.get(route);
  if (refusal !== undefined) {
    return (_request, response: ServerResponse) => {
      response.writeHead(400, { "content-type": "application/xml" });
      response.end(refusal);
    };
  }
  if (PROXY_PAGES.has(route)) {
    return (_request, response: ServerResponse) => {
      response.writeHead(502, { "content-type": "text/html" });
      response.end(PROXY_PAGE);
    };
  }
  return ANSWERS.get(route);
}

let agent: AgentServer;

const connected = async (connection: Readonly<Record<string, string | number>> = {}): Promise<ServedProvider> => {
  const provider = servedProvider({ connection: { host: "127.0.0.1", port: agent.port(), ...connection } });
  await provider.connect();
  return provider;
};

beforeAll(async () => {
  agent = await startAgentServer(answer);
});

afterAll(async () => {
  await agent.stop();
});

describe("the captures carry the fact the window rule rests on", () => {
  test("four answers of one buffer agree on first and last and differ on next", () => {
    const header = (name: string): { first: number; last: number; next: number } => ({
      first: sequenceOf(name, "firstSequence"),
      last: sequenceOf(name, "lastSequence"),
      next: sequenceOf(name, "nextSequence"),
    });
    const current = header("current");
    const windowed = ["sample-count-1", "sample-count-minus", "sample-from"].map(header);
    expect(current.next).toBe(current.last + 1);
    // The buffer's own edges are in every answer.
    for (const one of windowed) {
      expect({ first: one.first, last: one.last }).toEqual({ first: BUFFER.first, last: BUFFER.last });
    }
    // `nextSequence` is the one field a narrowing request rewrites, and it rewrites it by a different rule for each
    // key: a positive count reports the sequence after the FIRST row it returned, a negative count reports one below
    // the oldest it returned, and a `from` reports the sequence after the last row of the page it served.
    expect(windowed.map((one) => one.next)).toEqual([2, BUFFER.last - 5, FROM + 5]);
    expect(windowed.every((one) => one.next !== current.next)).toBe(true);
  });

  test("the captures, the README and the manifest's compatibility name one agent", () => {
    // Three links, so a capture taken from another agent cannot arrive unnoticed: the image the manifest states as
    // tested, the version the captures' own Header reports, and the README that records where they came from. A capture
    // from a different build breaks the middle link; a compatibility bump without a re-capture breaks the outer two.
    // The CI step holds the fourth link: the live check refuses an agent started from another digest.
    const tested = manifest.compatibility.flatMap((entry) => entry.tested);
    expect(tested).toHaveLength(1);
    const [{ version, image }] = tested as [{ version: string; image: { repository: string; digest: string } }];
    const readme = readFileSync(path.resolve(import.meta.dir, "..", "fixtures", "mtconnect", "README.md"), "utf8");
    expect(readme).toContain(`${image.repository}:${version}@${image.digest}`);
    expect(readme).toContain(`\`${version}\``);
    for (const name of ["probe", "current", "assets"]) {
      const header = /<Header[^>]*\sversion="([\d.]+)"/.exec(capture(name));
      expect(header, `${name}.xml carries no Header version`).not.toBeNull();
      expect((header as RegExpExecArray)[1], name).toBe(version);
    }
  });

  test("probe carries no sequence at all, so it cannot be a window source", () => {
    const probe = capture("probe");
    expect(probe).toContain("MTConnectDevices");
    expect(/firstSequence=|lastSequence=|nextSequence=/.test(probe)).toBe(false);
  });
});

describe("a read inside the buffer's window is served", () => {
  test("the window is read from an answer no key narrowed", async () => {
    agent.seen.length = 0;
    const provider = await connected();
    // The window read is the first request an open makes, and it is `/current`. If it were `/sample?count=1`, every
    // case below would refuse with "next sequence number of 2".
    expect(agent.seen[0]).toBe("/current");
    await provider.disconnect();
  });

  test("`at` inside the window answers rows rather than a refusal", async () => {
    const provider = await connected();
    const result = await provider.query(`GET /current?at=${AT}`);
    expect(result.rowCount).toBeGreaterThan(0);
    expect(result.rows.some((row) => String(row.value) === "LIBREDB-TEST.NC")).toBe(true);
    await provider.disconnect();
  });

  test("`from` inside the window answers rows rather than a refusal", async () => {
    const provider = await connected();
    const result = await provider.query(`GET /sample?from=${FROM}&count=5`);
    expect(result.rowCount).toBeGreaterThan(0);
    await provider.disconnect();
  });

  test("a sequence past the buffer is refused, and the refusal carries the agent's own next", async () => {
    const provider = await connected();
    agent.seen.length = 0;
    await expect(provider.query("GET /sample?from=999999999&count=5")).rejects.toThrow(
      `from is 999999999, past the agent's next sequence number of ${BUFFER.next}.`,
    );
    // The refusal is made before the read leaves: the agent is never asked for the sample. Two requests do reach it:
    // the model a fresh session reads, and the ONE window read the record makes before it refuses a `window` case,
    // since a window held since the open may be older than the buffer.
    expect(agent.seen.filter((line) => line.startsWith("/sample"))).toEqual([]);
    expect(agent.seen).toEqual(["/probe", "/current"]);
    await provider.disconnect();
  });
});

describe("the reads the issue promises", () => {
  test("probe answers the device model the fixture declares", async () => {
    const provider = await connected();
    const result = await provider.query("GET /probe");
    expect(result.rowCount).toBeGreaterThan(0);
    // The name column is the data item's path through the components, not its bare name.
    const names = result.rows.map((row) => String(row.name));
    expect(names).toContain("Axes:base/Linear:X/Xposition");
    expect(names).toContain("Controller:controller/Path:path1/execution");
    // Both devices of the answer are read, the agent's own and the machine's.
    const devices = [...new Set(result.rows.map((row) => String(row.device)))];
    expect(devices.sort()).toEqual(["Agent", "LIBREDB-LATHE-1722"]);
    await provider.disconnect();
  });

  test("current answers the values the device sent", async () => {
    const provider = await connected();
    const result = await provider.query("GET /current");
    const values = result.rows.map((row) => String(row.value));
    expect(values).toContain("3600");
    expect(values).toContain("ACTIVE");
    expect(values).toContain("LIBREDB-TEST.NC");
    await provider.disconnect();
  });

  test("assets answer one row, and one asset answers its own document", async () => {
    const provider = await connected();
    const list = await provider.query("GET /assets");
    expect(list.rowCount).toBe(1);
    expect(String(list.rows[0]?.assetId)).toBe("TOOL-1722");
    // The asset's own attributes travel as columns of the row, each named by the attribute the asset type declares.
    const one = await provider.query("GET /asset/TOOL-1722");
    expect(one.rowCount).toBe(1);
    const asset = one.rows[0] as Record<string, unknown>;
    expect({ toolId: String(asset.toolId), serialNumber: String(asset.serialNumber) }).toEqual({
      toolId: "T1722",
      serialNumber: "SN-1722",
    });
    await provider.disconnect();
  });

  test("a condition is read as a condition rather than as a sample", async () => {
    const provider = await connected();
    const result = await provider.query(`GET /current?path=${'//DataItem[@category="CONDITION"]'}`);
    expect(result.rowCount).toBe(1);
    const row = result.rows[0] as Record<string, unknown>;
    expect(String(row.category)).toBe("CONDITION");
    expect(String(row.nativeCode)).toBe("SYS-1722");
    await provider.disconnect();
  });
});

describe("an agent's error document reaches the reader on every route", () => {
  test("a path the agent refuses on current is the agent's sentence, not an empty grid", async () => {
    const provider = await connected();
    await expect(provider.query("GET /current?path=//DataItem[")).rejects.toThrow(
      "The path could not be parsed. Invalid syntax: //DataItem[ (INVALID_XPATH)",
    );
    await provider.disconnect();
  });

  test("a from the agent refuses on sample is the agent's sentence, not an empty grid", async () => {
    const provider = await connected();
    await expect(provider.query(`GET /sample?from=${BUFFER.first}&count=5`)).rejects.toThrow(
      "'from' must be greater than 29516470 (OUT_OF_RANGE)",
    );
    await provider.disconnect();
  });
});

describe("a proxy's page where observations were asked for is named, never walked", () => {
  test("on sample", async () => {
    const provider = await connected();
    await expect(provider.query("GET /sample?count=2")).rejects.toThrow(
      "its document's root element is html rather than an MTConnect one",
    );
    await provider.disconnect();
  });

  test("on current", async () => {
    const provider = await connected();
    await expect(provider.query(`GET /current?at=${AT - 1}`)).rejects.toThrow(
      "its document's root element is html rather than an MTConnect one",
    );
    await provider.disconnect();
  });
});

describe("the connection's Path prefix", () => {
  test("is put in front of every route the provider sends", async () => {
    agent.seen.length = 0;
    const provider = await connected({ apiPath: `${PROXY_PREFIX}/` });
    const result = await provider.query("GET /current");
    expect(result.rowCount).toBeGreaterThan(0);
    expect(agent.seen).toEqual([`${PROXY_PREFIX}/current`, `${PROXY_PREFIX}/probe`, `${PROXY_PREFIX}/current`]);
    await provider.disconnect();
  });
});

describe("a probe that answers no device model", () => {
  test("is refused by name, before any observation is read against it", async () => {
    const provider = await connected({ apiPath: `${NOT_A_MODEL_PREFIX}/` });
    await expect(provider.query("GET /current")).rejects.toThrow(
      "This address answered a document that is not an MTConnect device model.",
    );
    await provider.disconnect();
  });
});

describe("an agent served over https", () => {
  const material = makeTlsMaterial();
  let tlsAgent: AgentServer;

  beforeAll(async () => {
    tlsAgent = await startAgentServer(answer, material.server);
  });

  afterAll(async () => {
    await tlsAgent.stop();
  });

  test("is read with the CA the SSL / TLS panel carries", async () => {
    const provider = servedProvider({
      connection: { host: "127.0.0.1", port: tlsAgent.port() },
      tls: { mode: "verify-full", caCert: material.ca },
    });
    await provider.connect();
    const result = await provider.query("GET /current");
    expect(result.rowCount).toBeGreaterThan(0);
    await provider.disconnect();
  });

  test("is refused as a TLS failure when another CA is given, and nothing is asked over http", async () => {
    tlsAgent.seen.length = 0;
    agent.seen.length = 0;
    const provider = servedProvider({
      connection: { host: "127.0.0.1", port: tlsAgent.port() },
      tls: { mode: "verify-full", caCert: material.otherCa },
    });
    await expect(provider.connect()).rejects.toThrow("The TLS connection failed");
    expect(tlsAgent.seen).toEqual([]);
    expect(agent.seen).toEqual([]);
    await provider.disconnect();
  });
});
