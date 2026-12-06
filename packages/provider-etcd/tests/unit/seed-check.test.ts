/**
 * etcd's seed check, `etcdSeedCheck`, at the function table's slot `/connection/connectionString/seedCheck`: Studio
 * calls it once per etcd entry of a seed file at each load, handed the SDK's `SeedCheckEntry`, and refuses the entry at
 * each field it answers.
 *
 * The titles of "an etcd seed opted into MCP" are Studio's legacy seed schema titles for etcd (its
 * tests/unit/seed/types.test.ts at b81f9b324), each seed entry written here as Studio hands it to a package's check
 * (`seedCheckEntry` of src/lib/seed/types.ts at that commit): a member written as a credential reference is unjudged and
 * its text never handed, a secret-class member (the password and the agent password) is named among the non-blank
 * secrets and its value never handed, and every other member the entry writes is handed as the file writes it. Studio
 * prefixes each refusal with the connection's id and the field, so the check answers the field and the sentence alone.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type SeedCheckEntry } from "@libredb/provider-sdk/calls";
import { ETCD_MCP_ROOT_REFUSAL, etcdSeedCheck } from "../../src/seed-check";

const SLOT = "/connection/connectionString/seedCheck";

/** The members of the legacy titles' base entry, as Studio hands them. */
const ETCD = { host: "etcd.internal" };

/** A seed entry as Studio hands it: the judged members, the unjudged names and the non-blank secrets' names. */
function entry(
  fields: Readonly<Record<string, unknown>>,
  unjudged: readonly string[] = [],
  nonBlankSecrets: readonly string[] = [],
): SeedCheckEntry {
  return { fields: { ...ETCD, ...fields }, unjudged, nonBlankSecrets };
}

/** The check's refusals, after the SDK's answer check has read them as Studio's host does. */
function refusals(handed: SeedCheckEntry): readonly { readonly field: string; readonly sentence: string }[] {
  const answer = etcdSeedCheck(handed);
  const held = checkFunctionAnswer(SLOT, answer, [handed]);
  if (held.kind !== "read") throw new Error(`The SDK refuses the seed check's answer: ${held.refusal}`);
  return answer;
}

describe("an etcd seed opted into MCP", () => {
  test("parses one with mcp: true and a user of its own, which the server proves reads only when it opens", () => {
    expect(refusals(entry({ user: "agent_reader", mcp: true }, ["password"], ["password"]))).toEqual([]);
  });

  test("refuses one with mcp: true that signs in as root, naming the field and why", () => {
    expect(refusals(entry({ user: "root", mcp: true }, ["password"], ["password"]))).toEqual([
      { field: "user", sentence: ETCD_MCP_ROOT_REFUSAL },
    ]);
  });

  test("leaves root, and a user written as a reference, to the editor and to the check at open", () => {
    expect(refusals(entry({ user: "root" }, ["password"], ["password"]))).toEqual([]);
    expect(refusals(entry({ user: "root", mcp: false }, ["password"], ["password"]))).toEqual([]);
    expect(refusals(entry({ mcp: true }, ["user", "password"], ["password"]))).toEqual([]);
  });

  test("parses one that says nothing of mcp", () => {
    expect(refusals(entry({}))).toEqual([]);
  });

  test("judges the agent user MCP signs in as, so root as the seed's user beside an agent user of its own loads", () => {
    const owner = { user: "root", mcp: true };
    expect(
      refusals(
        entry({ ...owner, agentUser: "agent_reader" }, ["password", "agentPassword"], ["password", "agentPassword"]),
      ),
    ).toEqual([]);
    // A reference agent user is unknown at load, and the proof refuses root when the connection opens.
    expect(refusals(entry(owner, ["password", "agentUser", "agentPassword"], ["password", "agentPassword"]))).toEqual(
      [],
    );
  });

  test("judges the seed's user when the agent user is empty, so root as that user is refused at user", () => {
    expect(refusals(entry({ user: "root", mcp: true, agentUser: "" }, ["password"], ["password"]))).toEqual([
      { field: "user", sentence: ETCD_MCP_ROOT_REFUSAL },
    ]);
  });

  test("refuses root as the agent user, at agentUser", () => {
    expect(
      refusals(entry({ user: "owner", mcp: true, agentUser: "root" }, ["agentPassword"], ["agentPassword"])),
    ).toEqual([{ field: "agentUser", sentence: ETCD_MCP_ROOT_REFUSAL }]);
  });
});

describe("the seed check's bounds", () => {
  test("a principal Studio has not resolved is never refused", () => {
    // The user unjudged with no agent user, and the agent user unjudged beside root as the user: the principal is
    // the server's to answer when the connection opens.
    expect(refusals(entry({ mcp: true }, ["user"]))).toEqual([]);
    expect(refusals(entry({ user: "root", mcp: true }, ["agentUser"]))).toEqual([]);
    // Root judged beside an agent user that is unjudged is the agent user's to answer, never the user's.
    expect(refusals(entry({ user: "root", mcp: true }, ["agentUser", "agentPassword"], ["agentPassword"]))).toEqual([]);
    // An mcp Studio has not resolved is not true, so nothing is judged.
    expect(refusals(entry({ user: "root" }, ["mcp"]))).toEqual([]);
    // etcd user names are case-sensitive: only root itself is etcd's all-permitting user.
    expect(refusals(entry({ user: "Root", mcp: true }))).toEqual([]);
    expect(refusals(entry({ user: " root", mcp: true }))).toEqual([]);
  });

  test("the refusal passes the SDK's seed answer check and quotes no value of the entry", () => {
    const user = `root`;
    const host = `etcd-${crypto.randomUUID()}.internal`;
    const answer = refusals({ fields: { host, user, mcp: true }, unjudged: [], nonBlankSecrets: ["password"] });
    expect(answer).toHaveLength(1);
    const [refusal] = answer;
    expect(refusal?.sentence).not.toContain(host);
    expect(refusal?.sentence).not.toContain(`"${user}"`);
    expect(refusal?.sentence).toBe(ETCD_MCP_ROOT_REFUSAL);
    expect(ETCD_MCP_ROOT_REFUSAL).toStartWith("an etcd seed with mcp: true is read by MCP clients");
  });
});
