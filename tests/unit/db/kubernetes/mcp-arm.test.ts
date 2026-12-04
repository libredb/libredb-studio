/**
 * The MCP statement arm of the kubectl language, Kubernetes' read: the describe "the kubectl arm" moved whole out of the
 * shared test tests/unit/mcp/statement-arms.test.ts, with its title, its tests' titles, inputs and assertions kept, and
 * the arm and its input schema it reads; Kubernetes' line of that file's describe "the arms whose engines hold no table"
 * > "kubectl declares it, SQL, MongoDB, libredbkv and Cypher do not", split out under the same describe path as
 * "kubectl declares it" (the shared half is "SQL, MongoDB, libredbkv and Cypher do not declare it", and a planted package
 * arm holds the true side there); and describe "the tool descriptions" > "run_kubectl_read names Kubernetes, the one
 * engine its handler gates on, and says what it masks", moved out of the shared test tests/unit/mcp/descriptions.test.ts
 * with its title, describe path and assertions kept. The rules over every arm and every description stay in those files
 * on the other arms. Kubernetes' switch ports or removes tests/unit/db/kubernetes/ and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { RowBudgetRefusal } from "@/lib/db/errors";
import { languageServer } from "@/lib/agent/languages/server";
import { classifyReadQueryFailure } from "@/lib/mcp/tools/read-query-limits";
import { mcpStatementArm } from "@/lib/mcp/tools/statement-arms";

const RUN_KUBECTL_READ_ARM = mcpStatementArm("run_kubectl_read");
const RunKubectlReadInputSchema = RUN_KUBECTL_READ_ARM.inputSchema;

describe("the kubectl arm", () => {
  const server = languageServer("kubectl");

  test("takes one statement line, no offset and no database, and sends it as written", () => {
    expect(RUN_KUBECTL_READ_ARM.title).toBe("Run a read-only kubectl read");
    expect(RUN_KUBECTL_READ_ARM.argument).toBe("statement");
    expect(RUN_KUBECTL_READ_ARM.paging).toBe("none");
    expect<readonly string[]>(RUN_KUBECTL_READ_ARM.types).toEqual(["kubernetes"]);
    expect(RUN_KUBECTL_READ_ARM.inputSchema.shape).not.toHaveProperty("offset");
    expect(RUN_KUBECTL_READ_ARM.inputSchema.shape).not.toHaveProperty("database");
    for (const extra of [{ offset: 5 }, { database: "shop" }, { sql: "SELECT 1" }]) {
      expect(
        RunKubectlReadInputSchema.safeParse({ connection_id: "seed:k", statement: "get pods", ...extra }).success,
      ).toBe(false);
    }
    expect(RunKubectlReadInputSchema.safeParse({ connection_id: "seed:k", statement: "" }).success).toBe(false);
  });

  test("reads its argument with the agent's canonicalize", () => {
    expect(RUN_KUBECTL_READ_ARM.canonicalize("get pods -n shop")).toBe(server.canonicalize("get pods -n shop"));
    expect(RUN_KUBECTL_READ_ARM.canonicalize({ statement: "get pods" })).toBeNull();
  });

  test.each([
    ["exec", "exec web -- sh"],
    ["a write", "delete pod web -n shop"],
    ["the paging line", "get pods -n shop\n# libredb:page offset=0 limit=10"],
  ])("fences %s with the agent's admission and quotes its sentence", (_what, line) => {
    const refusal = server.admit?.(line);
    expect(refusal).not.toBeNull();
    expect(RUN_KUBECTL_READ_ARM.fence(line, "kubernetes")).toBe(
      `The statement was refused before it reached the cluster (${refusal?.code}). ${refusal?.message}`,
    );
  });

  test("admits a read", () => {
    expect(RUN_KUBECTL_READ_ARM.fence("get pods -n shop", "kubernetes")).toBeNull();
    expect(RUN_KUBECTL_READ_ARM.fence("kubectl get secrets -n shop", "kubernetes")).toBeNull();
  });

  test("answers a row refusal with the command's own row-cap advice", () => {
    const rows = classifyReadQueryFailure(
      new RowBudgetRefusal("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed"),
      1,
      2,
      RUN_KUBECTL_READ_ARM.tooLarge("get pods -A", "kubernetes"),
    );
    expect(rows).toEqual({
      kind: "too-large",
      text: `The result has more than 1000 rows, the most this server reads for one call. ${server.rowCapAdvice("get pods -A", "1000")}`,
    });
  });

  test("a cut at one row names one pod and one row", () => {
    expect(RUN_KUBECTL_READ_ARM.moreRows("top pods -A", "kubernetes", { maxRows: 1, shown: 1, cut: "max_rows" })).toBe(
      "More rows exist than this result holds, and this tool does not page with offset. Ask for at most 1 pod: name a namespace with -n, or narrow with -l, and run it again. To read past the 1 row returned, split the read into narrower ones, since a kubectl read is never paged.",
    );
  });

  test("names neither a MongoDB stage nor a SQL clause where more rows exist, and says a kubectl read is not paged", () => {
    const hint = RUN_KUBECTL_READ_ARM.moreRows("get pods -A", "kubernetes", {
      maxRows: 100,
      shown: 100,
      cut: "max_rows",
    });
    expect(hint).toBe(
      `More rows exist than this result holds, and this tool does not page with offset. ${server.rowCapAdvice("get pods -A", "100")} To read past the 100 rows returned, split the read into narrower ones, since a kubectl read is never paged.`,
    );
    const bytes = RUN_KUBECTL_READ_ARM.moreRows("get pods -A -o yaml", "kubernetes", {
      maxRows: 100,
      shown: 4,
      cut: "result_bytes",
    });
    expect(bytes).toBe(
      "More rows exist than the 32 KiB result limit holds, and 4 of them fitted; this tool does not page with offset. Read fewer fields, without -o wide, -o yaml or -o json, to fit more rows, and to read past the 4 rows returned, split the read into narrower ones, since a kubectl read is never paged.",
    );
    for (const text of [hint, bytes, RUN_KUBECTL_READ_ARM.rowOverCap]) {
      expect(text).not.toContain("$skip");
      expect(text).not.toContain("LIMIT");
    }
    expect(RUN_KUBECTL_READ_ARM.rowOverCap).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read it in a shorter form, without -o yaml or -o json, and run it again.",
    );
  });

  test("describes the commands it takes, the refusals, the masking and its engine", () => {
    const description = RUN_KUBECTL_READ_ARM.description;
    expect(description.startsWith("Run one read-only kubectl read")).toBe(true);
    expect(description).toContain("Runs on Kubernetes; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("exec");
    expect(description).toContain("<redacted>");
  });
});

describe("the arms whose engines hold no table", () => {
  test("kubectl declares it", () => {
    expect(RUN_KUBECTL_READ_ARM.holdsNoTables).toBe(true);
  });
});

describe("the tool descriptions", () => {
  test("run_kubectl_read names Kubernetes, the one engine its handler gates on, and says what it masks", () => {
    expect(RUN_KUBECTL_READ_ARM.description).toContain("Runs on Kubernetes; other engines refuse it.");
    expect(RUN_KUBECTL_READ_ARM.description).toContain("a Secret's name in every field defined to hold one");
    expect(RUN_KUBECTL_READ_ARM.description).not.toContain("wherever it appears");
    expect(RUN_KUBECTL_READ_ARM.description).toContain(
      "Free-text status, event and log messages are not masked, so a Secret's name or a value an application printed can reach you there.",
    );
    expect(RUN_KUBECTL_READ_ARM.description).toContain("this tool takes no offset");
  });
});
