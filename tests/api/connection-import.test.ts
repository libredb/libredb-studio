/**
 * `POST /api/connections/import` (src/app/api/connections/import/route.ts): the connection dialog posts a pasted text
 * for an engine whose catalog entry states an import, and the route answers what the importer the engine's provider
 * package exports read of it, for the person to pick an entry from. A legacy engine's import runs in the browser and is
 * refused here by name.
 *
 * The route refuses in its order: no session (401) and a spent `import` bucket (429), custom connections off (403)
 * before any byte of the body is read, a body over its bound (413) before or while it is read, a body that is not the
 * route's JSON object (400), an engine the catalog does not serve, an engine with no import read on the server (400),
 * a text over 1 MiB (413), and only then the importer, whose every failure answers `outcome: "failed"`.
 *
 * The importer is a planted package engine's (`withDialogFacts`, neutral id), installed in the real server catalog,
 * with the session the only module stood in for. Every marker is generated at run time; "the pasted text reaches no
 * log" captures every logger method, every console method, both standard streams and the audit buffer through the
 * route's every answer, and finds neither marker in any of them, nor in any answer but the read entries.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per case.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConnectionImportEntry, ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer } from "@/lib/audit";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { admittedFor, admittedManifest, withDialogFacts } from "../helpers/package-catalog";
import { importing, PLANTED_IMPORTER, throwing } from "../helpers/planted-connection-importers";

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "reader" }),
);

// The spread form, not a hand-written stub: only the session readers are replaced.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const session = await mockGetSession();
    return session === null ? { kind: "anonymous" } : { kind: "authenticated", session };
  }),
}));

const { POST } = await import("@/app/api/connections/import/route");

/** The planted engine whose import its package reads, and one whose declaration states no import. */
const IMPORTING = "acmeimporting";
const SILENT = "acmeimportsilent";

/** The importer the planted engine's table calls, set per case, and the texts it was handed. */
let importer: ProviderFunction = importing([]);
const handed: unknown[][] = [];

beforeAll(() => {
  const plant = (id: string, functions: Record<string, ProviderFunction>, edit = withDialogFacts) =>
    admittedFor(`acme-${id}`, admittedManifest(id, edit), { functions: { [id]: functions } });
  const composed = composeServerCatalog(
    [
      plant(IMPORTING, {
        [PLANTED_IMPORTER]: (...args: never[]) => {
          handed.push(args);
          return Reflect.apply(importer, undefined, args);
        },
      }),
      plant(SILENT, {}, (engine) => {
        withDialogFacts(engine);
        // An engine that offers no import leaves the member out (#3247).
        delete engine.connection.import;
        // A paste of its own would claim the importing engine's prefix, which the paste-scheme set rule refuses.
        engine.connection.connectionString = {
          accepted: true,
          dialogOffersUri: false,
          scheme: null,
          paste: null,
          seedCheck: null,
        };
      }),
    ],
    [],
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(composed);
});
afterAll(forgetServerCatalog);

const ENVIRONMENT = ["ALLOW_CUSTOM_CONNECTIONS", "GOVERNANCE_SOURCE", "RATE_LIMIT_IMPORT_MAX"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const name of ENVIRONMENT) saved[name] = process.env[name];
  for (const name of ENVIRONMENT) delete process.env[name];
  clearRateLimitState();
  handed.length = 0;
  importer = importing([]);
  mockGetSession.mockImplementation(async () => ({ role: "user", username: "reader" }));
});
afterEach(() => {
  for (const name of ENVIRONMENT) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** The route's URL. */
const URL = "http://localhost:3000/api/connections/import";

/** A post of `body` as it is, a text or a stream, with `headers`. */
function post(body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}): Request {
  return new Request(URL, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    // A stream body is sent half duplex, as a browser sends one.
    ...(typeof body === "string" ? {} : { duplex: "half" }),
  } as RequestInit);
}

