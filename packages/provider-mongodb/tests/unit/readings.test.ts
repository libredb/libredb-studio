/**
 * mongo's two curated readings as the manifest states them (`statementLanguageData.agent.readings`) and as the package
 * answers them through its `agent.reading` call, held by the SDK kit's `checkAgentReading`, which reads the manifest,
 * builds and checks the request and reads the answer as Studio's host does, over a session the record opened under the
 * agent read-only profile against the driver stand-in (tests/helpers/driver.ts).
 *
 * The plan reading is the legacy mongo agent leg's inspect_plan and the profile reading its profile_table
 * (src/lib/agent/languages/mongo/tools.ts at 99045ca7a); their tools are spelled explain_command and
 * profile_collection, since a reading's tool never takes a name of Studio's own tools. The audited call, its charge,
 * the repair ledger, the run's byte measure and the untrusted fence stay Studio's agent mode.
 *
 * No case reads a file mode, a link or a line ending, so every platform takes the same steps. Every password is
 * generated at run time.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import { type CallContext, defineProvider, envReader } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkAgentReading } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { AGENT_COMMAND_COMMENT } from "../../src/agent-read";
import { MONGODB_FUNCTIONS } from "../../src/functions";
import { type MongoHandle, mongodbProviderImpl } from "../../src/provider";
import { MockObjectId, mongoDriver, resetMongoDriver, standInDriver } from "../helpers/driver";
import { AGENT_STATEMENTS, openContext, refusalOf, rejection } from "../helpers/served";

const manifest = manifestJson as unknown as ProviderManifest;
const readings = manifest.engines[0]?.statementLanguageData?.agent?.readings ?? [];

/** The reading the manifest states under `id`. */
function stated(id: string): AgentCuratedReading {
  const reading = readings.find((entry) => entry.id === id);
  if (reading === undefined) throw new Error(`the manifest states no reading ${id}`);
  return reading;
}

/** The time every call has left on the record's clock. */
const TIME_LEFT = 4_000;
let deadline = 0;

const call = (): CallContext => ({
  deadline,
  signal: new AbortController().signal,
  env: envReader([], () => undefined),
});

/** The implementation over the stand-in driver, the record the kit reads, and a handle opened under the agent profile. */
async function opened() {
  const impl = mongodbProviderImpl({ driver: standInDriver, now: () => deadline - TIME_LEFT });
  const record = defineProvider(manifest, impl, MONGODB_FUNCTIONS);
  const connection = { host: "localhost", port: 27017, user: "app", password: randomUUID(), database: "testdb" };
  const { handle } = await impl.open(openContext(connection, AGENT_STATEMENTS, call()));
  return { impl, record, handle: handle as MongoHandle };
}

beforeEach(() => {
  deadline = Date.now() + 60_000;
  resetMongoDriver();
});

describe("the plan reading", () => {
  test("the plan reading wraps the command in explain at queryPlanner verbosity", async () => {
    const reading = stated("plan");
    expect(reading).toMatchObject({
      tool: { name: "explain_command" },
      input: [{ name: "command", kind: "request", required: true }],
      workflow: { type: "query-optimization" },
      goal: { bar: "cited", verifier: "agent-query-optimization-mongo.2" },
    });
    const { record, handle } = await opened();
    const command = JSON.stringify({ collection: "orders", operation: "find", filter: { status: "paid" } });
    const check = await checkAgentReading(record, {
      engine: "mongodb",
      handle,
      ctx: call(),
      reading: "plan",
      input: { command },
      maxBytes: 262_144,
    });
    if (check.kind !== "read") throw new Error(`the reading was not read: ${JSON.stringify(check)}`);
    // The cursor the command opens is explained, never iterated: the plan, and none of the command's documents.
    const cursor = mongoDriver.cursors.at(-1);
    expect(cursor).toMatchObject({ kind: "find", namespace: "testdb.orders", filter: { status: "paid" } });
    expect(cursor?.explained).toMatchObject({ verbosity: "queryPlanner" });
    expect(check.answer.kind).toBe("rows");
    if (check.answer.kind !== "rows") return;
    expect(check.answer.rows).toHaveLength(1);
    expect(check.answer.columns.map((column) => column.name)).toContain("queryPlanner");
  });

  test("a command the package's reader refuses is refused before anything is sent", async () => {
    const { impl, handle } = await opened();
    const cursors = mongoDriver.cursors.length;
    const write = JSON.stringify({ collection: "orders", operation: "deleteMany" });
    const error = await rejection(
      impl.agent?.reading?.(
        handle,
        { reading: "plan", input: { command: write }, maxRows: 1, maxBytes: 1_024 },
        call(),
      ),
    );
    expect(refusalOf(error)).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(mongoDriver.cursors).toHaveLength(cursors);
  });
});

