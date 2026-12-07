/**
 * The package's manifest, libredb-provider.json: Sparkplug B's declaration, its object model, and the calls its record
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
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { SPARKPLUG_COMPLETENESS, SPARKPLUG_METADATA_ONLY } from "../../src/agent-read";
import { SPARKPLUG_AGENT_READS } from "../../src/agent-statement";
import { SPARKPLUG_IDS_WITHHELD_SENTENCE } from "../../src/agent-surface";
import {
  DEFAULT_WINDOW_SECONDS,
  SPARKPLUG_AGENT_MAX_ID_CHARACTERS,
  SPARKPLUG_AGENT_MIN_STATEMENT_MS,
  SPARKPLUG_DEFAULT_PORT,
} from "../../src/constants";
import { SPARKPLUG_KINDS } from "../../src/objects";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The language data the manifest states, refused by name where it states none. */
function languageData(): NonNullable<StatementLanguageData> {
  const data = (engine as { readonly statementLanguageData?: StatementLanguageData }).statementLanguageData;
  if (data === undefined || data === null) throw new Error("The manifest states no statement language data.");
  return data;
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine sparkplug", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["sparkplug"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
    expect(engine.connection.defaults).toEqual({ port: SPARKPLUG_DEFAULT_PORT });
  });

  test("the manifest states two container levels, Group then Edge node, and the kinds node then device, as the tree reads them", () => {
    const objects = engine.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([
      { id: "catalog", label: "Group", labelPlural: "Groups" },
      { id: "schema", label: "Edge node", labelPlural: "Edge nodes" },
    ]);
    expect(objects.rowActions).toBeUndefined();
    // The legacy order, node first, so the editor's tree is unchanged.
    expect(objects.objectKinds.map((kind) => kind.id)).toEqual([SPARKPLUG_KINDS.node, SPARKPLUG_KINDS.device]);
    // Each kind as a session reads it, every member it leaves out at its absent reading (#3252).
    for (const kind of composeObjectModel(objects).objectKinds) {
      expect(kind).toMatchObject({
        role: "relation",
        hasColumns: true,
        hasSource: true,
        sourceLanguage: "json",
        // Nothing this package serves writes to a broker: no kind takes an edited source or a row write.
        acceptsSourceEdits: false,
        acceptsRowWrites: false,
      });
    }
    expect(objects.keyScan).toBeUndefined();
  });

  test("the manifest states an agent walk scope of none, since every read-only session answers no container and no object", () => {
    const objects = engine.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.agentWalkScope).toEqual({ mode: "none" });
    expect(objects.schemaDiffScope).toBeNull();
    // The tree lists both kinds, so there is an inventory to withhold.
    expect(objects.objectKinds.map((kind) => kind.enumeratedBy)).toEqual([null, null]);
  });

  test("the manifest states that the engine declares no foreign keys, so an agent run whose inventory reads none says so", () => {
    // Sparkplug B has no foreign key construct: the legacy provider stated declaresForeignKeys false.
    expect(engine.objects?.declaresForeignKeys).toBe(false);
  });

  test("the editor write path's proof names an export of the package's own module", () => {
    const editor = engine.safeguards.writePaths.editor;
    expect(editor.reach).toBe("absent");
    if (!("proof" in editor) || editor.proof === undefined) throw new Error("the editor's write path states no proof");
    const proof = editor.proof;
    expect(proof).toEqual({ module: "src/encoder.ts", symbol: "PACKET" });
    const text = readFileSync(path.join(PACKAGE, proof.module), "utf8");
    expect(text).toContain(`export const ${proof.symbol} =`);
  });

  test("the calls offer the tree, the source, the overview panel and the console execute on both statement sessions, and no key scan, transaction, maintenance or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine.facets.monitoring)
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview"]);
    expect(engine.facets).not.toHaveProperty("maintenance");
  });

  test("the compatibility names Sparkplug B 3.0.0, tested on the broker images the recorded runs pinned, and so declares no relative", () => {
    const pinned = readFileSync(
      path.join(PACKAGE, "tests/fixtures/sparkplug/mosquitto-2.0.22/agent-boundary/run.sh"),
      "utf8",
    );
    const image = (variable: string) => {
      const found = new RegExp(`^${variable}="([^@":]+):[^@"]+@(sha256:[0-9a-f]{64})"$`, "m").exec(pinned);
      return { repository: found?.[1] ?? "", digest: found?.[2] ?? "" };
    };
    expect(manifest.compatibility).toEqual([
      {
        engine: "sparkplug",
        product: engine.displayName,
        versions: { kind: "list", list: ["3.0.0"] },
        tested: [
          { version: "3.0.0", image: image("MOSQUITTO_IMAGE") },
          { version: "3.0.0", image: image("EMQX_IMAGE") },
        ],
      },
    ]);
    expect(engine.displayName).toBe("Sparkplug B");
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

describe("sparkplugread's declared data", () => {
  test("the numbers Sparkplug B's declared language writes out are the package's constants", () => {
    const data = languageData();
    const agent = data.agent;
    if (agent === null) throw new Error("The manifest's sparkplugread states no agent part.");
    const mcp = agent.mcp;
    if (mcp === undefined || mcp.leastTimeout === undefined || mcp.leastTimeout === null) {
      throw new Error("The manifest's sparkplugread states no MCP tool with a least timeout.");
    }
    const windowMs = DEFAULT_WINDOW_SECONDS * 1000;

    expect(data.name).toBe("sparkplugread");
    // The least timeout is the read's own least plus the 1,000 ms a call leaves the acquisition's handshake, which
    // dials the broker and waits for its CONNACK before the read's time is counted.
    expect(mcp.leastTimeout.ms).toBe(SPARKPLUG_AGENT_MIN_STATEMENT_MS + 1_000);
    const why = written(mcp.leastTimeout.why);
    expect(why).toContain(`${ms(windowMs)} ms`);
    expect(why).toContain(`${ms(SPARKPLUG_AGENT_MIN_STATEMENT_MS)} ms`);
    const description = written(mcp.text.description);
    expect(description).toContain(`for one ${ms(windowMs)} ms window`);
    expect(description).toContain(`timeout_ms must be at least ${mcp.leastTimeout.ms}.`);
    // The request bound is the number its refusal names, and every id check's bound is the reader's.
    expect(written(agent.request.refusals.tooLong.sentence)).toContain(
      `longer than ${agent.request.maxCharacters} characters`,
    );
    if (agent.request.kind !== "json-object") throw new Error("Sparkplug B's request form is not a JSON object form");
    for (const read of agent.request.reads) {
      for (const check of read.checks) {
        expect(check.rule).toMatchObject({ maxLength: SPARKPLUG_AGENT_MAX_ID_CHARACTERS });
      }
    }
    // The window's seconds, written out in the posture.
    expect(written(agent.text.posture.qualifier)).toContain(`each read one ${DEFAULT_WINDOW_SECONDS}-second window`);
    expect(written(agent.text.posture.body)).toContain(`for ${DEFAULT_WINDOW_SECONDS} seconds`);
    // The provider's own sentences, word for word.
    const investigation = agent.text.investigation;
    expect(written(investigation.toolDescription)).toContain(`one window of ${DEFAULT_WINDOW_SECONDS} seconds`);
    expect(written(investigation.toolDescription)).toContain(SPARKPLUG_AGENT_READS);
    for (const text of [investigation.toolDescription, investigation.toolRule, agent.text.grounding.omissionAdvice]) {
      expect(written(text)).toContain(SPARKPLUG_COMPLETENESS);
      expect(written(text)).toContain(SPARKPLUG_IDS_WITHHELD_SENTENCE);
    }
  });

  test("the ungrounded text names the edge node the legacy noun named, with no fill", () => {
    const ungrounded = languageData().agent?.text.grounding.ungrounded;
    expect(typeof ungrounded).toBe("string");
    expect(written(ungrounded ?? "")).toContain("not one edge node name.");
  });

  test("its statement language sentence is the legacy one, json", () => {
    // `SPARKPLUG_LABELS.statementLanguage` at b588b3b17 (src/lib/db/providers/industrial/sparkplug/labels.ts): said by
    // agent mode only, since the language's plan is prose.
    expect(languageData().agent?.text.writtenIn).toBe("json");
    expect(languageData().agent?.text.investigation.planDeliverable).toBe("prose");
  });

  test("the grants state sparkplugread as the statement language, with the review of the boundary its digest reviewed", () => {
    const stated = engine.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined) throw new Error("The manifest's engine states no grants.");
    expect(stated.grants.statementLanguage).toBe(languageData().name);
    // The review note is the read boundary the Sparkplug agent execution review verified, which the data's one
    // engine-neutral descriptor does not state.
    const note = stated.reasons?.languageSha256 ?? "";
    expect(
      note.startsWith("Sparkplug: the provider's structural closed table: one read of a closed table of four"),
    ).toBe(true);
    expect(note).toContain("every answer is projected to counts and flags");
    expect(note.endsWith("a result past the byte budget is refused, never truncated.")).toBe(true);
    // The statement read's review names the package's own doc.
    expect(stated.reasons?.statementRead).toContain(
      '(packages/provider-sparkplug/docs/sparkplug.md, "Agent mode and MCP")',
    );
  });

  test("run_sparkplug_read's description says it answers totals only, names no id, opens two broker sessions on a first call and takes no offset", () => {
    const description = written(languageData().agent?.mcp?.text.description ?? "");
    expect(description).toContain("{engines}; other engines refuse it.");
    expect(description).toContain("answers totals only");
    expect(description).toContain("never a metric name or value and never the id it named");
    expect(description).toContain(
      "no answer is complete: an edge node or device not seen in the window may still exist, and no answer says one is online, offline or absent",
    );
    expect(description).toContain("The first call on a connection opens two broker sessions");
    expect(description).toContain("a later call opens the read alone");
    expect(description).toContain("timeout_ms must be at least 5000");
    expect(description).toContain("inspect_schema lists no group, edge node or device");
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
    expect(Object.entries(SPARKPLUG_METADATA_ONLY).map(([operation, columns]) => ({ operation, columns }))).toEqual(
      operations.map(({ operation, columns }) => ({ operation, columns })),
    );
  });

  test("every answer the recorded captures hold fits one of the manifest's metadata-only operations", () => {
    const capture = (directory: string) =>
      JSON.parse(readFileSync(path.join(PACKAGE, `tests/fixtures/sparkplug/${directory}/boundary.json`), "utf8"));
    const answered = [
      ...recordedRows(capture("mosquitto-2.0.22/agent-boundary")),
      ...recordedRows(capture("emqx-5.8.9/agent-boundary")),
      ...recordedRows(capture("mosquitto-2.0.22/mcp-boundary")),
    ];
    // Seven answers in each agent capture and six in the MCP capture, window and exact reads among them.
    expect(answered).toHaveLength(20);
    const seen = new Set<string>();
    for (const rows of answered) {
      const verdict = held(Object.keys(rows[0] ?? {}), rows);
      expect(verdict).toEqual({ operation: expect.any(String), rows: "read" });
      seen.add(String(verdict.operation));
    }
    // The window's columns and an exact read's, which the group, edge node and device reads share.
    expect([...seen].sort()).toEqual(["group", "window"]);
  });
});

/** Every answer's one `row` a capture records, wherever the capture keeps it, in document order, as a list of one. */
function recordedRows(node: unknown): Record<string, unknown>[][] {
  if (Array.isArray(node)) return node.flatMap(recordedRows);
  if (node === null || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const row = record.row;
  const own = row !== null && typeof row === "object" && !Array.isArray(row) ? [[row as Record<string, unknown>]] : [];
  return [...own, ...Object.values(record).flatMap(recordedRows)];
}

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "sparkplug")?.sqlWriting).toBe("standard");
  });
});
