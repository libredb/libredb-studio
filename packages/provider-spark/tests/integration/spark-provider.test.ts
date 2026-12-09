/**
 * Apache Spark provider, end to end over answers Spark gave.
 *
 * The package's record runs, every call through the SDK's testing kit (`serve`), which admits the record and holds
 * each answer to its contract form: the open's connection options, sessions, the two-step statement run, the result
 * stream and its budgets, the Arrow decoder, the error table, the object tree, Source, the overview panel, health and
 * the Test Connection check. Only the wire is replaced, by the recorded transport of `tests/helpers/spark-fixtures.ts`,
 * handed to `sparkProviderImpl` as its transport seam; `grpc-client.ts` itself is proven against a fake server in
 * `tests/unit/grpc-client.test.ts`. A call is matched by its RPC and its decoded request, and a request no capture
 * matches fails the case by name, from the transport's missed list when the provider swallowed the failed call: no
 * answer is invented. The open is handed an egress service that admits every host; the recorded transport dials none.
 *
 * The captures were taken by `tests/live/spark-evidence.ts` on 2026-10-13, under bun, from two servers:
 * - `apache/spark:4.2.0@sha256:fc64959c04bd87b0ac686be9aaa9008b69cdb1afc695400528279c8b01f43d89`, whose AnalyzePlan
 *   answers the version "4.2.0" (services `spark`, `spark-auth` and `spark-tls`, the TLS proxy in front of
 *   `spark-auth`, into `tests/fixtures/spark/4.2.0/`);
 * - `apache/spark:4.1.3@sha256:bf9d035a7c32a8ca46aa58d6348182ffd7d2dff6409206ecfbb3915ff1fef211`, whose AnalyzePlan
 *   answers the version "4.1.3" (service `spark-4-1`, into `tests/fixtures/spark/4.1.3/`).
 * The digests are in each capture's own header, with the service that answered it: the provenance test below holds
 * them to SPARK_SERVICE_IMAGES, where spark-tls carries the pin of spark-auth, the server behind its proxy, and finds
 * each capture's row in the section of its version in `tests/fixtures/spark/README.md`, which lists every capture with
 * its service, RPC, date and runtime and no digest. `tests/unit/capture-catalog.test.ts` holds each fixture
 * container's image to those pins.
 *
 * Moved from Studio's tests/integration/db/spark-provider.test.ts with the provider, which drove the legacy class.
 * The titles that drove Studio's own surfaces stayed with Studio: the agent's grounding walk in the agent and planning
 * modes, which runs Studio's context snapshot over its host core (the tree reads the walk made are held below by "the
 * tree marks the session-default catalog and namespace, and a catalog Spark cannot load is refused with its text"),
 * and the shared object-surface conformance helper, which the SDK's kit has no counterpart of (the absent object's
 * Source is held below by "Source of a table Spark does not have is refused as the query kind, naming the table").
 *
 * What is BUILT rather than read from a capture, each labelled where it is built:
 * - the ids: the replay writes the request's own session, operation and tag ids into the echo fields of the captured
 *   answer, because the client chooses them at random, and answers every call of one session with one server-side
 *   session id, because each capture comes from its own run and the provider reads a changed id as a restarted
 *   server; every case shares this step;
 * - the version refusal: the 4.2.0 version answer rewritten to "3.5.9" and "4.0.4", since no capture is of a server
 *   below the floor;
 * - the nested namespace listing: the session catalog's `SHOW NAMESPACES` answer rewritten to multi-part spellings,
 *   because no catalog of the open-source fixture nests.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CallContext,
  type ConnectionFieldValues,
  type Column,
  defineProvider,
  envReader,
  type OpenContext,
  type ProviderImpl,
  type ResultSource,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SPARK_ERROR_SENTENCES } from "../../src/errors";
import { SPARK_FUNCTIONS } from "../../src/functions";
import { renderPlan } from "../../src/plan";
import type { SparkWireTransport } from "../../src/grpc-client";
import { sparkProviderImpl } from "../../src/provider";
import { SPARK_CUT_WARNINGS } from "../../src/result-stream";
import { passThroughEgress } from "../helpers/egress";
import { readSparkCapture, type SparkCaptureVersion } from "../helpers/spark-captures";
import { type RecordedSparkTransport, recordedSparkTransport } from "../helpers/spark-fixtures";
import { columnsStream } from "../helpers/spark-ipc";
import {
  SPARK_CAPTURE_CATALOG,
  SPARK_CAPTURE_NAMES,
  SPARK_EVERY_TYPE_SELECT,
  SPARK_SAMPLE_NAMESPACE,
  SPARK_SERVICE_IMAGES,
  type SparkCaptureEntry,
  type SparkCaptureName,
} from "../live/spark-evidence-plan";

function entry(name: SparkCaptureName): SparkCaptureEntry {
  const found = SPARK_CAPTURE_CATALOG.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the capture plan has no entry ${name}`);
  return found;
}

/** The statement a capture ran, read from the plan, because the matcher compares statement texts. */
function actionSql(name: SparkCaptureName): string {
  const { action } = entry(name);
  if (!("sql" in action) || action.sql === undefined) throw new Error(`the capture plan's ${name} runs no statement`);
  return action.sql;
}

