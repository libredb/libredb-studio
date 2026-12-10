/**
 * The record on an agent-mode session: the read-only execute's refusals before anything is sent, the read through the
 * agent's own session, dialled on the execute call's own services, and the surfaces an agent-mode session answers with
 * their reason rather than pass a device's answer, or a filled-in figure, past the withheld-node check.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  checkMetadataOnlyColumns,
  type ExecuteRequest,
  type OpenPolicy,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { createNetconfAgentClient } from "../../src/agent-client";
import { NETCONF_AGENT_FAILURE_SENTENCES } from "../../src/agent-read";
import { NETCONF_AGENT_SENTENCES } from "../../src/agent-statement";
import { NETCONF_AGENT_WITHHELD } from "../../src/agent-surface";
import { fingerprintOf } from "../../src/hostkey";
import type { OpenCall } from "../../src/open";
import { type DeviceReader, NETCONF_PROVIDER_SENTENCES, netconfProviderImpl } from "../../src/provider";
import { netconfXmlPort } from "../../src/xml";
import { FAKE_SECRET, fakeNetconfDevice, interfacesData } from "../helpers/fake-device";
import { refusingEgress } from "../helpers/egress";
import { openedReader } from "../helpers/opened-reader";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  answered,
  callContext,
  EDITOR,
  openContext,
  refusalOf,
  rejection,
} from "../helpers/served";

const BUDGET: ReadBudget = { maxRows: 10, maxBytes: 100_000 };
const READ = '{"datastore": "running", "path": "ex-if:interfaces"}';

const editorReader: DeviceReader = {
  facts: { datastores: ["running"], modules: ["ex-if"], nmda: false, capabilities: [], sessionId: "1" },
  topLevelNodes: async () => [{ module: "ex-if", name: "interfaces" }],
  children: async () => [],
  rows: async () => ({ fields: ["name"], rows: [{ name: FAKE_SECRET }], rowCount: 1, executionTime: 0 }),
  moduleText: async () => "module ex-if { }",
  sourceXml: async () => `<secret>${FAKE_SECRET}</secret>`,
  close: async () => {},
};

/** The connection's fields, its password generated per run. */
const fields = () => ({
  host: "192.0.2.7",
  user: "ro-pass",
  password: randomUUID(),
  hostKeyFingerprint: fingerprintOf(Buffer.from("the device's host key")),
});

/** A record whose agent reads run on a fake device, opened under `policy`; the calls each agent open was handed. */
async function opened(policy: OpenPolicy, data = interfacesData(2)) {
  const device = fakeNetconfDevice({ data });
  const calls: OpenCall[] = [];
  const provider = netconfProviderImpl({
    openReader: async () => openedReader(editorReader),
    openAgent: async (_connection, call) => {
      calls.push(call);
      return createNetconfAgentClient(device.session, netconfXmlPort, call.time);
    },
  });
  const { handle } = await provider.open(openContext({ connection: fields(), policy }));
  const execute = (request: Omit<ExecuteRequest, "page">, ctx = callContext()) =>
    provider.console.execute(handle, { ...request, page: { unlimited: true } }, ctx);
  return { provider, handle, device, calls, execute };
}

