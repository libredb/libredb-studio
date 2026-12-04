/**
 * inspect_schema on a Kubernetes connection: describe "on a Kubernetes connection", with its docblock, moved out of the
 * shared test tests/integration/mcp/inspect-schema.test.ts with its titles, inputs, assertions and comments kept. The
 * harness is the least of that file's that the describe reads: the MCP test environment, the host core installed for the
 * file, the MCP state reset after each case and its `mcpEvents` read of the audit buffer. The rule over every engine
 * that holds no table, refused by name before anything is acquired, stays in tests/integration/mcp/
 * inspect-schema-package-engine.test.ts on a planted package engine. Kubernetes' switch ports or removes
 * tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { getServerAuditBuffer } from "@/lib/audit";
import { KubernetesProvider } from "@/lib/db/providers/platform/kubernetes/index";
import type { McpConnectionContext } from "@/lib/mcp/context";
import { InspectSchemaInputSchema, inspectSchema } from "@/lib/mcp/tools/inspect-schema";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { fakeCluster } from "../../../helpers/kubernetes-cluster";
import { kubernetesConnection } from "../../../helpers/kubernetes-connection";
import { KUBERNETES_SAMPLE_MARKERS as M } from "../../../helpers/kubernetes-markers";
import { recordingKubernetesTransport, testSeams } from "../../../helpers/kubernetes-transport";
import { fakeTextScrub, pinMcpTestEnvironment, resetMcpTestState } from "../../../helpers/mcp-fixtures";

pinMcpTestEnvironment();

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

afterEach(async () => {
  await resetMcpTestState();
});

const mcpEvents = () =>
  getServerAuditBuffer()
    .getAll()
    .filter((event) => event.type === "mcp_operation");

/**
 * Kubernetes: every kind is `config`, none a relation, so inspect_schema holds no
 * table to list there and refuses the call by name, pointing to run_kubectl_read, rather than answer an empty page. The
 * refusal is a decision taken once the connection resolves: nothing is acquired and no request reaches the cluster,
 * which holds a Secret whose name is the planted marker, so its absence is the refusal's and not an empty cluster's.
 */
describe("on a Kubernetes connection", () => {
  const REFUSAL = "Kubernetes holds no table for inspect_schema to list. Read this connection with run_kubectl_read.";

  function kubernetes() {
    const transport = recordingKubernetesTransport(
      fakeCluster({
        lists: {
          "/api/v1/namespaces": [{ name: "default" }, { name: "shop" }],
          "/api/v1/namespaces/shop/secrets": [{ name: M.secretName }],
          "/api/v1/namespaces/shop/pods": [{ name: "web-0" }],
        },
      }),
    );
    const provider = new KubernetesProvider(kubernetesConnection({ database: "shop" }), {}, testSeams(transport));
    const connection = {
      id: "seed:cluster",
      name: "cluster",
      type: "kubernetes" as const,
      seedId: "cluster",
      createdAt: new Date(),
    };
    const acquired = { calls: 0 };
    const context = {
      caller: { username: "alice", role: "admin" as const },
      resolve: async () => connection,
      textScrub: fakeTextScrub,
      acquire: async () => {
        acquired.calls += 1;
        await provider.connect();
        return provider;
      },
    } as unknown as McpConnectionContext;
    return { transport, context, acquired };
  }

  test.each([
    ["the session's namespace", {}],
    ["a named namespace, with columns and indexes", { schema: "shop", include_indexes: true }],
    ["the Secret's own name as the table", { schema: "shop", table: M.secretName }],
    ["Cluster", { schema: "Cluster" }],
  ] as const)("refuses %s by name, naming run_kubectl_read, and acquires nothing", async (_what, extra) => {
    const { transport, context, acquired } = kubernetes();
    const result = await inspectSchema(InspectSchemaInputSchema.parse({ connection_id: "seed:cluster", ...extra }), {
      context,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: REFUSAL }]);
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(M.secretName);
    expect(acquired.calls).toBe(0);
    expect(transport.requests).toEqual([]);
    expect(mcpEvents()).toEqual([
      expect.objectContaining({
        target: "mcp/decision",
        result: "failure",
        reason: "mcp_execution_failed",
        connectionName: "cluster",
      }),
    ]);
  });
});
