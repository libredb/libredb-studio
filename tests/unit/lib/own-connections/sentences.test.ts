import { describe, expect, test } from "bun:test";
import {
  ACCESS_REVIEW_HOLD_SENTENCE,
  agentFieldLabel,
  GOVERNANCE_HOLD_SENTENCE,
  MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownAgentCredentialSentence,
  OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownAgentFieldNotTextSentence,
  ownConnectionsRefusal,
  ownConnectionsUnavailableSentence,
  ownEngineLimitSentences,
  ownMcpCredentialRequiredSentence,
  ownMcpAdministratorFileAccessSentence,
  ownMcpFileAccessSentence,
  ownMcpNotOfferedSentence,
  ownMcpTooLargeSentence,
  ownNoAgentCredentialSentence,
  ownReadRootsSentence,
  ownSecretUnreadableSentence,
  SEED_CONNECTION_AI_ACCESS_SENTENCE,
  SIGN_IN_MODE_HOLD_SENTENCE,
} from "@/lib/own-connections/sentences";

const SWITCH_OFF =
  "Agent, Plan and MCP are off for your own connections on this server. An administrator turns them on with LIBREDB_AI_ON_USER_CONNECTIONS.";
const STORAGE_LOCAL =
  "Your connections are kept only in this browser, so the server cannot open them for Agent, Plan or MCP. The operator who runs Studio turns this on by setting STORAGE_PROVIDER to sqlite, libredb or postgres.";
const CUSTOM_CONNECTIONS_OFF =
  "This server opens only the operator's connections (ALLOW_CUSTOM_CONNECTIONS is off), so your own connections cannot be used here.";
const SETTINGS_UNKNOWN =
  "Studio cannot use its stored settings, so it does not know whether Agent, Plan and MCP may use your own connections, and keeps them off. An administrator can see why on Admin, Settings.";
const POLICY_UNREAD =
  "Studio could not read this server's connection policy, so it cannot tell whether Agent, Plan and MCP can use your own connections. Reload the page to read it again.";

describe("ownConnectionsUnavailableSentence", () => {
  test("names the switch, the browser-only storage and the custom connections switch in the design's words", () => {
    expect(ownConnectionsUnavailableSentence("SWITCH_OFF")).toBe(SWITCH_OFF);
    expect(ownConnectionsUnavailableSentence("STORAGE_LOCAL")).toBe(STORAGE_LOCAL);
    expect(ownConnectionsUnavailableSentence("CUSTOM_CONNECTIONS_OFF")).toBe(CUSTOM_CONNECTIONS_OFF);
  });

  test("says that the switch is not known, and not that it is off", () => {
    expect(ownConnectionsUnavailableSentence("SETTINGS_UNKNOWN")).toBe(SETTINGS_UNKNOWN);
  });

  test("names a policy the browser could not read", () => {
    expect(ownConnectionsUnavailableSentence("POLICY_UNREAD")).toBe(POLICY_UNREAD);
  });

  test("says each hold in the agent's words, with a full stop", () => {
    expect(ownConnectionsUnavailableSentence("GOVERNANCE_HOLD")).toBe(`${GOVERNANCE_HOLD_SENTENCE}.`);
    expect(ownConnectionsUnavailableSentence("ACCESS_REVIEW_HOLD")).toBe(`${ACCESS_REVIEW_HOLD_SENTENCE}.`);
    expect(ownConnectionsUnavailableSentence("SIGN_IN_MODE_HOLD")).toBe(`${SIGN_IN_MODE_HOLD_SENTENCE}.`);
  });

  test("the hold constants are the agent's sentences", () => {
    expect(GOVERNANCE_HOLD_SENTENCE).toBe(
      "GOVERNANCE_SOURCE is set: this version of Studio does not run the agent under governance, so this server runs no agent whatever else is configured",
    );
    expect(ACCESS_REVIEW_HOLD_SENTENCE).toBe(
      "KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run the agent under the Kubernetes access review, so this server runs no agent whatever else is configured",
    );
    expect(SIGN_IN_MODE_HOLD_SENTENCE).toBe(
      "NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run the agent with OpenShift sign-in, so this server runs no agent whatever else is configured",
    );
  });
});

describe("ownConnectionsRefusal", () => {
  test("joins the sentences of the unmet conditions by one space, in the order given", () => {
    expect(ownConnectionsRefusal(["STORAGE_LOCAL", "SWITCH_OFF"])).toBe(`${STORAGE_LOCAL} ${SWITCH_OFF}`);
  });
});