describe("the read-only execute", () => {
  test("refuses an estimate and an unreadable request before anything is sent", async () => {
    const { execute, device, calls } = await opened(AGENT_STATEMENTS);
    const estimate = refusalOf(
      await rejection(execute({ statement: READ, readOnly: { budget: BUDGET, mode: "estimate-plan" } })),
    );
    expect(estimate).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: NETCONF_PROVIDER_SENTENCES.noEstimate,
    });
    const withheld = refusalOf(
      await rejection(
        execute({
          statement: '{"datastore": "running", "path": "ietf-keystore:keystore"}',
          readOnly: { budget: BUDGET },
        }),
      ),
    );
    expect(withheld.kind).toBe("refused-before-send");
    expect(withheld.message).toBe(NETCONF_AGENT_SENTENCES.withheldModule("ietf-keystore"));
    expect(device.sent).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("a call with no time left sends nothing", async () => {
    const { execute, device, calls } = await opened(AGENT_STATEMENTS);
    const refusal = refusalOf(
      await rejection(
        execute({ statement: READ, readOnly: { budget: BUDGET } }, { ...callContext(), deadline: Date.now() - 1 }),
      ),
    );
    expect(refusal.kind).toBe("timeout");
    expect(device.sent).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("answers through the agent's own door, values in, withheld nodes out, and warned", async () => {
    const { execute, device } = await opened(AGENT_STATEMENTS);
    const result = await answered(await execute({ statement: READ, readOnly: { budget: BUDGET } }));
    expect(result.rows).toEqual([
      { name: "ge-0", description: "port 0", secret: "[withheld]", pw: "[withheld]" },
      { name: "ge-1", description: "port 1", secret: "[withheld]", pw: "[withheld]" },
    ]);
    expect(result.rowCount).toBe(2);
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
    expect(result.warnings).toHaveLength(4);
    expect(device.sent.at(-1)?.operation).toBe("get-config");
    expect(device.closed.count).toBe(1);
  });

  test("an agent read dials through the execute call's egress service", async () => {
    const { execute, calls } = await opened(AGENT_STATEMENTS);
    const ctx = callContext(20_000);
    await execute({ statement: READ, readOnly: { budget: BUDGET } }, ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.egress).toBe(ctx.socketEgress);
    expect(calls[0]?.time.deadline).toBe(ctx.deadline);
    expect(calls[0]?.time.signal).toBe(ctx.signal);
  });

  test("the default door dials through the call's egress service, and its refusal reaches the caller as itself", async () => {
    // The record's own opener: the agent's session goes through the driver chunk, whose dial asks the execute call's
    // egress service for the host, and the service's refusal of it is Studio's answer, passed on as the very object.
    const provider = netconfProviderImpl({ openReader: async () => openedReader(editorReader) });
    const { handle } = await provider.open(openContext({ connection: fields(), policy: AGENT_STATEMENTS }));
    const refused = new Error("Studio's egress rule refuses this address");
    const egress = refusingEgress(refused, "literal");
    const caught = await rejection(
      provider.console.execute(
        handle,
        { statement: READ, page: { unlimited: true }, readOnly: { budget: BUDGET } },
        callContext(30_000, egress),
      ),
    );
    expect(caught).toBe(refused);
    expect(egress.asked).toEqual(["192.0.2.7"]);
  });

  test("a call handed no egress service is refused by name, never as the settings", async () => {
    const provider = netconfProviderImpl({ openReader: async () => openedReader(editorReader) });
    const { handle } = await provider.open(openContext({ connection: fields(), policy: AGENT_STATEMENTS }));
    const refusal = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: READ, page: { unlimited: true }, readOnly: { budget: BUDGET } },
          callContext(30_000, null),
        ),
      ),
    );
    expect(refusal.kind).toBe("config");
    expect(refusal.message).not.toBe(NETCONF_AGENT_FAILURE_SENTENCES.settings);
    expect(refusal.message).toMatch(/egress service/);
  });
});

describe("an agent-mode session's other surfaces", () => {
  test("the console, a source and the overview answer their reason on every agent-mode profile, never the device's answer", async () => {
    for (const policy of [AGENT_STATEMENTS, AGENT_METADATA]) {
      // oxlint-disable-next-line no-await-in-loop -- one session per profile, one after the other.
      const { provider, handle, execute } = await opened(policy);
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      const query = refusalOf(await rejection(execute({ statement: READ })));
      expect(query).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: NETCONF_AGENT_WITHHELD.query,
      });
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      const source = refusalOf(
        await rejection(
          provider.objects?.source?.(handle, { path: ["running/ex-if:interfaces"], kind: "key" }, callContext()),
        ),
      );
      expect(source).toEqual({ kind: "query", message: NETCONF_AGENT_WITHHELD.source });
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
      const overview = refusalOf(
        await rejection(provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext())),
      );
      expect(overview).toEqual({ kind: "query", message: NETCONF_AGENT_WITHHELD.overview });
      // Names only, as on every session.
      // oxlint-disable-next-line no-await-in-loop -- one read at a time.
      const listed = await provider.objects?.tree?.(
        handle,
        { action: "list", container: ["running", "ex-if"], kind: "node" },
        callContext(),
      );
      expect(listed).toEqual({
        objects: [{ path: ["running", "ex-if", "interfaces"], name: "interfaces", kind: "node" }],
      });
    }
  });

  test("the editor's handle keeps every surface", async () => {
    const { provider, handle, execute } = await opened(EDITOR);
    expect((await answered(await execute({ statement: READ }))).rows).toEqual([{ name: FAKE_SECRET }]);
    const panel = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
    expect(panel !== undefined && "overview" in panel ? panel.overview.version : undefined).toBe(
      "NETCONF without NMDA",
    );
  });

  test("an agent read's answer passes the host's metadata-only check, which every read-only answer of the engine is held to", async () => {
    // Studio's host holds every read-only execute answer of an engine whose manifest states metadata-only operations to
    // one of them, column for column, and withholds the whole answer otherwise. An agent read answers the
    // device's own columns, so a stated operation would withhold every read; the manifest states none.
    const operations = manifest.engines[0]?.safeguards.metadataOnly ?? null;
    const { execute } = await opened(AGENT_STATEMENTS);
    for (const statement of [READ, '{"schema": "ex-if"}']) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time.
      const answer = await execute({ statement, readOnly: { budget: BUDGET } });
      const held =
        operations === null ? "unchecked" : checkMetadataOnlyColumns(operations as never, answer.results).kind;
      expect({ statement, admitted: held === "unchecked" || held === "read" }).toEqual({ statement, admitted: true });
      for (const result of answer.results) {
        // oxlint-disable-next-line no-await-in-loop -- one result at a time.
        await result.close();
      }
    }
  });
});
