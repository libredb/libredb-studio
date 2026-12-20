import { describe, expect, test } from "bun:test";
import { type AgentCredentialEngineFacts, agentCredentialRefusals } from "@/lib/db/agent-credential-rules";
import { type CredentialWarning, publishedDefaultPairWarningIn } from "@/lib/db/credential-warnings";

const neverReference = (): boolean => false;
const facts = (
  credential: AgentCredentialEngineFacts["credential"],
  connection: { fields: readonly string[]; credentialWarnings: readonly CredentialWarning[] } = {
    fields: ["host", "user", "password"],
    credentialWarnings: [],
  },
): AgentCredentialEngineFacts => ({ credential, connection: () => connection });
const PAIR = { form: "pair", supersededBy: [] } as const;
const SECRET = { form: "secret", supersededBy: [] } as const;

describe("agentCredentialRefusals", () => {
  test("no agent field, no refusal", () => {
    expect(agentCredentialRefusals({ user: "app" }, facts(PAIR), neverReference)).toEqual([]);
  });

  test("an engine that takes none refuses each present field, an empty one included", () => {
    expect(agentCredentialRefusals({ agentUser: "reader", agentPassword: "" }, facts(null), neverReference)).toEqual([
      { rule: "takes-none", field: "agentUser" },
      { rule: "takes-none", field: "agentPassword" },
    ]);
  });

  test("a secret engine refuses an agent user", () => {
    expect(agentCredentialRefusals({ agentUser: "reader", agentPassword: "s" }, facts(SECRET), neverReference)).toEqual(
      [{ rule: "secret-alone", field: "agentUser" }],
    );
  });

  test("a half pair names the missing field", () => {
    expect(agentCredentialRefusals({ agentUser: "reader" }, facts(PAIR), neverReference)).toEqual([
      { rule: "half-pair", field: "agentUser", missing: "agentPassword" },
    ]);
  });

  test("an agent credential beside a connection string is refused at the connection string", () => {
    const conn = { connectionString: "x://h", agentUser: "r", agentPassword: "p" };
    expect(agentCredentialRefusals(conn, facts(PAIR), neverReference)).toEqual([
      { rule: "beside-connection-string", field: "connectionString" },
    ]);
  });

  test("a field the engine signs in with first supersedes the agent credential", () => {
    const superseded = facts({ form: "pair", supersededBy: ["token"] });
    expect(
      agentCredentialRefusals({ token: "t", agentUser: "r", agentPassword: "p" }, superseded, neverReference),
    ).toEqual([{ rule: "superseded", field: "agentUser", superseding: "token" }]);
  });

  test("dedicated-pair refuses the connection's own user, trimmed and case-blind, and skips a reference", () => {
    const dedicated = facts({ form: "dedicated-pair", supersededBy: [] });
    const conn = { user: "App ", agentUser: "app", agentPassword: "p" };
    expect(agentCredentialRefusals(conn, dedicated, neverReference)).toEqual([
      { rule: "own-user", field: "agentUser" },
    ]);
    expect(agentCredentialRefusals(conn, dedicated, (value) => value === "app")).toEqual([]);
  });

  test("a published default pair is refused with the engine's own warning", () => {
    const entries: readonly CredentialWarning[] = [
      { kind: "pair", user: "root", password: "", message: "Signing in as root with no password is the default." },
      { kind: "pair", user: "admin", password: "admin", message: "admin/admin is the published default." },
    ];
    const credential = { user: "admin", password: "admin" };
    const warning = publishedDefaultPairWarningIn(entries, credential);
    expect(warning).toBeDefined();
    const withWarnings = facts(PAIR, { fields: ["host", "user", "password"], credentialWarnings: entries });
    expect(
      agentCredentialRefusals({ agentUser: "admin", agentPassword: "admin" }, withWarnings, neverReference),
    ).toEqual([{ rule: "published-default", field: "agentPassword", warning }]);
  });

  test("a secret beside a user the engine keeps", () => {
    expect(agentCredentialRefusals({ user: "app", agentPassword: "s" }, facts(SECRET), neverReference)).toEqual([
      { rule: "secret-beside-user", field: "agentPassword" },
    ]);
  });

  test("the engine's connection facts are read only by a rule that needs them", () => {
    let reads = 0;
    const counted: AgentCredentialEngineFacts = {
      credential: PAIR,
      connection: () => {
        reads += 1;
        return { fields: [], credentialWarnings: [] };
      },
    };
    agentCredentialRefusals({ agentUser: "reader" }, counted, neverReference);
    expect(reads).toBe(0);
  });
});