describe("ownSecretUnreadableSentence", () => {
  test("names one field, and tells its owner to enter it again", () => {
    expect(ownSecretUnreadableSentence(["password"])).toBe(
      "The server could not open the saved password of this connection, so it does not open the connection without it. Enter password again in the connection dialog and save.",
    );
  });

  test("names several fields in one list", () => {
    expect(ownSecretUnreadableSentence(["password", "agentPassword", "sshTunnel.password"])).toBe(
      "The server could not open the saved password, agentPassword and sshTunnel.password of this connection, so it does not open the connection without them. Enter password, agentPassword and sshTunnel.password again in the connection dialog and save.",
    );
  });
});

describe("agentFieldLabel", () => {
  test.each([
    ["agentUser", null, "Agent user"],
    ["agentUser", "pair", "Agent user"],
    ["agentUser", "secret", "Agent user"],
    ["agentPassword", null, "Agent password"],
    ["agentPassword", "pair", "Agent password"],
    ["agentPassword", "dedicated-pair", "Agent password"],
    ["agentPassword", "secret", "Agent secret"],
  ] as const)("labels %s under the form %p as %p", (field, form, label) => {
    expect(agentFieldLabel(field, form)).toBe(label);
  });
});

describe("ownAgentCredentialSentence", () => {
  const sentence = (refusal: Parameters<typeof ownAgentCredentialSentence>[0]) =>
    ownAgentCredentialSentence(refusal, "Acme", ["host", "port", "user"], "pair");
  const secretSentence = (refusal: Parameters<typeof ownAgentCredentialSentence>[0]) =>
    ownAgentCredentialSentence(refusal, "Acme", ["host", "port", "user"], "secret");

  test.each([
    [
      { rule: "secret-alone", field: "agentUser" },
      "An agent credential on Acme is a secret alone. Clear Agent user in this connection's AI access.",
    ],
    [
      { rule: "secret-beside-user", field: "agentPassword" },
      "Acme signs in with this connection's user beside the agent's secret, which has no read-only form. Remove the user from this connection, or clear Agent secret in this connection's AI access.",
    ],
  ] as const)(
    "words %o on an engine whose agent credential is a secret, naming the Agent secret box",
    (refusal, expected) => {
      expect(secretSentence(refusal)).toBe(expected);
    },
  );

  test("names agentPassword Agent password on an engine that takes no agent credential", () => {
    expect(ownAgentCredentialSentence({ rule: "takes-none", field: "agentPassword" }, "Acme", [], null)).toBe(
      "Acme takes no agent credential, so Agent, Plan and MCP cannot run under one. Clear Agent password in this connection's AI access.",
    );
  });

  test.each([
    [
      { rule: "takes-none", field: "agentPassword" },
      "Acme takes no agent credential, so Agent, Plan and MCP cannot run under one. Clear Agent password in this connection's AI access.",
    ],
    [
      { rule: "half-pair", field: "agentPassword", missing: "agentUser" },
      "An agent credential on Acme is a user and a password together. Set both in this connection's AI access, or clear Agent password.",
    ],
    [
      { rule: "beside-connection-string", field: "connectionString" },
      "An agent credential is not used beside a connection string on Acme. Enter this connection in its separate fields (host, port, user), or clear the agent credential in this connection's AI access.",
    ],
    [
      { rule: "superseded", field: "agentUser", superseding: "token" },
      "This connection sets token, which Acme signs in with in preference to a user and a password, so Agent, Plan and MCP would run under the connection's own credential. Remove token, or clear the agent credential in this connection's AI access.",
    ],
    [
      { rule: "own-user", field: "agentUser" },
      "Agent user names this connection's own user, and Acme takes only an agent user of its own. Name a dedicated agent user in this connection's AI access.",
    ],
    [
      { rule: "published-default", field: "agentPassword", warning: "This is the image's published default pair." },
      "This is the image's published default pair. An agent credential exists to narrow what Agent, Plan and MCP can do, and a published default narrows nothing. Give the agent a credential of its own in this connection's AI access.",
    ],
  ] as const)("words %o for the owner", (refusal, expected) => {
    expect(sentence(refusal)).toBe(expected);
  });
});