/** The first statement a capture ran before its own, read from the plan. */
function beforeSql(name: SparkCaptureName): string {
  const sql = entry(name).before?.[0]?.sql;
  if (sql === undefined) throw new Error(`the capture plan's ${name} runs no statement before its own`);
  return sql;
}

/** Every recorded transport the running case made. */
const made: RecordedSparkTransport[] = [];

function recorded(...args: Parameters<typeof recordedSparkTransport>): RecordedSparkTransport {
  const transport = recordedSparkTransport(...args);
  made.push(transport);
  return transport;
}

afterEach(() => {
  // A request no capture answered fails the case, a call whose failure the provider swallowed included: no case
  // expects a miss.
  expect(made.splice(0).flatMap((transport) => transport.missed)).toStrictEqual([]);
});

const FIXTURES = join(import.meta.dir, "..", "fixtures", "spark");
const EVERY_TYPE_SELECT = SPARK_EVERY_TYPE_SELECT;
const EXPLAIN_STATEMENT = actionSql("explain-formatted");
const ROW_BUDGET_STATEMENT = actionSql("row-budget-cut");
const TIME_STATEMENT = actionSql("time-type-refused");
const PERMISSION_STATEMENT = actionSql("error-permission-denied");
const MAX_RESULT_STATEMENT = actionSql("error-max-result-size");
const SHOW_TABLES_STATEMENT = actionSql("show-tables-inline");
const SYNTAX_STATEMENT = actionSql("error-syntax");
const MISSING_TABLE_STATEMENT = actionSql("error-missing-table");
const LARGE_TYPES_SET = beforeSql("large-var-types-refused");
const LARGE_TYPES_SELECT = actionSql("large-var-types-refused");
const SUBSTITUTION_SET = beforeSql("substitution-off");
const SUBSTITUTION_SELECT = actionSql("substitution-off");
const ZSTD_SET = beforeSql("compressed-zstd");
const ZSTD_SELECT = actionSql("compressed-zstd");
const TEMP_VIEW_SCRIPT = [beforeSql("temp-view-script"), actionSql("temp-view-script")];

const CONNECT: readonly SparkCaptureName[] = [
  "connect-version",
  "release-session",
  "connect-session-setup",
  "connect-current-namespace",
];
/** A statement's own session: its Config set of the seven pairs, the setup every request session sends first. */
const STATEMENT_SESSION: readonly SparkCaptureName[] = ["request-session-setup"];
/** A connection's Catalog and Namespace: the sample namespace of the session catalog. */
const STUDIO_PLACE: ConnectionFieldValues = { database: "spark_catalog", schema: SPARK_SAMPLE_NAMESPACE };
/**
 * A connect with STUDIO_PLACE: the metadata session's setup sends SET CATALOG and USE NAMESPACE, and SHOW CURRENT
 * NAMESPACE then answers the studio namespace, recorded after the same two statements. Masked, that request is
 * connect-current-namespace's, so the two captures never share a transport: the first one listed would answer both.
 */
const CONNECT_STUDIO: readonly SparkCaptureName[] = [
  "connect-version",
  "release-session",
  "connect-session-setup",
  "set-catalog",
  "use-namespace",
  "connect-current-namespace-studio",
];
/** Spark's text for SHOW NAMESPACES IN `studio_unloaded`, a configured catalog it cannot load (show-namespaces-unloaded). */
const UNLOADED_CATALOG_TEXT = "requirement failed: Option 'url' is required.";

/** A call's context: 30 s from now, and an egress service that admits every host. */
function callContext(): CallContext {
  return {
    deadline: Date.now() + 30_000,
    signal: AbortSignal.timeout(31_000),
    env: envReader([], () => undefined),
    socketEgress: passThroughEgress(),
  };
}

/** The open context Studio's host builds for the replay's connection, `fields` over its host and port. */
function openContext(fields: ConnectionFieldValues = {}): OpenContext {
  return {
    ...callContext(),
    engine: "spark",
    connectionId: "spark-replay",
    connection: { host: "127.0.0.1", port: 15002, ...fields },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: true,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
    statementTimeoutMs: 60_000,
  };
}

/** The record over `transport`, as Studio takes it in, through the SDK's testing kit. */
function served(transport: SparkWireTransport): ProviderImpl<ServedHandle> {
  return serve(defineProvider(manifest, sparkProviderImpl({ transport }), SPARK_FUNCTIONS));
}

/** A session of the record over `transport`, opened with `fields`, and its close. */
async function opened(transport: SparkWireTransport, fields: ConnectionFieldValues = {}) {
  const provider = served(transport);
  const { handle } = await provider.open(openContext(fields));
  return { provider, handle, close: () => provider.close(handle, callContext()) };
}

