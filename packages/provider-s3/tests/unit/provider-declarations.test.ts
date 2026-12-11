/**
 * What the S3 record declares and does before it serves a session: building the implementation and the record opens
 * nothing, the record offers exactly the calls the manifest states, and a console answer applies no page and no
 * bound. The capabilities, the labels, the grants and the key scan's shape the legacy provider answered from its
 * methods are the manifest's data, held by tests/unit/manifest.test.ts and tests/unit/presentation.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { defineProvider, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { S3_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";
import { s3ProviderImpl } from "../../src/provider";
import { bucketsXml, fakeS3Transport, xmlAnswer } from "../helpers/fake-transport";
import { fakeTransportSeam, served, servedProvider } from "../helpers/served";

describe("declarations", () => {
  test("building the implementation and its record validates nothing and opens nothing", () => {
    let asked = 0;
    const impl = s3ProviderImpl({
      openTransport: () => {
        asked += 1;
        throw new Error("a declaration asked for a transport");
      },
    });
    const built = defineProvider(manifest, impl, S3_FUNCTIONS);
    expect(built.manifest).toEqual(manifest);
    expect(asked).toBe(0);
  });

  test("the entry's record serves the package's manifest and exactly the functions its slots name", () => {
    expect(record.manifest).toEqual(manifest);
    const [engine] = (manifest as unknown as ProviderManifest).engines;
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const named = readFunctionSlots(engine).names.map(({ name }) => name);
    expect(Object.keys(record.functions ?? {})).toEqual(["s3"]);
    expect(Object.keys(record.functions?.s3 ?? {}).sort()).toEqual([...new Set(named)].sort());
    expect(named.length).toBeGreaterThan(0);
  });

  test("the record offers exactly the calls the manifest states, and nothing it does not", () => {
    const impl = s3ProviderImpl();
    expect(Object.keys(impl).sort()).toEqual(["close", "console", "health", "monitoring", "objects", "open"]);
    expect(Object.keys(impl.console).sort()).toEqual(["cancel", "execute"]);
    expect(Object.keys(impl.objects ?? {}).sort()).toEqual(["keyScan", "source", "tree"]);
    const calls = manifest.calls;
    expect(calls.console).toMatchObject({ cancel: "offered", endScope: "not-offered", transaction: "not-offered" });
    expect(calls.objects).toEqual({ tree: "offered", source: "offered", keyScan: "offered" });
    expect(calls.maintenance).toEqual({ run: "not-offered", preview: "not-offered" });
    expect(Object.keys(impl.monitoring ?? {})).toEqual(["panel"]);
    expect(calls.monitoring).toEqual({ panel: "offered", poolStats: "not-offered" });
  });

  test("a console answer applies no page and no bound: the command carries its own", async () => {
    const fake = fakeS3Transport(() => xmlAnswer(bucketsXml(["sales"])));
    const s3 = servedProvider({}, served({ openTransport: fakeTransportSeam(fake.createTransport) }));
    await s3.connect();
    const answer = await s3.execute("aws s3api list-buckets");
    expect(answer.pageApplied).toBe(false);
    expect(Object.hasOwn(answer, "boundApplied")).toBe(false);
    await s3.disconnect();
  });
});
