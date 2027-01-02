/**
 * The connections Admin, Engines names of the operator's sources and the two discoveries, and the sources it says could
 * not be read (src/lib/seed/seed-engines.ts). Over real files it is held by tests/integration/engines-page-route.test.ts.
 */
import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { logger } from "@/lib/logger";
import * as realCapRover from "@/lib/seed/discovery-loader";
import * as realKubernetes from "@/lib/seed/kubernetes-discovery-loader";
import * as realOperator from "@/lib/seed/operator-loader";

const connection = (id: string, type = "left") => ({ id, name: `Name of ${id}`, type, host: "db.internal" });
/** What each source answers; a test replaces a member. */
const answers = {
  operator: async (): Promise<unknown> => ({ entries: [], unavailable: [], declaredIds: new Set<string>() }),
  caprover: [] as unknown[],
  kubernetes: [] as unknown[],
  caproverStatus: null as { state: string } | null,
  kubernetesStatus: null as { state: string } | null,
};
mock.module("@/lib/seed/operator-loader", () => ({ ...realOperator, loadOperatorSources: () => answers.operator() }));
mock.module("@/lib/seed/discovery-loader", () => ({
  ...realCapRover,
  getDiscoveredConnections: async () => answers.caprover,
  getDiscoveryStatus: async () => answers.caproverStatus,
}));
mock.module("@/lib/seed/kubernetes-discovery-loader", () => ({
  ...realKubernetes,
  getKubernetesDiscoveredConnections: async () => answers.kubernetes,
  getKubernetesDiscoveryStatus: async () => answers.kubernetesStatus,
}));
const { seedEngines } = await import("@/lib/seed/seed-engines");

beforeEach(() => {
  answers.operator = async () => ({ entries: [], unavailable: [], declaredIds: new Set() });
  answers.caprover = [];
  answers.kubernetes = [];
  answers.caproverStatus = null;
  answers.kubernetesStatus = null;
});

describe("the connections", () => {
  test("are those of every source by id, name and engine alone, one whose engine is not here among them", async () => {
    answers.operator = async () => ({
      entries: [{ connection: connection("shared") }],
      unavailable: [{ entry: connection("gone", "gone") }],
      declaredIds: new Set(["shared", "gone"]),
    });
    answers.caprover = [connection("app")];
    answers.kubernetes = [{ connection: connection("pod"), access: {} }];
    expect(await seedEngines()).toEqual({
      engines: [
        { id: "shared", name: "Name of shared", type: "left" },
        { id: "gone", name: "Name of gone", type: "gone" },
        { id: "app", name: "Name of app", type: "left" },
        { id: "pod", name: "Name of pod", type: "left" },
      ],
      unreadable: [],
    });
  });

  test("leave out a discovered one whose id the operator declares, which is not listed either", async () => {
    answers.operator = async () => ({
      entries: [],
      unavailable: [],
      // One that was declared and skipped keeps its id too.
      declaredIds: new Set(["app", "pod"]),
    });
    answers.caprover = [connection("app"), connection("other-app")];
    answers.kubernetes = [{ connection: connection("pod") }, { connection: connection("other-pod") }];
    expect((await seedEngines()).engines.map(({ id }) => id)).toEqual(["other-app", "other-pod"]);
  });
});

describe("the sources that could not be read", () => {
  test("are none where nothing is set up, and where every export is fresh", async () => {
    expect((await seedEngines()).unreadable).toEqual([]);
    answers.caproverStatus = { state: "ok" };
    answers.kubernetesStatus = { state: "ok" };
    expect((await seedEngines()).unreadable).toEqual([]);
  });

  // Without an export yet nobody can say that there is no connection.
  test.each(["error", "stale", "waiting"])("are the two discoveries while their export is %s", async (state) => {
    answers.caproverStatus = { state };
    answers.kubernetesStatus = { state: "ok" };
    expect((await seedEngines()).unreadable).toEqual(["caprover-discovery"]);
    answers.caproverStatus = { state: "ok" };
    answers.kubernetesStatus = { state };
    expect((await seedEngines()).unreadable).toEqual(["kubernetes-discovery"]);
  });

  test("are the operator's where one of them fails, which is logged, and what discovery found stays", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const failure = new Error("broken");
    answers.operator = async () => {
      throw failure;
    };
    answers.caprover = [connection("app")];
    expect(await seedEngines()).toEqual({
      engines: [{ id: "app", name: "Name of app", type: "left" }],
      unreadable: ["seeds"],
    });
    expect(error.mock.calls).toEqual([
      ["The operator's connections could not be read", failure, { route: "seed/engines" }],
    ]);
    error.mockRestore();
  });
});
