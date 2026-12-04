import "../../../setup-dom";

import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { SafetyStrip } from "@/components/agent/SafetyStrip";
import { type AgentPosture, agentPosture } from "@/lib/agent/posture";
import { getDBConfig } from "@/lib/db-ui-config";
import type { DatabaseType } from "@/lib/types";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";

/**
 * The safety strip on a Kubernetes connection: describe "SafetyStrip renders the posture whole" > "on a cluster the
 * strip renders the cluster's own posture, naming Studio's allowlist and RBAC", moved out of the shared test
 * tests/components/agent/SafetyStrip.test.tsx with its title, describe path, inputs and assertions kept, and that file's
 * `StripCase`, `labelFor`, `postureFor` and `renderStrip` copied. The rule that the strip renders any engine's posture
 * whole stays in that file on its other titles. Kubernetes' switch ports or removes tests/unit/db/kubernetes/ and names
 * each title here in its case table.
 */

afterEach(cleanup);

interface StripCase {
  readonly mode: "planning" | "agent";
  readonly engine: DatabaseType | null;
  readonly handover: boolean;
}

const labelFor = (engine: DatabaseType | null): string => (engine === null ? "" : getDBConfig(engine).label);

const postureFor = (input: StripCase): AgentPosture =>
  agentPosture({
    catalog: bundledClientCatalog(),
    mode: input.mode,
    engine: input.engine,
    engineLabel: labelFor(input.engine),
    handover: input.handover,
  });

function renderStrip(input: StripCase) {
  return render(
    <SafetyStrip
      mode={input.mode}
      engine={input.engine}
      engineLabel={labelFor(input.engine)}
      handover={input.handover}
    />,
  );
}

describe("SafetyStrip renders the posture whole", () => {
  test("on a cluster the strip renders the cluster's own posture, naming Studio's allowlist and RBAC", () => {
    const CLUSTER: StripCase = { mode: "agent", engine: "kubernetes", handover: false };
    const { getByTestId } = renderStrip(CLUSTER);
    const expected = postureFor(CLUSTER);

    expect(getByTestId("agent-safety-strip").getAttribute("data-tone")).toBe("reads");
    expect(getByTestId("agent-safety-strip").textContent).toBe(
      `${expected.headline}${expected.qualifier}${expected.title}${expected.body}`,
    );
    expect(getByTestId("agent-safety-qualifier").textContent).toContain("Studio's request allowlist");
    expect(getByTestId("agent-safety-claim").textContent).toContain("RBAC");
    expect(getByTestId("agent-safety-claim").textContent).not.toContain("the database enforces");
  });
});
