/**
 * The MCP statement arm of the s3api language, S3's read: the describe "the s3api arm" moved whole out of the shared
 * test tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and the arm
 * and its input schema it reads. S3's line of the "the arms whose engines hold no table" title and its line of the
 * notes title left that file, whose rules over every arm stay there on the other arms and on a planted package
 * language that answers the provider's warnings. S3's switch ports or removes tests/unit/db/s3/ and names each title
 * here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { languageServer } from "@/lib/agent/languages/server";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_S3_READ_ARM = mcpStatementArm("run_s3_read");
const RunS3ReadInputSchema = RUN_S3_READ_ARM.inputSchema;

describe("the s3api arm", () => {
  const server = languageServer("s3api");

  test("takes one command, no offset and no database, and sends it as written", () => {
    expect(RUN_S3_READ_ARM.title).toBe("Run a read-only S3 metadata read");
    expect(RUN_S3_READ_ARM.argument).toBe("statement");
    expect(RUN_S3_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_S3_READ_ARM.types).toEqual(["s3"]);
    expect(RUN_S3_READ_ARM.withholdsDatabase).toBe(false);
    expect(RUN_S3_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_S3_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "sales" }, { sql: "SELECT 1" }]) {
      expect(
        RunS3ReadInputSchema.safeParse({ connection_id: "seed:s", statement: "aws s3api list-buckets", ...extra })
          .success,
      ).toBe(false);
    }
    expect(RunS3ReadInputSchema.safeParse({ connection_id: "seed:s", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_S3_READ_ARM.canonicalize("aws s3api list-buckets")).toBe(server.canonicalize("aws s3api list-buckets"));
    expect(RUN_S3_READ_ARM.canonicalize({ statement: "aws s3api list-buckets" })).toBeNull();
  });

  test.each([
    ["an object listing", "aws s3api list-objects-v2 --bucket sales"],
    ["a key listing", "aws s3 ls s3://sales/"],
    ["a count over a prefix", "aws s3 ls s3://sales/2026/ --recursive --summarize"],
    ["a --prefix", "aws s3api head-bucket --bucket sales --prefix a"],
    ["an object read", "aws s3api get-object --bucket sales --key a.csv out.csv"],
    ["a preview", "preview s3://sales/a.csv"],
    ["a write", "aws s3api put-object --bucket sales --key a.csv"],
    ["an endpoint", "aws s3api list-buckets --endpoint-url http://elsewhere"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_S3_READ_ARM.fence(line, "s3")).toBe(
      `The command was refused before it reached the server (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits each of the six reads", () => {
    for (const line of [
      "aws s3api list-buckets",
      "aws s3api head-bucket --bucket sales",
      "aws s3api get-bucket-location --bucket sales",
      "aws s3api get-bucket-versioning --bucket sales",
      "aws s3 ls s3://sales --recursive --summarize",
      "aws s3api head-object --bucket sales --key a.csv",
    ]) {
      expect(RUN_S3_READ_ARM.fence(line, "s3")).toBeNull();
    }
  });

  test("points past a cut bucket list at one bucket the request names, never at a page", () => {
    const rows = RUN_S3_READ_ARM.moreRows("aws s3api list-buckets", "s3", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(rows).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("aws s3api list-buckets", "100")} To read past the 100 rows returned, raise max_rows (at most 500), or read one bucket you name with head-bucket, since an S3 read is never paged.`,
    );
    const bytes = RUN_S3_READ_ARM.moreRows("aws s3api list-buckets", "s3", {
      maxRows: 500,
      shown: 1,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 1 of them fitted; this tool does not page with offset. Read one bucket you name with head-bucket instead of the bucket list to fit more rows, and to read past the 1 row returned, read one bucket you name with head-bucket, since an S3 read is never paged.",
    );
    expect(RUN_S3_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit, which a name, a count and a flag never are. Run the read again.",
    );
  });

  test("describes the six reads, what is withheld, the seed's separate read key and its engine", () => {
    const description = RUN_S3_READ_ARM.description;
    expect(description.startsWith("Run one read-only S3 metadata read")).toBe(true);
    expect(description).toContain("Runs on S3-compatible object storage; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain(
      "object keys, bodies, user metadata, tags, ETags, version ids, owners, ACLs, policies and the endpoint are withheld",
    );
    expect(description).toContain(
      "Every read is signed with the seed's separate read key, never the connection's own key",
    );
    expect(description).toContain(
      "a bucket or key it may not read answers in the same sentence as one that does not exist",
    );
    expect(description).toContain("inspect_schema refuses an S3 connection");
  });
});