/** A post of the route's own body. */
function postImport(type: unknown, text: unknown): Request {
  return post(JSON.stringify({ type, text }));
}

/** A body stream that records whether anything pulled it, and errors if it was. */
function untouchedBody(): { readonly stream: ReadableStream<Uint8Array>; readonly pulled: () => boolean } {
  let pulled = false;
  return {
    // A high water mark of 0 queues nothing ahead, so the stream is pulled only when a reader asks for a chunk.
    stream: new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.error(new Error("the route read a body it must refuse unread"));
        },
      },
      { highWaterMark: 0 },
    ),
    pulled: () => pulled,
  };
}

/** A body stream of `chunks` chunks of 1 MiB each, sent with no declared length. */
function chunkedBody(chunks: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === chunks) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(1_048_576).fill(0x20));
    },
  });
}

/** The route's answer: its status, its Cache-Control header and its body as text. */
async function answer(request: Request): Promise<{ status: number; cache: string | null; text: string }> {
  const response = await POST(request as never);
  return { status: response.status, cache: response.headers.get("cache-control"), text: await response.text() };
}

/** Two entries of the planted engine's form: one filling a secret and the SSL settings, one filling nothing. */
function plantedEntries(secret: string): ConnectionImportEntry[] {
  return [
    {
      name: "staging",
      fields: { host: "acme.staging", port: "7443", user: "reader", password: secret },
      ssl: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----\nAA\n" },
      notices: ["The proxy setting was not imported."],
    },
    { name: "local", fields: {}, notices: [] },
  ];
}