/** A session over CONNECT, a statement session's setup and `names`, as most cases open one. */
async function connected(
  version: SparkCaptureVersion,
  names: readonly SparkCaptureName[],
  fields: ConnectionFieldValues = {},
) {
  const transport = recorded(version, [...CONNECT, ...STATEMENT_SESSION, ...names]);
  return { ...(await opened(transport, fields)), transport };
}

/** Every row of a source, read in one batch. */
async function rowsOf(source: ResultSource): Promise<readonly (readonly unknown[])[]> {
  const batch = await source.next({ maxRows: 1_000_000, maxBytes: 256 * 1024 * 1024, measure: () => 1 });
  await source.close();
  return batch.rows;
}

/** One statement's answer through the record, in `scope` when one is given: its one result's columns and rows. */
async function ran(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  scope?: string,
): Promise<{
  readonly columns: readonly Column[];
  readonly rows: readonly (readonly unknown[])[];
  readonly warnings: readonly { readonly message: string }[];
  readonly boundApplied: boolean;
}> {
  const answer = await provider.console.execute(
    handle,
    { statement, page: { unlimited: true }, ...(scope === undefined ? {} : { scope }) },
    callContext(),
  );
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  return {
    columns: result.columns,
    rows: await rowsOf(result),
    warnings: answer.warnings,
    boundApplied: answer.boundApplied === true,
  };
}

/** The containers the tree answers under `parent`, the top level's when none is given. */
async function containersOf(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, parent?: readonly string[]) {
  const answer = await provider.objects?.tree?.(
    handle,
    { action: "containers", ...(parent === undefined ? {} : { parent }) },
    callContext(),
  );
  if (answer === undefined || !("containers" in answer)) throw new Error("the tree answered no containers");
  return answer.containers;
}

/** The counts the tree answers for `container`. */
async function countsOf(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, container: readonly string[]) {
  const answer = await provider.objects?.tree?.(handle, { action: "count", container }, callContext());
  if (answer === undefined || !("counts" in answer)) throw new Error("the tree answered no counts");
  return answer.counts;
}

/** The names of the objects of `kind` the tree lists in `container`. */
async function namesOf(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  container: readonly string[],
  kind: string,
) {
  const answer = await provider.objects?.tree?.(handle, { action: "list", container, kind }, callContext());
  if (answer === undefined || !("objects" in answer)) throw new Error("the tree answered no objects");
  return answer.objects.map((object) => object.name);
}

/** A call's failure as the record raised it: its contract kind and its message. */
async function failureOf(pending: Promise<unknown>): Promise<{ readonly kind: string; readonly message: string }> {
  try {
    await pending;
  } catch (error) {
    const found = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as ProviderErrorRecord | undefined;
    if (found === undefined) throw error;
    return { kind: found.kind, message: (error as Error).message };
  }
  throw new Error("expected a failure");
}

/** A recorded transport whose AnalyzePlan version answer is rewritten (BUILT): the only way to replay an old server. */
function withVersion(base: SparkWireTransport, version: string): SparkWireTransport {
  return (options) => {
    const channel = base(options);
    return {
      ...channel,
      unary: async (rpc, request, call) => {
        const answer = await channel.unary(rpc, request, call);
        return rpc === "AnalyzePlan" ? { ...answer, spark_version: { version } } : answer;
      },
    };
  };
}

/**
 * A recorded transport whose `SHOW NAMESPACES IN \`spark_catalog\`` answer holds `spellings` (BUILT): no catalog of the
 * open-source fixture nests, so the captured answer's inline rows are replaced by one Utf8 `namespace` column.
 */
function withNamespaces(base: SparkWireTransport, spellings: readonly string[]): SparkWireTransport {
  return (options) => {
    const channel = base(options);
    return {
      ...channel,
      executePlan: (request, call, limits) => {
        const stream = channel.executePlan(request, call, limits);
        const query = (request as { plan?: { command?: { sql_command?: { input?: { sql?: { query?: string } } } } } })
          .plan?.command?.sql_command?.input?.sql?.query;
        if (query !== "SHOW NAMESPACES IN `spark_catalog`") return stream;
        const data = Buffer.from(columnsStream([{ name: "namespace", kind: "utf8", values: spellings }]));
        return {
          read: async () => {
            const response = (await stream.read()) as
              | { readonly sql_command_result?: { readonly relation: { readonly local_relation: object } } }
              | undefined;
            if (response?.sql_command_result === undefined) return response;
            const { relation } = response.sql_command_result;
            return {
              ...response,
              sql_command_result: { relation: { ...relation, local_relation: { ...relation.local_relation, data } } },
            };
          },
          get receivedBytes() {
            return stream.receivedBytes;
          },
          get truncated() {
            return stream.truncated;
          },
          cancel: () => stream.cancel(),
        };
      },
    };
  };
}

