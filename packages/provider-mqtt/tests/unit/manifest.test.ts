/**
 * The package's manifest, libredb-provider.json: MQTT's declaration, its object model with the key scan's walk, and
 * the calls its record serves, read as the SDK's validator reads it and held to what the package's own modules serve.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkMetadataOnlyColumns, checkMetadataOnlyRows } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MQTT_AGENT_MIN_STATEMENT_MS, MQTT_COMPLETENESS, MQTT_METADATA_ONLY } from "../../src/agent-read";
import { MQTT_AGENT_READS } from "../../src/agent-statement";
import { MQTT_TOPICS_WITHHELD_SENTENCE } from "../../src/agent-surface";
import { MQTT_READ_BUDGET_MS } from "../../src/constants";
import { MQTT_KEY_SCAN } from "../../src/key-scan";
import { MQTT_OBJECT_KINDS } from "../../src/objects";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine mqtt", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mqtt"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest states the one kind the key browser enumerates and the key scan's walk, with no container level", () => {
    const objects = engine.objects;
    expect(objects).toBeDefined();
    if (objects === undefined) return;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.rowActions).toBeUndefined();
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual(MQTT_OBJECT_KINDS.map((kind) => kind.id));
    for (const served of MQTT_OBJECT_KINDS) {
      // Each kind as a session reads it, every member it leaves out at its absent reading (#3252).
      expect(composeObjectModel(objects).objectKinds.find((kind) => kind.id === served.id)).toMatchObject({
        ...served,
        // Nothing this package serves writes to a broker: no kind takes an edited source or a row write.
        acceptsSourceEdits: false,
        acceptsRowWrites: false,
      });
    }
    expect(objects.keyScan).toEqual({ ...MQTT_KEY_SCAN });
  });

  test("the manifest states that the engine declares no foreign keys, so an agent run whose inventory reads none says so", () => {
    // MQTT has no foreign key construct: the legacy provider stated declaresForeignKeys false.
    expect(engine.objects?.declaresForeignKeys).toBe(false);
  });

  test("the editor write path's proof names an export of the package's own module", () => {
    const editor = engine.safeguards.writePaths.editor;
    expect(editor.reach).toBe("absent");
    if (!("proof" in editor) || editor.proof === undefined) throw new Error("the editor's write path states no proof");
    const proof = editor.proof;
    expect(proof).toEqual({ module: "src/valve.ts", symbol: "guardOutboundPacket" });
    const text = readFileSync(path.join(PACKAGE, proof.module), "utf8");
    expect(text).toContain(`export function ${proof.symbol}(`);
  });

  test("the calls offer the source, the key scan, the overview panel and the read-only execute on the read-only statement session alone, and no tree, transaction, maintenance or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"], sessions: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "offered", keyScan: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine.facets.monitoring)
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview"]);
    expect(engine.facets).not.toHaveProperty("maintenance");
  });

  test("the compatibility names Eclipse Mosquitto 2.1.2 and EMQX 5.8.9 at the images the recorded runs pinned, with EMQX's default filter note", () => {
    const pinned = readFileSync(
      path.join(PACKAGE, "tests/fixtures/mqtt/mosquitto-2.1.2/agent-boundary/run.sh"),
      "utf8",
    );
    const image = (variable: string) => {
      const found = new RegExp(`^${variable}="([^@":]+):[^@"]+@(sha256:[0-9a-f]{64})"$`, "m").exec(pinned);
      return { repository: found?.[1] ?? "", digest: found?.[2] ?? "" };
    };
    expect(manifest.compatibility).toEqual([
      {
        engine: "mqtt",
        product: "Eclipse Mosquitto",
        versions: { kind: "list", list: ["2.1.2"] },
        tested: [{ version: "2.1.2", image: image("MOSQUITTO_IMAGE") }],
      },
      {
        engine: "mqtt",
        product: "EMQX",
        versions: { kind: "list", list: ["5.8.9"] },
        tested: [{ version: "5.8.9", image: image("EMQX_IMAGE") }],
        notes: expect.any(Array),
      },
    ]);
    const notes = manifest.compatibility[1]?.notes ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("SUBACK 135");
  });
});

/** A declared text as one string, each fill written as its name in braces. */
function written(text: string | readonly (string | { readonly fill: string })[]): string {
  return typeof text === "string"
    ? text
    : text.map((part) => (typeof part === "string" ? part : `{${part.fill}}`)).join("");
}

/** A number as the texts write it out, grouped as English groups it. */
const ms = (value: number) => value.toLocaleString("en-US");