describe("POST /api/connections/import", () => {
  test("a package engine's import is answered by its importer on the server", async () => {
    const secret = randomUUID();
    const entries = plantedEntries(secret);
    importer = importing(entries, ["The entry prod names no server, so it was not imported."]);
    const text = `profile ${randomUUID()}`;

    const read = await answer(postImport(IMPORTING, text));
    expect([read.status, read.cache]).toEqual([200, "no-store"]);
    expect(JSON.parse(read.text)).toEqual({
      outcome: "read",
      entries,
      refusals: ["The entry prod names no server, so it was not imported."],
    });
    expect(handed).toEqual([[text]]);
  });

  test("an importer that throws answers the generic failure and nothing else", async () => {
    const marker = randomUUID();
    importer = throwing(new Error(marker));
    const failed = await answer(postImport(IMPORTING, `profile ${marker}`));
    expect([failed.status, failed.cache, JSON.parse(failed.text)]).toEqual([200, "no-store", { outcome: "failed" }]);
    expect(handed).toHaveLength(1);
  });

  test("a body over its bound is refused before it is read, or as soon as its sum passes the bound", async () => {
    const declared = untouchedBody();
    const refused = await answer(post(declared.stream, { "content-length": String(6_295_553) }));
    expect([refused.status, refused.cache]).toEqual([413, "no-store"]);
    expect(JSON.parse(refused.text)).toEqual({ error: "The request body is larger than this route reads." });
    expect(declared.pulled()).toBe(false);

    const chunked = await answer(post(chunkedBody(7)));
    expect([chunked.status, JSON.parse(chunked.text)]).toEqual([
      413,
      { error: "The request body is larger than this route reads." },
    ]);
    expect(handed).toEqual([]);
  });

  test("a body that is not the route's object is refused with a fixed sentence, and the importer is never called", async () => {
    const marker = randomUUID();
    const cases: [string, Request, number, string][] = [
      ["malformed JSON", post(`{"type":"${IMPORTING}","text":"${marker}`), 400, "The request body is not JSON."],
      ["an empty body", post(""), 400, "The request body is not JSON."],
      [
        "a list",
        post(JSON.stringify([IMPORTING, marker])),
        400,
        "The request body must be a JSON object of type and text.",
      ],
      [
        "an extra member",
        post(JSON.stringify({ type: IMPORTING, text: marker, name: marker })),
        400,
        "The request body must be a JSON object of type and text.",
      ],
      ["a type off the id form", postImport(`Acme ${marker}`, "x"), 400, "type must name an engine"],
      ["a type that is no text", postImport(42, "x"), 400, "type must name an engine"],
      ["a text that is no text", postImport(IMPORTING, { marker }), 400, "text must be a string"],
      [
        "a text over 1 MiB",
        postImport(IMPORTING, `${marker}${"x".repeat(1_048_576)}`),
        413,
        "The pasted text is larger than 1 MiB, the most Studio reads.",
      ],
      [
        "a text over 1 MiB in UTF-8 bytes alone",
        postImport(IMPORTING, "é".repeat(524_289)),
        413,
        "The pasted text is larger than 1 MiB, the most Studio reads.",
      ],
    ];
    for (const [name, request, status, sentence] of cases) {
      const refused = await answer(request);
      expect({ name, status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
        name,
        status,
        cache: "no-store",
        body: { error: sentence },
      });
      expect({ name, echoed: refused.text.includes(marker) }).toEqual({ name, echoed: false });
    }
    expect(handed).toEqual([]);
  });

  // A legacy engine's refusal left with LibreDB, the last legacy engine, when it moved into its provider package (#3182):
  // no legacy engine is left to name (backlog PP398).
  test("an engine the catalog does not serve and a package engine with no import are refused", async () => {
    const unknown = await answer(postImport("acmenoengine", "x"));
    expect([unknown.status, unknown.cache, JSON.parse(unknown.text).code]).toEqual([
      400,
      "no-store",
      "PROVIDER_UNKNOWN",
    ]);
    const refused = await answer(postImport(SILENT, "x"));
    expect({ status: refused.status, body: JSON.parse(refused.text) }).toEqual({
      status: 400,
      body: { error: "This engine has no import that is read on the server." },
    });
    expect(handed).toEqual([]);
  });

  test("an engine whose manifest leaves its import out is refused with the no-import sentence, and its importer is never looked up", async () => {
    const refused = await answer(postImport(SILENT, `profile ${randomUUID()}`));
    // A lookup of the importer of an engine that names none is a host defect the route's catch answers as a 500, so the
    // 400 with the route's own sentence shows the route asked the composed form and stopped there.
    expect({ status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
      status: 400,
      cache: "no-store",
      body: { error: "This engine has no import that is read on the server." },
    });
    expect(handed).toEqual([]);
  });

  test("with custom connections off the route answers 403 before it reads a byte of the body", async () => {
    for (const [name, value] of [
      ["ALLOW_CUSTOM_CONNECTIONS", "false"],
      ["GOVERNANCE_SOURCE", "postgres"],
    ] as const) {
      process.env[name] = value;
      const body = untouchedBody();
      const refused = await answer(post(body.stream));
      expect({ name, status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
        name,
        status: 403,
        cache: "no-store",
        body: { error: "Custom connections are disabled on this server", code: "CUSTOM_CONNECTIONS_DISABLED" },
      });
      expect({ name, pulled: body.pulled() }).toEqual({ name, pulled: false });
      // The order: a malformed body is not read either, so the answer is still the 403.
      const malformed = await answer(post("{"));
      expect({ name, status: malformed.status }).toEqual({ name, status: 403 });
      delete process.env[name];
    }
    expect(handed).toEqual([]);
  });

  test("no session answers 401 before anything, and a spent import bucket answers 429", async () => {
    mockGetSession.mockImplementation(async () => null);
    const body = untouchedBody();
    const anonymous = await answer(post(body.stream));
    expect([anonymous.status, anonymous.cache, body.pulled()]).toEqual([401, "no-store", false]);

    mockGetSession.mockImplementation(async () => ({ role: "user", username: "reader" }));
    process.env.RATE_LIMIT_IMPORT_MAX = "1";
    expect((await answer(postImport(IMPORTING, "x"))).status).toBe(200);
    const spent = await answer(postImport(IMPORTING, "x"));
    expect([spent.status, spent.cache, JSON.parse(spent.text).code]).toEqual([429, "no-store", "RATE_LIMITED"]);
    expect(handed).toHaveLength(1);
  });

  test("the pasted text reaches no log", async () => {
    const textMarker = randomUUID();
    const entryMarker = randomUUID();
    const text = `secret: ${textMarker}\npassword: ${entryMarker}\n`;
    const captured: unknown[] = [];
    const capture =
      (name: string) =>
      (...args: unknown[]) => {
        captured.push([name, ...args]);
        return true;
      };
    const spies = [
      ...(["debug", "info", "warn", "error"] as const).map((method) =>
        spyOn(logger, method).mockImplementation(capture(`logger.${method}`) as never),
      ),
      ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
        spyOn(console, method).mockImplementation(capture(`console.${method}`) as never),
      ),
      spyOn(process.stdout, "write").mockImplementation(capture("stdout") as never),
      spyOn(process.stderr, "write").mockImplementation(capture("stderr") as never),
    ];
    const answers: { name: string; text: string }[] = [];
    try {
      const run = async (name: string, request: Request) => answers.push({ name, text: (await answer(request)).text });
      // Scenario 1: read; the entry holds the entry marker as its secret.
      importer = importing(plantedEntries(entryMarker));
      await run("read", postImport(IMPORTING, text));
      // Scenario 2: the importer throws an Error whose message is the whole text.
      importer = throwing(new Error(text));
      await run("threw", postImport(IMPORTING, text));
      // Scenario 3: the body over its bound, holding the text.
      await run("over the body bound", post(`${JSON.stringify({ type: IMPORTING, text })}${" ".repeat(6_295_552)}`));
      // Scenario 4: a malformed body holding the text, a type holding it, and a text over 1 MiB holding it.
      await run("malformed", post(`{"type":"${IMPORTING}","text":${JSON.stringify(text)}`));
      await run("a type holding the text", postImport(text, text));
      await run("over the text bound", postImport(IMPORTING, `${text}${"x".repeat(1_048_576)}`));
      // Scenario 5: an engine with no import read on the server.
      await run("no import", postImport(SILENT, text));
      // Scenario 6: custom connections off.
      process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
      await run("custom connections off", postImport(IMPORTING, text));
      delete process.env.ALLOW_CUSTOM_CONNECTIONS;
      // Scenario 7: no session, then the bucket spent, which trips its audit line.
      mockGetSession.mockImplementation(async () => null);
      await run("no session", postImport(IMPORTING, text));
      mockGetSession.mockImplementation(async () => ({ role: "user", username: "reader" }));
      process.env.RATE_LIMIT_IMPORT_MAX = "1";
      clearRateLimitState();
      importer = throwing(text);
      await run("within the bucket", postImport(IMPORTING, text));
      await run("bucket spent", postImport(IMPORTING, text));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    // The bucket's trip wrote its audit line, so the capture is seen to hold what the route's guard logs.
    const audit = getServerAuditBuffer().getAll();
    expect(
      audit.some((event) => event.type === "rate_limit_exceeded" && event.target === "POST /api/connections/import"),
    ).toBe(true);
    expect(captured.length).toBeGreaterThan(0);
    const logged = JSON.stringify([captured.map((call) => (call as unknown[]).map(String)), captured, audit]);
    expect([logged.includes(textMarker), logged.includes(entryMarker)]).toEqual([false, false]);
    for (const { name, text: body } of answers) {
      if (name === "read") {
        const read = JSON.parse(body);
        expect(body.includes(textMarker)).toBe(false);
        expect(JSON.stringify({ ...read, entries: [] }).includes(entryMarker)).toBe(false);
        expect(read.entries[0].fields.password).toBe(entryMarker);
        continue;
      }
      expect({ name, echoed: [body.includes(textMarker), body.includes(entryMarker)] }).toEqual({
        name,
        echoed: [false, false],
      });
    }
  });
});