describe("provenance", () => {
  test("every capture carries its service's pinned image and digest, spark-tls's being spark-auth's, and tests/fixtures/spark/README.md lists it", () => {
    // spark-tls runs no Spark of its own: its captures are the answers of spark-auth's server, behind the proxy.
    expect(SPARK_SERVICE_IMAGES["spark-tls"]).toStrictEqual(SPARK_SERVICE_IMAGES["spark-auth"]);
    const readme = readFileSync(join(FIXTURES, "README.md"), "utf8");
    let read = 0;
    for (const version of ["4.2.0", "4.1.3"] as const) {
      // The version's section ends at the next heading, so a row is found only under its own version.
      const start = readme.indexOf(`\n## ${version}\n`);
      expect(start).toBeGreaterThan(-1);
      const end = readme.indexOf("\n## ", start + 1);
      const section = readme.slice(start, end === -1 ? undefined : end);
      for (const file of readdirSync(join(FIXTURES, version))) {
        const name = file.replace(/\.json$/, "") as SparkCaptureName;
        expect(SPARK_CAPTURE_NAMES).toContain(name);
        const { $captured } = readSparkCapture(version, name);
        expect($captured.sparkVersion).toBe(version);
        expect($captured.image).toBe(SPARK_SERVICE_IMAGES[$captured.service].image);
        expect($captured.digest).toBe(SPARK_SERVICE_IMAGES[$captured.service].digest);
        expect(section).toContain(`| \`${name}\` | ${$captured.service} | ${$captured.rpc} |`);
        expect(section).toContain(`| ${$captured.date} | ${$captured.runtime} |`);
        read += 1;
      }
    }
    expect(read).toBeGreaterThan(0);
  });
});

for (const version of ["4.2.0", "4.1.3"] as const) {
  describe(`replay on ${version}`, () => {
    test("connect: version, session setup, current catalog and namespace, the tokenless caution", async () => {
      const { provider, handle, transport, close } = await connected(version, []);
      expect(transport.served).toStrictEqual([...CONNECT]);
      // Test Connection's check answers the caution and sends nothing for it.
      expect(await provider.testConnection?.check?.(handle, callContext())).toStrictEqual({
        cautions: [{ id: "spark-tokenless", text: SPARK_ERROR_SENTENCES.tokenlessCaution("127.0.0.1", 15002) }],
      });
      expect(transport.served).toStrictEqual([...CONNECT]);
      await close();
    });

    test("connect with a catalog and a namespace: the metadata session runs SET CATALOG and USE NAMESPACE before its first read", async () => {
      const transport = recorded(version, CONNECT_STUDIO);
      const { close } = await opened(transport, STUDIO_PLACE);
      expect(transport.served).toStrictEqual([...CONNECT_STUDIO]);
      await close();
    });

    test("a statement that turns large types on, then a SELECT of a string: both refused with the large-types sentence", async () => {
      const { provider, handle, close } = await connected(version, [
        "large-var-types-set",
        "large-var-types-refused-command",
        "large-var-types-refused",
        // The Interrupt each refusal sends: a masked Interrupt by tag reads as the one cancel-interrupt captured.
        "cancel-interrupt",
      ]);
      // The SET's own inline answer arrives as LargeUtf8 (large-var-types-set, both versions).
      expect(await failureOf(ran(provider, handle, LARGE_TYPES_SET, "s-large"))).toStrictEqual({
        kind: "query",
        message: SPARK_ERROR_SENTENCES.largeVarTypes,
      });
      expect(await failureOf(ran(provider, handle, LARGE_TYPES_SELECT, "s-large"))).toStrictEqual({
        kind: "query",
        message: SPARK_ERROR_SENTENCES.largeVarTypes,
      });
      await close();
    });

    test("the every-type SELECT through both steps: 34 columns decoded and JSON-safe", async () => {
      const { provider, handle, close } = await connected(version, ["every-type-command", "every-type-relation"]);
      const captured = readSparkCapture(version, "every-type-command").$captured.request as {
        readonly plan: {
          readonly command: { readonly sql_command: { readonly input: { readonly sql: { readonly query: string } } } };
        };
      };
      expect(captured.plan.command.sql_command.input.sql.query).toBe(EVERY_TYPE_SELECT);
      const result = await ran(provider, handle, EVERY_TYPE_SELECT);
      expect(result.columns).toHaveLength(34);
      expect(() => JSON.stringify(result.rows)).not.toThrow();
      await close();
    });

    test("TIME is refused with Studio's sentence after Spark's text, its details fetched by the failure's errorId", async () => {
      const { provider, handle, transport, close } = await connected(version, [
        "time-type-refused-command",
        "time-type-refused",
        "time-type-refused-details",
      ]);
      const failure = await failureOf(ran(provider, handle, TIME_STATEMENT));
      expect(failure.kind).toBe("query");
      expect(failure.message).toContain(SPARK_ERROR_SENTENCES.timeTypeOff);
      expect(transport.served.filter((name) => name.endsWith("-details"))).toStrictEqual(["time-type-refused-details"]);
      await close();
    });

    test("SHOW TABLES answers inline with no Spark job", async () => {
      const { provider, handle, close } = await connected(version, ["show-tables-inline"]);
      const result = await ran(provider, handle, SHOW_TABLES_STATEMENT);
      expect(result.columns.map((column) => column.name)).toEqual(["namespace", "tableName", "isTemporary"]);
      await close();
    });

    test("Explain: EXPLAIN FORMATTED text becomes the plan tree", async () => {
      const { provider, handle, close } = await connected(version, ["explain-formatted"]);
      const result = await ran(provider, handle, EXPLAIN_STATEMENT);
      expect(String(result.rows[0][0])).toContain("== Physical Plan ==");
      await close();
    });

    test("the tree marks the session-default catalog and namespace, and a catalog Spark cannot load is refused with its text", async () => {
      const transport = recorded(version, [
        ...CONNECT,
        "show-catalogs",
        "config-catalog-keys",
        "show-namespaces",
        "show-namespaces-unloaded",
        "show-namespaces-unloaded-details",
      ]);
      const { provider, handle, close } = await opened(transport);
      const catalogs = await containersOf(provider, handle);
      expect(catalogs.map((container) => [container.path, container.isSessionDefault === true])).toStrictEqual([
        [["spark_catalog"], true],
        [["studio_unloaded"], false],
      ]);
      const namespaces = await containersOf(provider, handle, ["spark_catalog"]);
      expect(
        namespaces.filter((container) => container.isSessionDefault === true).map((container) => container.path),
      ).toStrictEqual([["spark_catalog", "default"]]);
      const before = transport.served.length;
      const unloaded = await failureOf(containersOf(provider, handle, ["studio_unloaded"]));
      expect(unloaded.message).toContain(UNLOADED_CATALOG_TEXT);
      // The kind Studio reads to cost the one catalog, and not the whole inventory, in a grounding walk.
      expect(unloaded.kind).toBe("query");
      expect(transport.served.slice(before)).toStrictEqual([
        "connect-current-namespace",
        "show-namespaces-unloaded",
        "show-namespaces-unloaded-details",
      ]);
      await close();
    });
  });
}

