/**
 * The package's manifest, libredb-provider.json: Kafka's declaration, its object model and the calls its record
 * serves, read as the SDK's validator reads it and held to what the package's own modules serve.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkMetadataOnlyColumns, checkMetadataOnlyRows } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { KAFKA_METADATA_ONLY } from "../../src/agent-metadata-read";
import { KAFKA_OBJECT_KINDS } from "../../src/objects";
import { parseReadRequest } from "../../src/request";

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

  test("Kafka declares its SASL mechanism, identity, granted in its manifest, and framed in the provider cache key; the mechanism is in no fingerprint, no agent identity and is not resolved", () => {
    // A field of its own, which Studio's field vocabulary does not name: stored readable and bound into every sealed
    // value of its record, framed in the provider cache key, and drawn as a select of its three mechanisms. It is in
    // neither the server fingerprint nor the agent's connection identity, and a reference written in it on a seed is
    // kept as written, as on the base, where the mechanism was in none of the three.
    expect(engine.connection.fields).toContain("saslMechanism");
    expect(engine.connection.declaredFields).toEqual([
      {
        name: "saslMechanism",
        class: "identity",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: { kind: "select", offerNone: true }, save: "nonEmpty", icon: "key" },
      },
    ]);
    expect(engine.connection.dialog?.options).toEqual([
      {
        field: "saslMechanism",
        choices: ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"].map((mechanism) => ({
          value: mechanism,
          label: mechanism,
        })),
      },
    ]);
    // A class looser than secret holds only under Studio's grant, which a bundled package states in its manifest.
    expect(composeEngineGrant(engine.grants as EngineGrant).grants.connectionFieldClasses).toEqual([
      { field: "saslMechanism", class: "identity" },
    ]);
  });

  test("the manifest states the object model the tree serves, kind by kind", () => {
    const objects = engine.objects;
    expect(objects).toBeDefined();
    if (objects === undefined) return;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.rowActions).toBeUndefined();
    // The tree's kinds are exactly the manifest's, in the order the tree draws their folders.
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual(KAFKA_OBJECT_KINDS.map((kind) => kind.id));
    for (const served of KAFKA_OBJECT_KINDS) {
      // Each kind as a session reads it, every member it leaves out at its absent reading (#3252).
      const declared = composeObjectModel(objects).objectKinds.find((kind) => kind.id === served.id);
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

  test("the manifest states that the engine declares no foreign keys, so an agent run whose inventory reads none says so", () => {
    // Kafka has no foreign key construct: the legacy provider stated declaresForeignKeys false.
    expect(engine.objects?.declaresForeignKeys).toBe(false);
  });

  test("the editor write path's proof names an export of the package's own module", () => {
    const editor = engine.safeguards.writePaths.editor;
    expect(editor.reach).toBe("absent");
    if (!("proof" in editor) || editor.proof === undefined) throw new Error("the editor's write path states no proof");
    const proof = editor.proof;
    expect(proof).toEqual({ module: "src/platformatic-client.ts", symbol: "KAFKA_READ_APIS" });
    const text = readFileSync(path.join(PACKAGE, proof.module), "utf8");
    expect(text).toContain(`export const ${proof.symbol} = `);
  });

  test("the calls offer the tree, the source, the panel the declaration's facets offer, and no transaction, maintenance or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine.facets.monitoring)
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "storage"]);
    expect(engine.facets).not.toHaveProperty("maintenance");
  });

  test("the compatibility names Apache Kafka 4.3.1 and its relative Redpanda 26.2.2, at the images the recorded runs and captures pinned, with Redpanda's four notes", () => {
    const pinned = readFileSync(path.join(PACKAGE, "tests/fixtures/kafka/4.3.1/write-reach/run.sh"), "utf8");
    const image = /^image="([^@"]+):4\.3\.1@(sha256:[0-9a-f]{64})"$/m.exec(pinned);
    expect(image).not.toBeNull();
    // Redpanda's image is the one the recorded captures name in their provenance table.
    const captures = readFileSync(path.join(PACKAGE, "tests/fixtures/kafka/README.md"), "utf8");
    const redpanda = /^\| Redpanda \| `[^`]+:v26\.2\.2`, `([^@`]+)@(sha256:[0-9a-f]{64})`/m.exec(captures);
    expect(redpanda).not.toBeNull();
    expect(manifest.compatibility).toEqual([
      {
        engine: "kafka",
        product: "Apache Kafka",
        versions: { kind: "list", list: ["4.3.1"] },
        tested: [{ version: "4.3.1", image: { repository: image?.[1] ?? "", digest: image?.[2] ?? "" } }],
      },
      {
        engine: "kafka",
        product: "Redpanda",
        versions: { kind: "list", list: ["26.2.2"] },
        tested: [{ version: "26.2.2", image: { repository: redpanda?.[1] ?? "", digest: redpanda?.[2] ?? "" } }],
        notes: expect.any(Array),
      },
    ]);
    // One pin per note the live check earned, so a note cannot be dropped or reworded away silently.
    const notes = manifest.compatibility[1]?.notes ?? [];
    expect(notes).toHaveLength(4);
    expect(notes[0]).toContain("max.connections");
    expect(notes[1]).toContain("nine");
    expect(notes[2]).toContain("usage percentage");
    expect(notes[3]).toContain("ListGroups up to v4");
  });
});

describe("the agent read's metadata-only operations", () => {
  /** The SDK's own form of the manifest's operations. */
  const operations = engine.safeguards.metadataOnly ?? [];

  /** An answer's columns and positional rows as the host reads them, from a recorded answer's keyed rows. */
  function held(fields: readonly string[], rows: readonly Record<string, unknown>[]) {
    const columns = checkMetadataOnlyColumns(operations, [{ columns: fields.map((name) => ({ name })) }]);
    if (columns.kind === "refused") return { columns: columns.refusals };
    const cells = checkMetadataOnlyRows(
      columns.answer,
      rows.map((row) => fields.map((name) => row[name])),
    );
    return { operation: columns.answer.operation, rows: cells.kind === "refused" ? cells.refusals : "read" };
  }

  test("the agent read's projections are the manifest's metadata-only operations, column for column and kind for kind", () => {
    expect(Object.entries(KAFKA_METADATA_ONLY).map(([operation, columns]) => ({ operation, columns }))).toEqual(
      operations.map(({ operation, columns }) => ({ operation, columns })),
    );
  });

  test("the recorded agent answers of the 4.3.1 captures fit the manifest's metadata-only operations, null admitted in every column", () => {
    const capture = (name: string) =>
      JSON.parse(readFileSync(path.join(PACKAGE, `tests/fixtures/kafka/4.3.1/${name}/boundary.json`), "utf8"));
    const answered: Array<{ read: string; fields: string[]; rows: Record<string, unknown>[] }> = [];
    for (const run of capture("agent-boundary").agent as Array<{
      reads: Array<{ statement: string; answer: { answered?: { fields: string[]; rows: Record<string, unknown>[] } } }>;
    }>) {
      for (const { statement, answer } of run.reads) {
        if (answer.answered === undefined) continue;
        answered.push({ read: JSON.parse(statement).read, ...answer.answered });
      }
    }
    for (const { check, detail } of capture("mcp-boundary").checks as Array<{
      check: string;
      detail: { rows?: Record<string, unknown>[] };
    }>) {
      const statement = /^\w+: (\{.*\}) answers$/.exec(check)?.[1];
      if (statement === undefined || detail.rows === undefined) continue;
      answered.push({ read: JSON.parse(statement).read, fields: Object.keys(detail.rows[0] ?? {}), rows: detail.rows });
    }
    // Ten agent reads (two principals, five reads each) and twelve MCP reads (three principals, four reads each).
    expect(answered).toHaveLength(22);
    for (const { read, fields, rows } of answered) {
      expect(held(fields, rows)).toEqual({ operation: read, rows: "read" });
    }
    // A null rack and null offline replicas are among what was held.
    const cells = answered.flatMap(({ rows }) => rows.flatMap((row) => Object.entries(row)));
    expect(cells.filter(([, value]) => value === null).map(([column]) => column)).toEqual(
      expect.arrayContaining(["rack", "offline_replicas"]),
    );
  });
});