describe("the MCP sentences of a user's own connections", () => {
  test("the settings page says where the tick is, in the plan's words", () => {
    expect(MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE).toBe(
      "Your own connections: tick Expose to MCP clients in a connection's AI access panel, and your tokens list it beside the connections above.",
    );
  });

  test("an engine offered to no MCP client tells its owner to untick the connection", () => {
    expect(ownMcpNotOfferedSentence("Acme")).toBe(
      "LibreDB Studio does not offer Acme to MCP clients, so your tokens cannot read this connection. Untick Expose to MCP clients in this connection's AI access.",
    );
  });

  test("an engine read only under an agent credential tells its owner to set one or untick", () => {
    expect(ownMcpCredentialRequiredSentence("Acme")).toBe(
      "MCP reads Acme only under a read-only agent credential of the connection's own, and this connection has none. Set an agent credential in this connection's AI access, or untick Expose to MCP clients.",
    );
  });

  test("an engine read only beneath read roots names the operator's seed connection", () => {
    expect(ownReadRootsSentence("Acme")).toBe(
      "Acme is read by Agent, Plan and MCP only beneath read roots an operator declares on a seed connection, so they cannot read a connection of your own on it.",
    );
  });

  test("an engine that opens only with full file access names the admin and tells its owner to untick", () => {
    expect(ownMcpFileAccessSentence("Acme")).toBe(
      "Acme opens only with full file access, which Studio grants an admin alone, so your tokens cannot read this connection. Untick Expose to MCP clients in this connection's AI access.",
    );
  });

  test("where the server's setting denies an administrator, the sentence names it", () => {
    expect(ownMcpAdministratorFileAccessSentence("Acme")).toContain("LIBREDB_ADMIN_FILE_ACCESS=full");
  });
});

describe("ownAgentFieldNotTextSentence", () => {
  test("names the field by its AI access label and tells its owner to enter it again or clear it", () => {
    expect(ownAgentFieldNotTextSentence("agentUser", "pair")).toBe(
      "The saved Agent user of this connection is not text, so Studio cannot read it. Enter Agent user again in this connection's AI access and save, or clear it.",
    );
    expect(ownAgentFieldNotTextSentence("agentPassword", "pair")).toBe(
      "The saved Agent password of this connection is not text, so Studio cannot read it. Enter Agent password again in this connection's AI access and save, or clear it.",
    );
  });
});

describe("ownAgentFieldNotTextSentence on an engine whose agent credential is a secret alone", () => {
  test("names the password field Agent secret, as the AI access panel labels it there", () => {
    expect(ownAgentFieldNotTextSentence("agentPassword", "secret")).toBe(
      "The saved Agent secret of this connection is not text, so Studio cannot read it. Enter Agent secret again in this connection's AI access and save, or clear it.",
    );
  });
});

describe("ownMcpTooLargeSentence", () => {
  test("names the connection and tells its owner what to shorten, or to untick it", () => {
    expect(ownMcpTooLargeSentence("own:c1")).toBe(
      "The connection own:c1 cannot be listed within the 32 KiB result limit on its own. Shorten its name, environment or database in the connection dialog, or untick Expose to MCP clients in its AI access.",
    );
  });
});

describe("the connection dialog's AI access panel", () => {
  test("says what this server allows for a user's own connections, claiming no read of this one", () => {
    expect(OWN_CONNECTIONS_AVAILABLE_SENTENCE).toBe(
      "This server lets Agent, Plan and MCP use your own connections, as far as each connection's engine allows. Tick Expose to MCP clients to offer this connection to your MCP tokens.",
    );
  });

  test("says a connection from the seed file has its AI access set there", () => {
    expect(SEED_CONNECTION_AI_ACCESS_SENTENCE).toBe(
      "This connection comes from the operator's seed file, so its AI access is set there.",
    );
  });

  test("says an engine that takes no agent credential reads under the connection's own login, claiming no read", () => {
    expect(ownNoAgentCredentialSentence("Acme")).toBe(
      "Acme takes no agent credential: any read of this connection runs under its own login, where Acme accepts that login as read-only.",
    );
  });

  test("names each limit of an engine, in the order no agent read, read roots, not offered to MCP", () => {
    expect(
      ownEngineLimitSentences("Acme", { agentExecution: false, readRootsRequired: true, exposable: false }),
    ).toEqual([
      "Studio runs no Agent or Plan read on Acme, so Agent and Plan cannot read this connection.",
      ownReadRootsSentence("Acme"),
      "LibreDB Studio does not offer Acme to MCP clients, so Expose to MCP clients lets no token read this connection.",
    ]);
  });

  test("names none for an engine with no limit", () => {
    expect(
      ownEngineLimitSentences("Acme", { agentExecution: true, readRootsRequired: false, exposable: true }),
    ).toEqual([]);
  });
});
