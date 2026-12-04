/**
 * S3's own posture: the describe "the posture on S3-compatible object storage" of the shared test
 * tests/unit/lib/agent/posture.test.ts, moved here with its titles, describe path, inputs and assertions kept, and that
 * file's `CATALOG` and `STATEMENT_BUDGETS` copied. The rule over every engine (a language pack's posture is the one
 * rendered) stays in that file, on the other engines' posture describes and its golden walk. S3's switch ports or
 * removes tests/unit/db/s3/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { agentPosture } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();
const STATEMENT_BUDGETS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

describe("the posture on S3-compatible object storage", () => {
  const posture = agentPosture({
    catalog: CATALOG,
    mode: "agent",
    engine: "s3",
    engineLabel: "S3-compatible object storage",
    handover: false,
  });

  test("names exactly what the agent reads: bucket metadata, totals and named objects, never a key or a value", () => {
    expect(posture.qualifier).toBe(
      `metadata only, ${STATEMENT_BUDGETS.maxResultRows} rows and ${STATEMENT_BUDGETS.statementTimeoutMs / 1000} s per read, over a client that holds only GET and HEAD reads of bucket metadata`,
    );
    expect(posture.body).toContain(
      "never an object key it was not given, a body, user metadata, a tag, an ETag, a version id, an owner, an ACL, a policy or the endpoint",
    );
    expect(posture.body).toContain("A bucket is counted whole and never by prefix");
    expect(posture.body).not.toMatch(/lists keys|previews|object contents are shown/);
  });

  test("names what the client sends: no key listing by prefix, delimiter or start position, and a summary that reads whole-bucket key pages it never passes on", () => {
    expect(posture.body).toContain(
      "Studio's agent client holds only those six reads, each a GET or a HEAD, so it cannot read an object, list keys by prefix, delimiter or start position, write, delete or sign a URL; a bucket's summary reads its whole-bucket key pages, which Studio totals and never passes on.",
    );
    expect(posture.body).not.toContain("cannot read or list an object");
  });
});
