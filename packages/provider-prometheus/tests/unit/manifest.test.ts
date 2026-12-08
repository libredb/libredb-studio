/**
 * The package's manifest, libredb-provider.json: Prometheus's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it, the members a test below names held to the legacy
 * declaration, register row, capabilities and relative it was composed from.
 *
 * The four legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (7bb89f0f0), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/prometheus.json, byte for byte,
 * `legacy-register-row.json` is Prometheus's row of packages/grant-register/src/register.json,
 * `legacy-capabilities.json` is what the legacy `PrometheusProvider` answered from `getCapabilities()` and
 * `getLabels()`, and `legacy-relative.json` is the VictoriaMetrics row of src/lib/db/compatibility.ts's
 * `WIRE_COMPATIBLE_ENGINES`. The package imports nothing of Studio's core, so a test below that holds a member to its
 * legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { promqlSelectQuery, promqlTableQuery } from "../../src/generators";
import * as httpTransport from "../../src/http-transport";
import record from "../../src/index";
import { readPrometheusAgentRequest } from "../../src/language";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRelative from "../fixtures/legacy-relative.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The longest note the manifest schema admits. */
const NOTE_BOUND = 300;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine prometheus", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["prometheus"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the password box's label and hint are the legacy declaration's, the dialect names no generator of Studio's table, and the engine states no caution", () => {
    // The label and hint tests/components/ConnectionModal.test.tsx reads through its mock's mirror.
    expect(engine?.connection.dialog?.labels).toEqual(legacyDeclaration.connection.dialog.labels as never);
    expect(engine?.connection.dialog?.hints).toEqual(legacyDeclaration.connection.dialog.hints as never);
    expect(engine?.connection.dialog?.labels?.find((label) => label.field === "password")?.text).toBe(
      "Password or token",
    );
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(legacyDeclaration.editor.dialect).toBeNull();
    expect(engine?.editor.dialect?.generators).toBeUndefined();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the tokenizer is the grammar fixture, byte for byte as data", () => {
    // tests/fixtures/editor-grammars/promql.json is the data the move's ledger tool translated from the legacy Monarch
    // grammar, which grammar.test.ts holds against the legacy drawing.
    const fixture = readFileSync(path.join(PACKAGE, "tests/fixtures/editor-grammars/promql.json"), "utf8");
    expect(engine?.editor.language.tokenizerData).toEqual(JSON.parse(fixture));
    expect(engine?.editor.language.monacoId).toBe("promql");
    // A language is a console exactly where it states console data (#3252).
    expect(Object.hasOwn(engine?.editor.language ?? {}, "consoleData")).toBe(false);
  });

  test("the grants equal the legacy register row, reasons and all, but the digest of the package's own language data", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined || engine?.statementLanguageData == null) {
      throw new Error("The manifest states no grants or no language data.");
    }
    // The digest is the SHA-256 of the language data's canonical text, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, ...digests, metadataEndpoint: false } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's; the digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual(legacyRow.reasons);
    expect(reviewed).toStartWith(
      "Prometheus: the provider's structural closed endpoint table PATHS (src/http-transport.ts)",
    );
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
    expect(stated.grants.statementLanguage).toBe("promql");
  });

  test("the function table holds the reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "promqlAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "promqlTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "promqlSelectQuery" },
    ]);
    expect(Object.keys(record.functions?.prometheus ?? {}).sort()).toEqual([
      "promqlAgentRequest",
      "promqlSelectQuery",
      "promqlTableQuery",
    ]);
    expect(record.functions?.prometheus?.promqlAgentRequest).toBe(readPrometheusAgentRequest);
    expect(record.functions?.prometheus?.promqlTableQuery).toBe(promqlTableQuery);
    expect(record.functions?.prometheus?.promqlSelectQuery).toBe(promqlSelectQuery);
  });

  test("the object model is the legacy capabilities' model", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.agentWalkScope).toBeNull();
    // The members the legacy capabilities left out, each read at the default an absent member read as.
    const legacyModel = legacy as Record<string, unknown>;
    expect({
      containerNameSpelling: objects.containerNameSpelling,
      rowActions: objects.rowActions,
      containersNameKinds: objects.containersNameKinds,
      tablesNeedContainer: objects.tablesNeedContainer,
      tablesAreDerivedGroupings: objects.tablesAreDerivedGroupings,
      maskedNameKinds: objects.maskedNameKinds,
      schemaDiffScope: objects.schemaDiffScope,
    }).toEqual({
      containerNameSpelling: legacyModel.containerNameSpelling ?? null,
      rowActions: legacyModel.rowActions ?? [],
      containersNameKinds: legacyModel.containersNameKinds ?? false,
      tablesNeedContainer: legacyModel.tablesNeedContainer ?? false,
      tablesAreDerivedGroupings: legacyModel.tablesAreDerivedGroupings ?? false,
      maskedNameKinds: legacyModel.maskedNameKinds ?? [],
      schemaDiffScope: legacyModel.schemaDiffScope ?? null,
    } as never);
    // Each legacy kind with the defaults its optional members read as.
    const legacyKinds = (legacy.objectKinds as Record<string, unknown>[]).map((kind) => ({
      id: kind.id,
      role: kind.role,
      label: kind.label,
      labelPlural: kind.labelPlural,
      hasColumns: kind.hasColumns ?? false,
      hasSource: kind.hasSource ?? false,
      sourceLanguage: kind.sourceLanguage ?? null,
      childKinds: kind.childKinds ?? [],
      attachedTo: kind.attachedTo ?? null,
      countIsListing: kind.countIsListing ?? false,
      enumeratedBy: kind.enumeratedBy ?? null,
      machineNames: kind.machineNames ?? null,
      group: kind.group ?? null,
    }));
    expect(
      objects.objectKinds.map(
        ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
          childKinds,
          attachedTo,
          countIsListing,
          enumeratedBy,
          machineNames,
          group,
        }) => ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
          childKinds,
          attachedTo,
          countIsListing,
          enumeratedBy,
          machineNames,
          group,
        }),
      ),
    ).toEqual(legacyKinds as never);
    expect(legacyKinds.map((kind) => kind.id)).toEqual([
      "metric",
      "rule_group",
      "recording_rule",
      "alerting_rule",
      "scrape_pool",
      "target",
    ]);
    // Nothing of the tree takes a row write or a source edit: the package is read only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the editor's write path proof names the package's endpoint table", () => {
    // The editor's write path is absent, so its evidence is the proof form: `PATHS`, the closed table of the HTTP API
    // endpoints a request may name, in the module the build requires every bundle to carry, which exports it.
    expect(engine?.safeguards.writePaths.editor).toEqual({
      reach: "absent",
      proof: { module: "src/http-transport.ts", symbol: "PATHS" },
    });
    expect(legacyDeclaration.safeguards.writePaths.editor.proof?.symbol).toBe("PATHS");
    expect(Object.isFrozen(httpTransport.PATHS)).toBe(true);
    expect(httpTransport.PATHS.QUERY).toBe("/api/v1/query");
    for (const path of ["objectEdit", "maintenance", "transaction"] as const) {
      expect(engine?.safeguards.writePaths[path]).toEqual({ reach: "absent" });
    }
  });

  test("the calls offer the console with readOnly and cancel, the tree, Source and the monitoring panel, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview", "tables", "storage"]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
  });

  test("the compatibility entries name Prometheus 3.13.3 and VictoriaMetrics 1.152.0 at the image digests their captures name", () => {
    // The images are the ones the captures' provenance table names.
    const captures = readFileSync(path.join(PACKAGE, "tests/fixtures/prometheus/README.md"), "utf8");
    const image = (product: string, tag: string) => {
      const found = new RegExp(
        `^\\| ${product} image \\| \`[^\`]+:${tag}\`, \`([^@\`]+)@(sha256:[0-9a-f]{64})\``,
        "m",
      ).exec(captures);
      if (found === null) throw new Error(`The captures' README names no ${product} image at ${tag}.`);
      return { repository: found[1], digest: found[2] };
    };
    expect(manifest.compatibility).toEqual([
      {
        engine: "prometheus",
        product: "Prometheus",
        versions: { kind: "list", list: ["3.13.3"] },
        tested: [{ version: "3.13.3", image: image("Prometheus", "v3\\.13\\.3") }],
      },
      {
        engine: "prometheus",
        product: "VictoriaMetrics",
        versions: { kind: "list", list: ["1.152.0"] },
        tested: [{ version: "1.152.0", image: image("VictoriaMetrics", "v1\\.152\\.0") }],
        notes: expect.any(Array),
      },
    ]);
    expect(manifest.compatibility[0]?.tested[0]?.image).toEqual({
      repository: "prom/prometheus",
      digest: "sha256:6976aa8a60fec930796ce5772b8d12da7a318a5daa8d40d69c5c7819a05eeed7",
    });
    // The legacy row's probed version is the one tested.
    expect(legacyRelative.probedVersion).toStartWith("VictoriaMetrics v1.152.0 ");
  });

  test("VictoriaMetrics' notes carry each legacy caveat within the note bound: the first, on the Overview and Storage tabs and the Scrape pools folder, rewritten with its facts", () => {
    const notes = manifest.compatibility[1]?.notes ?? [];
    const caveats = legacyRelative.caveats;
    expect(caveats).toHaveLength(8);
    expect(notes).toHaveLength(caveats.length);
    for (const note of notes) expect(note.length).toBeLessThanOrEqual(NOTE_BOUND);
    // Seven caveats fit the bound and are stated as the legacy row wrote them.
    expect(notes.slice(1)).toEqual(caveats.slice(1));
    // The first did not fit, so it is rewritten, keeping each of its facts: the monitoring tabs and the folder that
    // fail, the folder's count, the three paths, the answer VictoriaMetrics gives them, that the message shown says the
    // server does not serve the path, and that it is not one of a server out of reach. Each row pairs the legacy
    // wording of a fact with the note's.
    const [first] = caveats;
    const [rewritten] = notes;
    expect(first?.length).toBeGreaterThan(NOTE_BOUND);
    for (const [legacyWording, noteWording] of [
      ["Overview and Storage tabs of the monitoring dashboard fail", "monitoring Overview and Storage tabs"],
      ["Scrape pools folder", "Scrape pools folder"],
      ["whose count reads unavailable", "(count unavailable) fail"],
      ["/api/v1/status/runtimeinfo", "/api/v1/status/runtimeinfo"],
      ["/api/v1/status/flags", "/api/v1/status/flags"],
      ["/api/v1/scrape_pools", "/api/v1/scrape_pools"],
      ["HTTP 400", "HTTP 400"],
      ["'unsupported path requested'", "'unsupported path requested'"],
      ["the message shown says the server does not serve the path", "shown as a path not served"],
      ["rather than a server that cannot be reached", "not a server out of reach"],
    ] as const) {
      expect({
        fact: legacyWording,
        legacy: first?.includes(legacyWording),
        note: rewritten?.includes(noteWording),
      }).toEqual({
        fact: legacyWording,
        legacy: true,
        note: true,
      });
    }
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "prometheus")?.sqlWriting).toBe("standard");
  });
});