describe("mqttread's declared data", () => {
  test("the numbers MQTT's declared language writes out are the provider's constants", () => {
    const data = (engine as { readonly statementLanguageData?: StatementLanguageData }).statementLanguageData;
    if (data === undefined || data === null) throw new Error("The manifest states no statement language data.");
    const agent = data.agent;
    if (agent === null) throw new Error("The manifest's mqttread states no agent part.");
    const mcp = agent.mcp;
    if (mcp === undefined || mcp.leastTimeout === undefined || mcp.leastTimeout === null) {
      throw new Error("The manifest's mqttread states no MCP tool with a least timeout.");
    }

    expect(data.name).toBe("mqttread");
    // The least timeout is the read's own least plus the 1,000 ms a call leaves the acquisition's handshake, which
    // dials the broker and waits for its CONNACK before the read's time is counted.
    expect(mcp.leastTimeout.ms).toBe(MQTT_AGENT_MIN_STATEMENT_MS + 1_000);
    const why = written(mcp.leastTimeout.why);
    expect(why).toContain(`listens for a ${ms(MQTT_READ_BUDGET_MS)} ms window`);
    expect(why).toContain(`needs ${ms(MQTT_AGENT_MIN_STATEMENT_MS)} ms with its dial`);
    const description = written(mcp.text.description);
    expect(description).toContain(`for one ${ms(MQTT_READ_BUDGET_MS)} ms window`);
    expect(description).toContain(`timeout_ms must be at least ${mcp.leastTimeout.ms}.`);
    expect(description).toContain(MQTT_COMPLETENESS);
    // The request bound is the number its refusal names.
    expect(written(agent.request.refusals.tooLong.sentence)).toContain(
      `longer than ${agent.request.maxCharacters} characters`,
    );
    // The window's seconds, written out in the posture.
    expect(written(agent.text.posture.qualifier)).toContain(
      `each read one ${MQTT_READ_BUDGET_MS / 1000}-second window`,
    );
    expect(written(agent.text.posture.body)).toContain(`for ${MQTT_READ_BUDGET_MS / 1000} seconds`);
    // The provider's own sentences, word for word.
    const investigation = agent.text.investigation;
    expect(written(investigation.toolDescription)).toContain(MQTT_AGENT_READS);
    for (const text of [investigation.toolDescription, investigation.toolRule, agent.text.grounding.omissionAdvice]) {
      expect(written(text)).toContain(MQTT_COMPLETENESS);
      expect(written(text)).toContain(MQTT_TOPICS_WITHHELD_SENTENCE);
    }
  });

  test("the grants state mqttread as the statement language, with the review of the boundary its digest reviewed", () => {
    const data = (engine as { readonly statementLanguageData?: StatementLanguageData }).statementLanguageData;
    const stated = engine.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined) throw new Error("The manifest's engine states no grants.");
    expect(stated.grants.statementLanguage).toBe(data?.name ?? null);
    // The review note is the read boundary the MQTT agent execution design review verified, which the data's one
    // engine-neutral descriptor does not state.
    const note = stated.reasons?.languageSha256 ?? "";
    expect(note.startsWith("MQTT: the provider's structural closed table: one read of a closed table of two")).toBe(
      true,
    );
    expect(note).toContain("every answer is projected to counts and flags");
    expect(note.endsWith("a result past the byte budget is refused, never truncated.")).toBe(true);
  });

  test("run_mqtt_read's description says it answers totals only, names no topic, opens two broker sessions on a first call and takes no offset", () => {
    const data = (engine as { readonly statementLanguageData?: StatementLanguageData }).statementLanguageData;
    const description = written(data?.agent?.mcp?.text.description ?? "");
    expect(description).toContain("answers totals only");
    expect(description).toContain("never a topic name");
    expect(description).toContain("The first call on a connection opens two broker sessions");
    expect(description).toContain("a later call opens the read alone");
    expect(description).toContain("inspect_schema refuses an MQTT connection");
    expect(description).toContain("this tool takes no offset");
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
    expect(Object.entries(MQTT_METADATA_ONLY).map(([operation, columns]) => ({ operation, columns }))).toEqual(
      operations.map(({ operation, columns }) => ({ operation, columns })),
    );
  });

  test("every answer the 2.1.2 captures record fits one of the manifest's metadata-only operations", () => {
    const capture = (name: string) =>
      JSON.parse(readFileSync(path.join(PACKAGE, `tests/fixtures/mqtt/mosquitto-2.1.2/${name}/boundary.json`), "utf8"));
    const answered = [...recordedRows(capture("agent-boundary")), ...recordedRows(capture("mcp-boundary"))];
    // Six answers of the agent capture and seven of the MCP capture, window and topic reads both among them.
    expect(answered).toHaveLength(13);
    const operations = new Set<string>();
    for (const rows of answered) {
      const verdict = held(Object.keys(rows[0] ?? {}), rows);
      expect(verdict).toEqual({ operation: expect.any(String), rows: "read" });
      operations.add(String(verdict.operation));
    }
    expect([...operations].sort()).toEqual(["topic", "window"]);
  });
});

/** Every non-empty `rows` list a capture records, wherever the capture keeps it, in document order. */
function recordedRows(node: unknown): Record<string, unknown>[][] {
  if (Array.isArray(node)) return node.flatMap(recordedRows);
  if (node === null || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const own = Array.isArray(record.rows) && record.rows.length > 0 ? [record.rows as Record<string, unknown>[]] : [];
  return [...own, ...Object.values(record).flatMap(recordedRows)];
}

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "mqtt")?.sqlWriting).toBe("standard");
  });
});
