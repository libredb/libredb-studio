/**
 * What the operator-facing documents say about etcd: the read-only control row 3.8, its note, the any-host limitation
 * and the protected Kubernetes storage set of `docs/SECURITY.md`, and the seed schema's refusal of an etcd seed with
 * `mcp: true`.
 */
import { PROGRAMME_CONTROL_IDS } from "../../../../scripts/security-check.mjs";
import { PROTECTED_KEYS, PROTECTED_PREFIXES } from "@/lib/db/providers/keyvalue/etcd/keys";
import { SeedConfigSchema } from "@/lib/seed/types";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");
const SECURITY = read("docs/SECURITY.md");
/** The table row of `text` whose first cell is exactly `cell`, or undefined. */
const rowOf = (text: string, cell: string): string | undefined =>
  text.split("\n").find((line) => line.startsWith(`| ${cell} |`));
/** The bullet of `text` that starts with `head`, up to the next top-level bullet or heading, or undefined. */
function bulletOf(text: string, head: string): string | undefined {
  const start = text.indexOf(`\n- ${head}`);
  if (start < 0) return undefined;
  const rest = text.slice(start + 1);
  const end = rest.search(/\n(- |#)/);
  return end < 0 ? rest : rest.slice(0, end);
}
const ANY_HOST = bulletOf(SECURITY, "**A `user` can connect to any host and port and run any statement.**") ?? "";

describe("SECURITY.md's etcd controls and the etcd seed schema", () => {
  test("the readers find what exists and nothing that does not", () => {
    expect(ANY_HOST.length).toBeGreaterThan(0);
    expect(bulletOf(SECURITY, "**No such limit.**")).toBeUndefined();
    // The bullet ends where the next one starts.
    expect(ANY_HOST).not.toContain("Env-mode local passwords are not hashed");
  });

  test("the seed schema refuses an etcd seed with mcp: true", () => {
    const parsed = SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        {
          id: "cluster",
          name: "Cluster",
          type: "etcd",
          host: "etcd.internal",
          user: "root",
          password: "${ETCD_ROOT_PASSWORD}",
          roles: ["*"],
          mcp: true,
        },
      ],
    });
    const message = parsed.error?.issues[0]?.message;
    expect(message).toBeDefined();
  });

  test("row 3.8 is a Partial control the checker counts, verified by the end-to-end test", () => {
    const row = rowOf(SECURITY, "3.8");
    expect(row).toBeDefined();
    expect(row?.split(" | ")[2]).toBe("Partial");
    expect(row).toContain("tests/unit/db/etcd/read-only-end-to-end.test.ts");
    expect(PROGRAMME_CONTROL_IDS).toContain("3.8");
  });

  test("its note states the precondition, and names the function and the grant that keep the mode", () => {
    const note = SECURITY.split("\n\n").find((paragraph) => paragraph.startsWith("**3.8.**"));
    expect(note).toBeDefined();
    expect(note).toContain("the mode is a boundary only on a managed seed");
    expect(note).toContain("`assertReadOnlyHonoured`");
    expect(note).toContain("`grants.readOnlyEnforced`");
    // The provider sentences that follow the pointer to the Write reach table name the noun they belong to.
    expect(note).toContain("Of the providers that keep it, etcd's names where the mode was set in every refusal");
    expect(read("src/lib/db/open-check.ts")).toContain("export function assertReadOnlyHonoured");
  });

  test.each([
    [
      "the read-only precondition",
      "An etcd connection's read-only mode (row 3.8) does not narrow this: it binds a `user` only on a managed seed and only where etcd authenticates the client with a secret only the seeds hold",
    ],
    [
      "the cancelled write",
      "An etcd write cannot be cancelled once it has been sent: the provider's cancel answers false",
    ],
    [
      "the cases the Kubernetes write protection does not recognise",
      "The etcd provider's Kubernetes write protection is by prefix, and by content only where a single-key write meets a stored Kubernetes envelope",
    ],
  ])("the any-host limitation states %s", (_label, sentence) => {
    expect(ANY_HOST).toContain(sentence);
  });

  test("SECURITY.md carries the Kubernetes storage prefix control row and its note, naming the protected set", () => {
    const row = SECURITY.split("\n").find(
      (line) => /^\| \d+\.\d+ \|/.test(line) && line.includes("Kubernetes storage prefix"),
    );
    expect(row).toBeDefined();
    const id = row?.split(" | ")[0].replace("| ", "");
    expect(row).toContain("tests/unit/db/etcd/write-policy.test.ts");
    const note = SECURITY.split("\n\n").find((paragraph) => paragraph.startsWith(`**${id}.**`));
    expect(note).toBeDefined();
    for (const prefix of PROTECTED_PREFIXES) expect(note).toContain(`\`${prefix}\``);
    for (const key of PROTECTED_KEYS) expect(note).toContain(`\`${key}\``);
  });
});
