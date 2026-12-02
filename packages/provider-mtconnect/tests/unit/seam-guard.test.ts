/**
 * The read-only seam, held by the package's source: only src/client.ts sends a request, only the record's default
 * names the SDK's transport factory, and no module imports anything but Node's built-ins, the SDK and the package's
 * own modules. Each request the client sends is then asked of a recording transport: it is a GET of a route of the
 * closed table, with no body.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { httpOrigin, type TextRequest, type TextTransport } from "@libredb/provider-sdk/net";
import { readObservations, readOnce } from "../../src/client";
import { guardRequestLine } from "../../src/guard";
import { MTC_ROUTES } from "../../src/routes";

const SRC = path.resolve(import.meta.dir, "../../src");
const sources = readdirSync(SRC)
  .filter((name) => name.endsWith(".ts"))
  .sort()
  .map((name) => ({ name, text: readFileSync(path.join(SRC, name), "utf8") }));

const STREAMS = '<?xml version="1.0"?><MTConnectStreams><Header nextSequence="2"/><Streams/></MTConnectStreams>';

describe("the read-only seam", () => {
  test("only client.ts sends, and every request it sends is a GET of a table route", async () => {
    expect(sources.length).toBeGreaterThan(5);
    // A transport's request is called in client.ts and nowhere else; agent-statement.ts's `MTCONNECT_AGENT_SENTENCES.request`
    // is a sentence, not a request.
    expect(
      sources.filter((source) => /(?<!SENTENCES)\.request\(/.test(source.text)).map((source) => source.name),
    ).toEqual(["client.ts"]);
    // The SDK's transport factory is named by the record's default alone.
    expect(
      sources.filter((source) => source.text.includes("createTextTransport")).map((source) => source.name),
    ).toEqual(sources.some((source) => source.name === "provider.ts") ? ["provider.ts"] : []);
    // Every import is a Node built-in, the SDK or one of the package's own modules (or its manifest).
    for (const source of sources) {
      const imported = [...source.text.matchAll(/from "([^"]+)"/g)].map((match) => match[1] as string);
      const foreign = imported.filter(
        (name) =>
          !name.startsWith("node:") &&
          !name.startsWith("@libredb/provider-sdk") &&
          !name.startsWith("./") &&
          name !== "../libredb-provider.json",
      );
      expect({ module: source.name, foreign }).toEqual({ module: source.name, foreign: [] });
    }

    const sent: TextRequest[] = [];
    const transport: TextTransport = {
      request(request) {
        sent.push(request);
        return Promise.resolve({ status: 200, contentType: "application/xml", retryAfter: null, text: STREAMS });
      },
      close() {},
    };
    const options = {
      origin: httpOrigin("http", "127.0.0.1", 5000, (message) => new Error(message)),
      pathPrefix: "",
      transport,
      withPermit: <T>(run: () => Promise<T>) => run(),
      signal: new AbortController().signal,
    };
    const window = {
      instanceId: "1",
      firstSequence: BigInt(1),
      lastSequence: BigInt(1),
      nextSequence: BigInt(2),
      bufferSize: BigInt(10),
    };
    const guard = { window, rowCap: 10, knownDevices: new Set(["Mazak"]) };
    for (const line of ["/probe", "/Mazak/current", "/sample?count=1", "/assets", "/asset/A1"]) {
      const request = guardRequestLine(line, guard);
      if (request.op === "sample" || request.op === "current") await readObservations(options, request, 10, () => true);
      else await readOnce(options, request).catch(() => undefined);
    }
    expect(sent).toHaveLength(5);
    const templates = MTC_ROUTES.map((route) => new RegExp(`^/${route.template.replace(/\{\w+\}/g, "[^/]+")}$`));
    for (const request of sent) {
      expect(request.method).toBe("GET");
      expect(request.body).toBeUndefined();
      expect(request.form).toBeUndefined();
      expect(request.textBody).toBeUndefined();
      const pathname = new URL(request.url).pathname;
      expect({ pathname, routed: templates.some((template) => template.test(pathname)) }).toEqual({
        pathname,
        routed: true,
      });
    }
  });
});
