/**
 * `POST /api/connections/paste` (src/app/api/connections/paste/route.ts): the connection dialog posts a pasted text for
 * an engine whose paste names a reader its provider package exports, once the text starts with one of the engine's
 * declared claims, and the route answers what that reader read of it.
 *
 * The route refuses in the import route's order: no session (401) and a spent `paste` bucket (429), custom connections
 * off (403) before any byte of the body is read, a body over its bound (413) before or while it is read, a body that is
 * not the route's JSON object (400), an engine the catalog does not serve, an engine whose paste names no reader (400),
 * a text over 16 KiB (413), a text none of the engine's claims claims (400), and only then the reader, whose every
 * failure answers `outcome: "failed"`.
 *
 * The reader is a planted package engine's (`withDialogFacts`, neutral id), installed in the real server catalog, with
 * the session the only module stood in for. Every marker is generated at run time; "no part of the text is logged"
 * captures every logger method, every console method, both standard streams and the audit buffer through the route's
 * every answer, and finds no marker in any of them.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per case.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer } from "@/lib/audit";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { admittedFor, admittedManifest, withDialogFacts, withUrlForm } from "../../helpers/package-catalog";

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

const { POST } = await import("@/app/api/connections/paste/route");

/**
 * The planted engine whose paste names a reader (`withDialogFacts` names `pasteReader`, claiming `acmeform://`), one
 * whose paste states a URL form, and one whose connection string reads no paste.
 */
const READING = "acmepasting";
const FORM = "acmepasteform";
const NONE = "acmepastenone";

/** The reader the planted engine's table calls, set per case, and the texts it was handed. */
let reader: ProviderFunction = answering({ outcome: "unclaimed" });
const handed: unknown[][] = [];

/** A reader answering a fresh copy of `answer` for every text. */
function answering(answer: unknown): ProviderFunction {
  return () => structuredClone(answer);
}

/** A reader that throws `value`. */
function throwing(value: unknown): ProviderFunction {
  return () => {
    throw value;
  };
}