/**
 * The words agent mode and a statement plan say Kafka's statements are written in: the legacy provider's
 * `statementLanguage` label (`KafkaProvider.getLabels` in src/lib/db/providers/stream/kafka/index.ts@6db7f11c0), its
 * `DEFAULT_QUERY_LIMIT` written out as 500, the limit the package reads a request under. The legacy integration test
 * held each example it shows to the parser (tests/integration/db/kafka-provider.test.ts@6db7f11c0, describe "the
 * statement language plan mode states (spec 6.3)").
 */
describe("the statement language sentence agent mode and a statement plan say", () => {
  const LEGACY = `the JSON read request this editor executes - one object, {"topic": "<topic name>", "partition": <n>, "from": "earliest" | "latest" | {"offset": <n>} | {"timestamp": "<ISO-8601 with a zone>"}, "limit": <1 to 500>}, of which only "topic" is required: "from" defaults to "latest", "limit" to 50, and "partition" is required with an offset; for example {"topic": "orders", "from": "latest", "limit": 50} or {"topic": "orders", "partition": 0, "from": {"offset": "120"}} - and no other key: "offset" and "timestamp" go inside "from", never at the top level, the inventory's other columns (key, value, headers and their encodings) are fields each message comes back with, not keys of the request, and a read request reads one topic's messages, never a consumer group's lag`;
  const writtenIn = engine.statementLanguageData?.agent?.text.writtenIn;

  test("its writtenIn is the legacy sentence, the editor's read request with its limit written out", () => {
    expect(writtenIn).toBe(LEGACY);
  });

  test("every example it shows, cut at its matching brace, is a request the package's parser reads", () => {
    const text = writtenIn ?? "";
    /** The text from the brace at `start` to the brace that closes it. */
    const bracedAt = (start: number): string => {
      let depth = 0;
      for (let end = start; end < text.length; end++) {
        if (text[end] === "{") depth++;
        if (text[end] === "}" && --depth === 0) return text.slice(start, end + 1);
      }
      throw new Error(`no brace closes the one at ${start}`);
    };
    const opening = '{"topic": "orders"';
    const examples: string[] = [];
    for (let start = text.indexOf(opening); start !== -1; start = text.indexOf(opening, start + 1)) {
      examples.push(bracedAt(start));
    }
    expect(examples).toHaveLength(2);
    for (const example of examples) expect(() => parseReadRequest(example, 500)).not.toThrow();
    // The limit the sentence names is the one the parser reads under.
    expect(() => parseReadRequest('{"topic":"orders","limit":500}', 500)).not.toThrow();
    expect(() => parseReadRequest('{"topic":"orders","limit":501}', 500)).toThrow(
      '"limit" must be a whole number from 1 to 500',
    );
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "kafka")?.sqlWriting).toBe("standard");
  });
});