describe("replay on 4.2.0 only", () => {
  test("a missing token and a wrong token are refused as the authentication kind, each with its own sentence", async () => {
    const missing = await failureOf(served(recorded("4.2.0", ["auth-no-token"])).open(openContext()));
    expect(missing).toStrictEqual({ kind: "authentication", message: SPARK_ERROR_SENTENCES.tokenMissing });
    const wrong = await failureOf(
      served(recorded("4.2.0", ["auth-wrong-token"])).open(openContext({ password: crypto.randomUUID() })),
    );
    expect(wrong).toStrictEqual({ kind: "authentication", message: SPARK_ERROR_SENTENCES.tokenWrong });
  });

  test("the EXPLAIN answer the session hands is drawn by the package's renderer", async () => {
    // The plan text 4.2.0 answered is the text the package's plan test reads (tests/fixtures/plan/
    // spark-explain-formatted.txt, frozen from this capture), handed to the renderer as Studio hands it: one row, keyed
    // by the result's column name.
    const { provider, handle, close } = await connected("4.2.0", ["explain-formatted"]);
    const result = await ran(provider, handle, EXPLAIN_STATEMENT);
    await close();
    const text = readFileSync(join(import.meta.dir, "..", "fixtures", "plan", "spark-explain-formatted.txt"), "utf8");
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toStrictEqual([text]);
    const plan = renderPlan("spark-text", [{ [result.columns[0].name]: result.rows[0][0] }]);
    expect(plan?.raw).toBe(text);
    expect(plan?.root?.label).toBe("* Filter (3)");
  });

  test("a FROM-led result of 100,001 rows is cut by the row budget, with its warning and one Interrupt", async () => {
    const { provider, handle, transport, close } = await connected("4.2.0", [
      "row-budget-cut-command",
      "row-budget-cut",
      "cancel-interrupt",
    ]);
    const result = await ran(provider, handle, ROW_BUDGET_STATEMENT);
    expect(result.rows).toHaveLength(100_000);
    expect(result.boundApplied).toBe(true);
    expect(result.warnings).toEqual([{ message: SPARK_CUT_WARNINGS.rows }]);
    // interrupt() swallows a failed call, so `served` shows the one Interrupt its capture answered.
    expect(transport.served.filter((name) => name === "cancel-interrupt")).toEqual(["cancel-interrupt"]);
    await close();
  });

  test("a script in one scope: a temp view one statement makes, the next reads, both on the scope's one session", async () => {
    const { provider, handle, transport, close } = await connected("4.2.0", [
      "temp-view-create",
      "temp-view-script-command",
      "temp-view-script",
    ]);
    const before = transport.served.length;
    const rows: unknown[] = [];
    for (const statement of TEMP_VIEW_SCRIPT) {
      // oxlint-disable-next-line no-await-in-loop -- the script's statements run in order in one scope.
      rows.push((await ran(provider, handle, statement, "scope-script")).rows);
    }
    expect(rows).toStrictEqual([[], [[1]]]);
    // One session setup, then both statements: a session per statement would set up and release one for each.
    expect(transport.served.slice(before)).toStrictEqual([
      "request-session-setup",
      "temp-view-create",
      "temp-view-script-command",
      "temp-view-script",
    ]);
    expect(await provider.console.endScope?.(handle, { scope: "scope-script" }, callContext())).toStrictEqual({
      openTransaction: "none",
    });
    expect(transport.served.slice(before + 4)).toStrictEqual(["release-session"]);
    // The match masks session ids, so the ids the provider chose are read from `sessions`: the setup, both statements'
    // steps and the release carry the scope's one id, and the metadata session the connect set up carries another.
    const scope = transport.sessions[before];
    const metadata = transport.sessions[transport.served.indexOf("connect-current-namespace")];
    expect(transport.sessions.slice(before)).toStrictEqual([scope, scope, scope, scope, scope]);
    expect([scope, metadata]).toStrictEqual([expect.stringMatching(UUID), expect.stringMatching(UUID)]);
    expect(scope).not.toBe(metadata);
    await close();
  });

  test("errors: a syntax error with ErrorInfo, a missing table, a permission refusal's cause and maxResultSize, each with its FetchErrorDetails", async () => {
    const { provider, handle, transport, close } = await connected("4.2.0", [
      "error-syntax",
      "error-syntax-details",
      "error-missing-table",
      "error-missing-table-details",
      "error-permission-denied",
      "error-permission-denied-details",
      "error-max-result-size-command",
      "error-max-result-size",
      "error-max-result-size-details",
    ]);
    expect((await failureOf(ran(provider, handle, SYNTAX_STATEMENT))).kind).toBe("query");
    expect((await failureOf(ran(provider, handle, MISSING_TABLE_STATEMENT))).kind).toBe("query");
    expect((await failureOf(ran(provider, handle, PERMISSION_STATEMENT))).message).toContain("Permission denied");
    expect((await failureOf(ran(provider, handle, MAX_RESULT_STATEMENT))).message).toContain(
      SPARK_ERROR_SENTENCES.maxResultSize,
    );
    // Each FetchErrorDetails carried its failure's errorId, so the details captured in that failure's run answered it.
    expect(transport.served.filter((name) => name.endsWith("-details"))).toStrictEqual([
      "error-syntax-details",
      "error-missing-table-details",
      "error-permission-denied-details",
      "error-max-result-size-details",
    ]);
    await close();
  });

  test("substitution off: SELECT '${x}' after SET x=1 returns the text as written", async () => {
    const { provider, handle, close } = await connected("4.2.0", [
      "substitution-set",
      "substitution-off-command",
      "substitution-off",
    ]);
    await ran(provider, handle, SUBSTITUTION_SET, "scope-subst");
    const result = await ran(provider, handle, SUBSTITUTION_SELECT, "scope-subst");
    expect(result.columns.map((column) => column.name)).toEqual(["v"]);
    expect(result.rows).toEqual([["${x}"]]);
    await close();
  });

  test("a session SET of the codec to zstd, then the next result refused naming the codec", async () => {
    const { provider, handle, close } = await connected("4.2.0", [
      "compressed-zstd-set",
      "compressed-zstd-command",
      "compressed-zstd",
      // The Interrupt each refusal sends: a masked Interrupt by tag reads as the one cancel-interrupt captured.
      "cancel-interrupt",
    ]);
    // The SET's own inline answer is already a ZSTD batch (compressed-zstd-set), so it is refused as the SELECT is.
    expect((await failureOf(ran(provider, handle, ZSTD_SET, "scope-zstd"))).message).toContain(
      SPARK_ERROR_SENTENCES.compressed("zstd"),
    );
    expect((await failureOf(ran(provider, handle, ZSTD_SELECT, "scope-zstd"))).message).toContain(
      SPARK_ERROR_SENTENCES.compressed("zstd"),
    );
    await close();
  });

  test("the tree over the studio namespace's captures: catalogs, namespaces, objects, DESCRIBE and SHOW CREATE", async () => {
    const { provider, handle, close } = await connected("4.2.0", [
      "show-catalogs",
      "config-catalog-keys",
      "show-namespaces",
      "show-tables",
      "show-views",
      "show-user-functions",
      "describe-table",
      "describe-table-struct30",
      "describe-view",
      "show-create-table",
      "show-create-view",
    ]);
    const tree = provider.objects?.tree;
    const source = provider.objects?.source;
    if (tree === undefined || source === undefined) throw new Error("the record offers no tree or no Source");
    // The session catalog and the configured catalog key Spark has not loaded (config-catalog-keys).
    const catalogs = await containersOf(provider, handle);
    expect(catalogs.map((container) => container.path)).toEqual([["spark_catalog"], ["studio_unloaded"]]);
    const namespaces = await containersOf(provider, handle, ["spark_catalog"]);
    expect(namespaces.map((container) => container.name)).toContain(SPARK_SAMPLE_NAMESPACE);
    const studio = ["spark_catalog", SPARK_SAMPLE_NAMESPACE];
    expect(await countsOf(provider, handle, studio)).toEqual(STUDIO_COUNTS);
    expect((await namesOf(provider, handle, studio, "table")).sort()).toEqual(["every_type", "wide_struct"]);
    expect(await namesOf(provider, handle, studio, "view")).toEqual(["every_type_view"]);
    expect(await namesOf(provider, handle, studio, "function")).toEqual(["f1"]);
    for (const [name, kind, columns] of [
      ["every_type", "table", EVERY_TYPE_COLUMNS],
      ["wide_struct", "table", [["s", WIDE_STRUCT_TYPE]]],
      [
        "every_type_view",
        "view",
        [
          ["c_int", "int"],
          ["c_string", "string"],
        ],
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time on one session.
      expect(await tree(handle, { action: "describe", path: [...studio, name], kind }, callContext())).toStrictEqual({
        detail: {
          path: [...studio, name],
          columns: columns.map(([column, type]) => ({ name: column, type, nullable: true, isPrimary: false })),
          indexes: [],
          foreignKeys: [],
        },
      });
    }
    for (const [name, kind] of [
      ["every_type", "table"],
      ["every_type_view", "view"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time on one session.
      const [ddl] = (await source(handle, { path: [...studio, name], kind }, callContext())).parts;
      expect((ddl as { readonly text: string }).text).toContain(name);
    }
    await close();
  });

  test("Source of a table Spark does not have is refused as the query kind, naming the table", async () => {
    const { provider, handle, transport, close } = await connected("4.2.0", [
      "show-create-table-missing",
      "show-create-table-missing-details",
    ]);
    const source = provider.objects?.source;
    if (source === undefined) throw new Error("the record offers no Source");
    // Spark answers SHOW CREATE TABLE of it with [TABLE_OR_VIEW_NOT_FOUND] (show-create-table-missing).
    const failure = await failureOf(
      source(
        handle,
        { path: ["spark_catalog", SPARK_SAMPLE_NAMESPACE, "no_such_table"], kind: "table" },
        callContext(),
      ),
    );
    expect(failure.kind).toBe("query");
    expect(failure.message).toContain("no_such_table");
    expect(transport.served.filter((name) => name.startsWith("show-create-table-missing"))).toStrictEqual([
      "show-create-table-missing",
      "show-create-table-missing-details",
    ]);
    await close();
  });

  test("BUILT: a nested namespace listing, the session catalog's SHOW NAMESPACES answer rewritten to multi-part spellings", async () => {
    const spellings = ["studio", "lake.raw", "lake.`x.y`"];
    const transport = withNamespaces(recorded("4.2.0", [...CONNECT, "show-namespaces"]), spellings);
    const { provider, handle, close } = await opened(transport);
    const namespaces = await containersOf(provider, handle, ["spark_catalog"]);
    expect(namespaces.map((container) => container.path)).toEqual(
      spellings.map((spelling) => ["spark_catalog", spelling]),
    );
    await close();
  });

  test("health: one AnalyzePlan version read on the metadata session", async () => {
    const transport = recorded("4.2.0", CONNECT);
    const { provider, handle, close } = await opened(transport);
    const before = transport.served.length;
    expect((await provider.health(handle, callContext())).slowQueries).toEqual([]);
    expect(transport.served.slice(before)).toEqual(["connect-version"]);
    await close();
  });

  // The table count lists the namespace SHOW CURRENT NAMESPACE answers: with no Catalog or Namespace set the server's
  // default, which holds no table; with the studio namespace set, the three rows of SHOW TABLES less the view.
  for (const place of [
    {
      label: "spark_catalog.default, no catalog or namespace set",
      fields: {},
      connect: CONNECT,
      current: "connect-current-namespace",
      listing: ["show-views-default", "show-tables-default"],
      namespace: "spark_catalog.default",
      tableCount: 0,
    },
    {
      label: "spark_catalog.studio, set as the connection's catalog and namespace",
      fields: STUDIO_PLACE,
      connect: CONNECT_STUDIO,
      current: "connect-current-namespace-studio",
      listing: ["show-views", "show-tables"],
      namespace: "spark_catalog.studio",
      tableCount: 2,
    },
  ] as const) {
    test(`overview in ${place.label}: the version, the spark.app. start time and the table count, on the metadata session`, async () => {
      const transport = recorded("4.2.0", [...place.connect, "overview-app-conf", ...place.listing]);
      const { provider, handle, close } = await opened(transport, place.fields);
      const before = transport.served.length;
      // The clock stands 90 minutes after spark.app.startTime as overview-app-conf answers it.
      setSystemTime(new Date(APP_START_MS + 90 * 60_000));
      try {
        expect(await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext())).toStrictEqual({
          overview: {
            version: "4.2.0",
            uptime: "1.50h",
            startTime: new Date(APP_START_MS),
            maxConnections: 0,
            databaseSize: "N/A",
            tableCount: place.tableCount,
            tableCountSampledFrom: `the tables of ${place.namespace}, the connection's current namespace`,
            indexCount: 0,
          },
        });
      } finally {
        setSystemTime();
      }
      expect(transport.served.slice(before)).toStrictEqual([
        "connect-version",
        "overview-app-conf",
        place.current,
        ...place.listing,
      ]);
      await close();
    });
  }

  test("a released session answers SESSION_CLOSED and the metadata session is re-created", async () => {
    // session-closed-show-catalogs answers the first SHOW CATALOGS only: masked, the repeat on the new session is the
    // same request, and show-catalogs answers it.
    const transport = recorded(
      "4.2.0",
      [...CONNECT, "session-closed-show-catalogs", "show-catalogs", "config-catalog-keys"],
      { once: ["session-closed-show-catalogs"] },
    );
    const { provider, handle, close } = await opened(transport);
    const before = transport.served.length;
    const catalogs = await containersOf(provider, handle);
    expect(catalogs.map((container) => container.path)).toStrictEqual([["spark_catalog"], ["studio_unloaded"]]);
    // The closed session is dropped unreleased, a new one is set up with the nine pairs, and the statement runs again.
    expect(transport.served.slice(before)).toStrictEqual([
      "connect-current-namespace",
      "session-closed-show-catalogs",
      "connect-session-setup",
      "show-catalogs",
      "config-catalog-keys",
    ]);
    await close();
  });

  test("BUILT: the version refusal, the 4.2.0 version answer rewritten to 3.5.9 and 4.0.4", async () => {
    for (const old of ["3.5.9", "4.0.4"]) {
      const provider = served(withVersion(recorded("4.2.0", CONNECT), old));
      // oxlint-disable-next-line no-await-in-loop -- one open at a time.
      expect(await failureOf(provider.open(openContext()))).toStrictEqual({
        kind: "connection",
        message: SPARK_ERROR_SENTENCES.versionTooOld(old),
      });
    }
  });
});

/** A session id as the provider chooses it: a random UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** What the studio namespace holds (SPARK_SAMPLE_STATEMENTS): two tables, one view over one of them, one function. */
const STUDIO_COUNTS = { table: { count: 2 }, view: { count: 1 }, function: { count: 1 } };
/** spark.app.startTime as overview-app-conf answers it, in epoch milliseconds. */
const APP_START_MS = 1_791_889_584_013;
/** every_type's columns as DESCRIBE TABLE answers them (describe-table): the 32 SPARK_SAMPLE_STATEMENTS stores. */
const EVERY_TYPE_COLUMNS: readonly (readonly [string, string])[] = [
  ["c_boolean", "boolean"],
  ["c_tinyint", "tinyint"],
  ["c_smallint", "smallint"],
  ["c_int", "int"],
  ["c_bigint_safe", "bigint"],
  ["c_bigint_large", "bigint"],
  ["c_float", "float"],
  ["c_double", "double"],
  ["c_double_nan", "double"],
  ["c_double_inf", "double"],
  ["c_decimal", "decimal(10,2)"],
  ["c_decimal_neg", "decimal(4,2)"],
  ["c_decimal_38", "decimal(38,0)"],
  ["c_string", "string"],
  ["c_string_collated", "string collate UTF8_LCASE"],
  ["c_char", "char(5)"],
  ["c_varchar", "varchar(10)"],
  ["c_binary", "binary"],
  ["c_date", "date"],
  ["c_date_min", "date"],
  ["c_timestamp", "timestamp"],
  ["c_timestamp_ntz", "timestamp_ntz"],
  ["c_ym_interval", "interval year to month"],
  ["c_year_interval", "interval year"],
  ["c_dt_interval", "interval day to second"],
  ["c_hour_interval", "interval hour"],
  ["c_array", "array<int>"],
  ["c_map", "map<string,int>"],
  ["c_map_nested_key", "map<array<int>,string>"],
  ["c_struct", "struct<x:int,y:string>"],
  ["c_variant", "variant"],
  ["c_null_int", "int"],
];
/** wide_struct's one column, its 30 fields whole (describe-table-struct30). */
const WIDE_STRUCT_TYPE = `struct<${Array.from({ length: 30 }, (_, index) => `f${index + 1}:int`).join(",")}>`;
