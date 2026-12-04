/**
 * etcd's own posture: the describe "the posture on etcd" of the shared test tests/unit/lib/agent/posture.test.ts, moved
 * here with its title, describe path, inputs and assertions kept, and that file's `CATALOG` copied. The rule over every
 * engine (a language pack's posture is the one rendered) stays in that file, on the other engines' posture describes
 * and its golden walk. etcd's switch removes tests/unit/db/etcd/ whole and names the title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { agentPosture } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();

describe("the posture on etcd", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "etcd",
    engineLabel: "etcd",
    handover: false,
  });

  test("names the READ-range condition, and never offers a count of every key the server refuses", () => {
    // The proof refuses a READ range on every key or under a Kubernetes storage prefix, so no admitted user reads
    // every key: the count of every key may not be claimed as a read the agent runs.
    expect(posture.body).toContain(
      "holds READ permissions only, on no range that holds every key or a key under a Kubernetes storage prefix such as /registry/",
    );
    expect(posture.body).not.toContain("the count of every key and,");
    expect(posture.body).toContain("the count of every key is refused by the server");
  });
});