beforeAll(() => {
  const plant = (id: string, edit: (engine: Parameters<typeof withDialogFacts>[0]) => void) =>
    admittedFor(`acme-${id}`, admittedManifest(id, edit), {
      functions: {
        [id]: {
          pasteReader: (...args: never[]) => {
            handed.push(args);
            return Reflect.apply(reader, undefined, args);
          },
        },
      },
    });
  const composed = composeServerCatalog(
    [
      plant(READING, withDialogFacts),
      plant(FORM, withUrlForm({ schemes: [["acmepasteform", 7000, null]] })),
      plant(NONE, () => undefined),
    ],
    [],
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(composed);
});
afterAll(forgetServerCatalog);

const ENVIRONMENT = ["ALLOW_CUSTOM_CONNECTIONS", "GOVERNANCE_SOURCE", "RATE_LIMIT_PASTE_MAX"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const name of ENVIRONMENT) saved[name] = process.env[name];
  for (const name of ENVIRONMENT) delete process.env[name];
  clearRateLimitState();
  handed.length = 0;
  reader = answering({ outcome: "unclaimed" });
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
const URL = "http://localhost:3000/api/connections/paste";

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
function postPaste(type: unknown, text: unknown): Request {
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

/** The route's answer: its status, its Cache-Control header and its body as text. */
async function answer(request: Request): Promise<{ status: number; cache: string | null; text: string }> {
  const response = await POST(request as never);
  return { status: response.status, cache: response.headers.get("cache-control"), text: await response.text() };
}

/** A reading of the planted engine's form, filling `password` with `secret`. */
function plantedReading(secret: string): Record<string, unknown> {
  return {
    outcome: "read",
    fields: {
      host: "acme.staging",
      port: "7443",
      user: "reader",
      password: secret,
      saslMechanism: "secret",
      sslMode: "verify-full",
    },
    notices: ["The application name was applied."],
    cautions: ["The proxy parameter was not applied."],
  };
}

describe("POST /api/connections/paste", () => {
  test("a pasted text is read by the package's reader and fills only fields the engine declares", async () => {
    const secret = randomUUID();
    reader = answering(plantedReading(secret));
    const read = await answer(postPaste(READING, `  ACMEFORM://reader@acme.staging/${secret}  `));
    expect([read.status, read.cache]).toEqual([200, "no-store"]);
    expect(JSON.parse(read.text)).toEqual(plantedReading(secret));
    // The reader is handed the paste trimmed, with its scheme lower-cased and the rest as typed.
    expect(handed).toEqual([[`acmeform://reader@acme.staging/${secret}`]]);

    // An unclaimed answer and a refusal are answered as the reader gave them.
    reader = answering({ outcome: "unclaimed" });
    expect(JSON.parse((await answer(postPaste(READING, "acmeform://other"))).text)).toEqual({ outcome: "unclaimed" });
    reader = answering({ outcome: "refused", sentence: "Paste the URL without its token.", discardPaste: true });
    expect(JSON.parse((await answer(postPaste(READING, "acmeform://token"))).text)).toEqual({
      outcome: "refused",
      sentence: "Paste the URL without its token.",
      discardPaste: true,
    });
  });

  test("no session is refused before the body is read", async () => {
    mockGetSession.mockImplementation(async () => null);
    const body = untouchedBody();
    const anonymous = await answer(post(body.stream));
    expect([anonymous.status, anonymous.cache, body.pulled()]).toEqual([401, "no-store", false]);

    // A spent paste bucket answers 429, the reader called once within it.
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "reader" }));
    process.env.RATE_LIMIT_PASTE_MAX = "1";
    expect((await answer(postPaste(READING, "acmeform://h"))).status).toBe(200);
    const spent = await answer(postPaste(READING, "acmeform://h"));
    expect([spent.status, spent.cache, JSON.parse(spent.text).code]).toEqual([429, "no-store", "RATE_LIMITED"]);
    expect(handed).toHaveLength(1);
    handed.length = 0;
    mockGetSession.mockImplementation(async () => null);
    await answer(postPaste(READING, "acmeform://h"));
    expect(handed).toHaveLength(0);
  });

  test("custom connections off is refused before the body is read and the reader is never called", async () => {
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
      // A well-formed paste is refused too.
      const paste = await answer(postPaste(READING, "acmeform://h"));
      expect({ name, status: paste.status }).toEqual({ name, status: 403 });
      delete process.env[name];
    }
    expect(handed).toHaveLength(0);
  });

  test("a text the engine's declared claims do not claim never reaches the package", async () => {
    const marker = randomUUID();
    for (const text of [`other://${marker}`, `acmeform:${marker}`, `x acmeform://${marker}`, "   ", ""]) {
      const refused = await answer(postPaste(READING, text));
      expect({ text, status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
        text,
        status: 400,
        cache: "no-store",
        body: { error: "The pasted text is none this engine's paste reads." },
      });
    }
    expect(handed).toHaveLength(0);
  });

  test("an engine with a URL form or no paste is refused", async () => {
    for (const type of [FORM, NONE]) {
      const refused = await answer(postPaste(type, "acmepasteform://h"));
      expect({ type, status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
        type,
        status: 400,
        cache: "no-store",
        body: { error: "This engine has no paste that is read on the server." },
      });
    }
    const unknown = await answer(postPaste("acmenoengine", "acmeform://h"));
    expect([unknown.status, JSON.parse(unknown.text).code]).toEqual([400, "PROVIDER_UNKNOWN"]);
    expect(handed).toHaveLength(0);
  });

  test("a body or text over the bound is refused with 413", async () => {
    const declared = untouchedBody();
    const refused = await answer(post(declared.stream, { "content-length": String(6 * 16_384 + 4_097) }));
    expect([refused.status, refused.cache, JSON.parse(refused.text)]).toEqual([
      413,
      "no-store",
      { error: "The request body is larger than this route reads." },
    ]);
    expect(declared.pulled()).toBe(false);

    const marker = randomUUID();
    for (const text of [`acmeform://${marker}${"x".repeat(16_384)}`, `acmeform://${"é".repeat(8_192)}`]) {
      const over = await answer(postPaste(READING, text));
      expect([over.status, over.cache, JSON.parse(over.text)]).toEqual([
        413,
        "no-store",
        { error: "The pasted text is larger than 16 KiB, the most Studio reads." },
      ]);
      expect(over.text.includes(marker)).toBe(false);
    }
    expect(handed).toHaveLength(0);
  });

  test("a body that is not the route's object is refused with a fixed sentence, and the reader is never called", async () => {
    const marker = randomUUID();
    const cases: [string, Request, string][] = [
      ["malformed JSON", post(`{"type":"${READING}","text":"${marker}`), "The request body is not JSON."],
      ["a list", post(JSON.stringify([READING, marker])), "The request body must be a JSON object of type and text."],
      [
        "an extra member",
        post(JSON.stringify({ type: READING, text: marker, name: marker })),
        "The request body must be a JSON object of type and text.",
      ],
      ["a type off the id form", postPaste(`Acme ${marker}`, "x"), "type must name an engine"],
      ["a text that is no text", postPaste(READING, { marker }), "text must be a string"],
    ];
    for (const [name, request, sentence] of cases) {
      const refused = await answer(request);
      expect({ name, status: refused.status, cache: refused.cache, body: JSON.parse(refused.text) }).toEqual({
        name,
        status: 400,
        cache: "no-store",
        body: { error: sentence },
      });
      expect({ name, echoed: refused.text.includes(marker) }).toEqual({ name, echoed: false });
    }
    expect(handed).toHaveLength(0);
  });

  test("a reader that throws answers failed and no part of the text is logged", async () => {
    const marker = randomUUID();
    const text = `acmeform://reader:${marker}@acme.staging`;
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
    const answers: string[] = [];
    try {
      const run = async (request: Request) => answers.push((await answer(request)).text);
      reader = throwing(new Error(text));
      await run(postPaste(READING, text));
      reader = throwing(text);
      await run(postPaste(READING, text));
      // An answer of another form, holding the text, fails too.
      reader = answering({ outcome: "read", fields: { host: text }, notices: [text, text], cautions: 5 });
      await run(postPaste(READING, text));
      await run(post(`{"type":"${READING}","text":${JSON.stringify(text)}`));
      await run(postPaste(text, text));
      await run(postPaste(READING, `${text}${"x".repeat(16_384)}`));
      await run(postPaste(FORM, text));
      process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
      await run(postPaste(READING, text));
      delete process.env.ALLOW_CUSTOM_CONNECTIONS;
      process.env.RATE_LIMIT_PASTE_MAX = "1";
      clearRateLimitState();
      await run(postPaste(READING, text));
      await run(postPaste(READING, text));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    expect(answers.slice(0, 3).map((body) => JSON.parse(body))).toEqual([
      { outcome: "failed" },
      { outcome: "failed" },
      { outcome: "failed" },
    ]);
    // The failure is logged by engine, slot and kind, and the bucket's trip wrote its audit line.
    expect(captured.some((call) => JSON.stringify(call).includes("/connection/connectionString/paste/reader"))).toBe(
      true,
    );
    const audit = getServerAuditBuffer().getAll();
    expect(
      audit.some((event) => event.type === "rate_limit_exceeded" && event.target === "POST /api/connections/paste"),
    ).toBe(true);
    const logged = JSON.stringify([captured.map((call) => (call as unknown[]).map(String)), captured, audit]);
    expect(logged.includes(marker)).toBe(false);
    for (const body of answers) expect(body.includes(marker)).toBe(false);
  });

  test("an answer naming a field the engine does not declare is failed", async () => {
    const secret = randomUUID();
    const read = plantedReading(secret);
    const fields = read.fields as Record<string, string>;
    for (const extra of [
      { warehouse: "compute" },
      { allowInsecureAuth: "true" },
      { sslMode: "require" },
      { connectionString: "acmeform://h" },
    ]) {
      reader = answering({ ...read, fields: { ...fields, ...extra } });
      const failed = await answer(postPaste(READING, "acmeform://h"));
      expect({ extra, status: failed.status, body: JSON.parse(failed.text) }).toEqual({
        extra,
        status: 200,
        body: { outcome: "failed" },
      });
      expect(failed.text.includes(secret)).toBe(false);
    }
    expect(handed).toHaveLength(4);
  });

  test("a sentence that quotes the pasted password is withheld", async () => {
    const secret = randomUUID();
    reader = answering({
      ...plantedReading(secret),
      notices: [`The password ${secret} was applied.`, "The application name was applied."],
      cautions: [`The parameter key=${encodeURIComponent(secret)} was not applied.`],
    });
    const read = await answer(postPaste(READING, `acmeform://reader:${secret}@acme.staging`));
    const body = JSON.parse(read.text);
    expect(body.notices).toEqual([PROVIDER_TEXT_WITHHELD, "The application name was applied."]);
    expect(body.fields.password).toBe(secret);
    expect(JSON.stringify({ ...body, fields: {} }).includes(secret)).toBe(false);
  });
});
