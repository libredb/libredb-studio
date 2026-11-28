/**
 * The package's manifest, libredb-provider.json: Kafka's declaration, its object model and the calls its record
 * serves, read as the SDK's validator reads it and held to what the package's own modules serve.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { KAFKA_OBJECT_KINDS } from "../../src/objects";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine kafka", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["kafka"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest states the object model the tree serves, kind by kind", () => {
    const objects = engine.objects;
    expect(objects).toBeDefined();
    if (objects === undefined) return;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.rowActions).toEqual([]);
    // The tree's kinds are exactly the manifest's, in the order the tree draws their folders.
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual(KAFKA_OBJECT_KINDS.map((kind) => kind.id));
    for (const served of KAFKA_OBJECT_KINDS) {
      const declared = objects.objectKinds.find((kind) => kind.id === served.id);
      expect(declared).toMatchObject({
        id: served.id,
        role: served.role,
        label: served.label,
        labelPlural: served.labelPlural,
        hasSource: served.hasSource,
        sourceLanguage: served.sourceLanguage,
        hasColumns: served.hasColumns,
        countIsListing: served.countIsListing,
        // Nothing this package serves writes to Kafka: no kind takes an edited source or a row write.
        acceptsSourceEdits: false,
        acceptsRowWrites: false,
      });
    }
  });

  test("the editor write path's proof names an export of the package's own module", () => {
    const editor = engine.safeguards.writePaths.editor;
    expect(editor.reach).toBe("absent");
    if (!("proof" in editor) || editor.proof === null) throw new Error("the editor's write path states no proof");
    const proof = editor.proof;
    expect(proof).toEqual({ module: "src/platformatic-client.ts", symbol: "KAFKA_READ_APIS" });
    const text = readFileSync(path.join(PACKAGE, proof.module), "utf8");
    expect(text).toContain(`export const ${proof.symbol} = `);
  });

  test("the calls offer the tree, the source, the panel the declaration's facets offer, and no transaction, maintenance or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine.facets.monitoring)
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "storage"]);
    expect(engine.facets.maintenance).toEqual([]);
  });

  test("the compatibility names Apache Kafka 4.3.1, the version and image the recorded runs pinned", () => {
    const pinned = readFileSync(path.join(PACKAGE, "tests/fixtures/kafka/4.3.1/write-reach/run.sh"), "utf8");
    const image = /^image="([^@"]+):4\.3\.1@(sha256:[0-9a-f]{64})"$/m.exec(pinned);
    expect(image).not.toBeNull();
    expect(manifest.compatibility).toEqual([
      {
        engine: "kafka",
        product: "Apache Kafka",
        versions: { kind: "list", list: ["4.3.1"] },
        tested: [{ version: "4.3.1", image: { repository: image?.[1] ?? "", digest: image?.[2] ?? "" } }],
      },
    ]);
  });
});
