/**
 * The package's manifest, libredb-provider.json: RabbitMQ's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register row
 * and capabilities it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree, as Studio held them:
 * `legacy-register-row.json` is RabbitMQ's row of packages/grant-register/src/register.json at the base of the
 * capability port (8997d948a), where the AMQP port is already RabbitMQ's own declared field; `legacy-capabilities.json`
 * is what the legacy `RabbitMQProvider` answered from `getCapabilities()` and `getLabels()` at the parent of the move
 * (a2b360bb6). The package imports nothing of Studio's core, so a test below that holds a member to its legacy text
 * reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  composeStatementLanguageData,
  type EngineGrant,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine rabbitmq", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["rabbitmq"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the grants equal the legacy register row, and the reasons but the statementRead doc path, but the digest of the package's own language data", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined || engine?.statementLanguageData == null)
      throw new Error("The manifest states no grants or no language data.");
    // RabbitMQ states no console as data, so its digest is the SHA-256 of the language data's canonical text alone,
    // as Studio's register census and its providers:key command hash it.
    expect(engine.editor.language.consoleData).toBeUndefined();
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, ...digests, metadataEndpoint: false } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but one: statementRead names the package's doc in place of the legacy one. The
    // digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual({
      ...legacyRow.reasons,
      statementRead:
        "Opened on its own: run_rabbitmq_read runs under the boundary agent mode uses, the provider's structural closed table (a read client that encodes no take, publish, purge or declare, the stream-only type check before any frame and the `x-stream-offset` 406 backstop), answered metadata only, each message's offset and body size; message values stay withheld (packages/provider-rabbitmq/docs/rabbitmq.md, \"Agent mode and MCP\"; backlog B108).",
    });
    expect(reasons.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(reviewed).toStartWith("RabbitMQ: the request form's rules");
    expect(reviewed).toContain("the provider's structural closed table");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("rabbitread names rabbitmq, the agent's name for the only read request language RabbitMQ runs", () => {
    // The fence alias Studio reads an agent's or a chat's fenced request by, the language's name and the grant agree.
    expect(engine?.editor.fenceAliases).toEqual(["rabbitread"]);
    expect(engine?.statementLanguageData?.name).toBe("rabbitread");
    expect(engine?.agent?.statementLanguage).toBe("rabbitread");
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementLanguage).toBe("rabbitread");
  });

  test("the safety dialog reads no destructive verb and posts nothing for an AI analysis", () => {
    // A read request reads a stream's messages and nothing else (#1656), as the legacy confirmation vocabulary said.
    expect(composeStatementLanguageData(engine?.statementLanguageData)?.confirmation).toEqual({
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    });
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.decidesAlone).toBe(true);
  });

  test("the entry's record carries the function table its manifest names", () => {
    expect(checkProviderModule(record)).toEqual([]);
    if (engine === undefined) throw new Error("The manifest states no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([{ slot: "/statementLanguageData/agent/request/reader", name: "rabbitmqAgentRequest" }]);
    expect(Object.keys(record.functions?.rabbitmq ?? {})).toEqual(["rabbitmqAgentRequest"]);
  });

  test("the object model states one virtual host level, the three kinds and no foreign keys, as the legacy capabilities did", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // The manifest leaves out the walk's rule for no default and the containers walked besides the default, as the
    // legacy capabilities did, and the session reads each at its absent reading.
    expect(objects.agentWalkScope).toEqual({ ...legacy.agentWalkScope, alsoWalk: [], whenNoDefault: null } as never);
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, sourceLanguage, countIsListing }) => ({
          id,
          role,
          label,
          labelPlural,
          ...(hasColumns ? { hasColumns } : {}),
          hasSource,
          sourceLanguage,
          countIsListing,
        }),
      ),
    ).toEqual(legacy.objectKinds as never);
    // Nothing of a stream, queue or exchange takes a row write or a source edit: the package is read only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer console execute with readOnly, cancel, the tree, the source, the overview panel and Test Connection's check, and nothing else", () => {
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
      testConnection: { check: "offered" },
    });
    // The record implements exactly the calls its manifest offers.
    expect(checkProviderModule(record)).toEqual([]);
    expect(typeof record.impl.testConnection?.check).toBe("function");
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview"]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    const legacyProof = legacyCapabilities.capabilities.writeReach.editor.proof;
    const proof = (engine?.safeguards.writePaths.editor as { proof?: unknown } | undefined)?.proof;
    expect(proof).toEqual({ module: "src/amqp/codec.ts", symbol: legacyProof.symbol });
    const codec = (await import("../../src/amqp/codec")) as Record<string, unknown>;
    expect(typeof codec[legacyProof.symbol]).toBe("function");
  });

  test("the empty AMQP port caution is the legacy sentence", () => {
    // The legacy provider's `connectWarnings()` for an empty AMQP port, at a2b360bb6.
    expect(engine?.cautions).toEqual([
      {
        id: "amqp-port-empty",
        sentence:
          "AMQP port is empty, so this connection browses streams but cannot read their messages; set AMQP port to read them.",
      },
    ]);
  });

  test("the compatibility names the two broker images Studio's compose file and boundary kits pin, by their digests", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "rabbitmq",
        product: "RabbitMQ",
        versions: { kind: "list", list: ["4.2.9", "4.3.6"] },
        tested: [
          {
            version: "4.3.6",
            image: {
              repository: "rabbitmq",
              digest: "sha256:8dd6e3570ddaa2ef82a6c3a8950e79c1f73893adfbdddbc374fc1f1ac8a0f5dd",
            },
          },
          {
            version: "4.2.9",
            image: {
              repository: "rabbitmq",
              digest: "sha256:9e9fd21d60f060acc9ecbd847cd1dcb87e6550bdb0297c27e79a40bfe1766ce4",
            },
          },
        ],
        notes: ["An open refuses a broker below 4.2, the floor the legacy provider held."],
      },
    ]);
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "rabbitmq")?.sqlWriting).toBe("standard");
  });
});