describe("the profile reading", () => {
  test("the profile reading answers counts only", async () => {
    const reading = stated("profile");
    expect(reading).toMatchObject({
      tool: { name: "profile_collection" },
      input: [{ name: "collection", kind: "text", required: true }],
      workflow: { type: "database-assessment" },
      goal: { bar: "held", verifier: "agent-database-assessment-mongo.1" },
    });
    // Digit-free, so the email column counts no digit run whatever the UUID holds: its last group can hold the nine
    // digits in a row the profile counts.
    const secret = `${randomUUID().replace(/[0-9]/g, (digit) => "ghijklmnop"[Number(digit)])}@example.com`;
    mongoDriver.collectionData = [
      { _id: new MockObjectId("aaa"), email: secret, phone: "555123456789", age: 30 },
      { _id: new MockObjectId("bbb"), email: "not an address", age: null },
      { _id: new MockObjectId("ccc") },
    ];
    const { record, handle } = await opened();
    const check = await checkAgentReading(record, {
      engine: "mongodb",
      handle,
      ctx: call(),
      reading: "profile",
      input: { collection: "people" },
      maxBytes: 262_144,
    });
    if (check.kind !== "read" || check.answer.kind !== "rows") throw new Error(JSON.stringify(check));
    expect(check.answer.columns.map((column) => column.name)).toEqual([
      "field",
      "type",
      "documents",
      "present",
      "shaped",
      "digits",
    ]);
    // One row per sampled field, `_id` first: the documents, those holding a value, and, for a string field, the
    // email shapes and digit runs. A field that is not text is not shape-counted.
    expect(check.answer.rows).toEqual([
      ["_id", "objectId", 3, 3, null, null],
      ["age", "mixed(number|null)", 3, 1, null, null],
      ["email", "string", 3, 2, 1, 0],
      ["phone", "string", 3, 1, 0, 1],
    ]);
    // Only counts crossed: no value of any document is in the answer.
    expect(JSON.stringify(check.answer)).not.toContain(secret);
    expect(JSON.stringify(check.answer)).not.toContain("555123456789");
    // The sample and the count each ran in the bound database, under the agent's comment and within the call's time.
    const [sample, counted] = mongoDriver.cursors.slice(-2);
    expect(sample).toMatchObject({ kind: "find", namespace: "testdb.people" });
    expect(sample?.options).toMatchObject({ comment: AGENT_COMMAND_COMMENT, maxTimeMS: TIME_LEFT });
    expect(sample?.builders).toMatchObject({ limit: 100 });
    expect(counted).toMatchObject({ kind: "aggregate", namespace: "testdb.people" });
    const stage = counted?.pipeline?.[0] as { readonly $group: object } | undefined;
    if (stage === undefined) throw new Error("the count sent no stage");
    expect(Object.keys(stage.$group)).toEqual([
      "_id",
      "row_count",
      "present_0",
      "present_1",
      "present_2",
      "shaped_2",
      "digits_2",
      "present_3",
      "shaped_3",
      "digits_3",
    ]);
  });

  test("an empty collection's profile is a profile of zero documents", async () => {
    mongoDriver.collectionData = [];
    const { record, handle } = await opened();
    const check = await checkAgentReading(record, {
      engine: "mongodb",
      handle,
      ctx: call(),
      reading: "profile",
      input: { collection: "empty" },
      maxBytes: 262_144,
    });
    expect(check).toMatchObject({ kind: "read", answer: { kind: "rows", rows: [] } });
  });
});
