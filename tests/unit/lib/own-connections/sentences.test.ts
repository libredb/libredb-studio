import { describe, expect, test } from "bun:test";
import {
  ACCESS_REVIEW_HOLD_SENTENCE,
  GOVERNANCE_HOLD_SENTENCE,
  ownConnectionsRefusal,
  ownConnectionsUnavailableSentence,
  SIGN_IN_MODE_HOLD_SENTENCE,
} from "@/lib/own-connections/sentences";

const SWITCH_OFF =
  "Agent, Plan and MCP are off for your own connections on this server. The operator who runs Studio turns them on by setting LIBREDB_AI_ON_USER_CONNECTIONS to true.";
const STORAGE_LOCAL =
  "Your connections are kept only in this browser, so the server cannot open them for Agent, Plan or MCP. The operator who runs Studio turns this on by setting STORAGE_PROVIDER to sqlite or postgres.";
const CUSTOM_CONNECTIONS_OFF =
  "This server opens only the operator's connections (ALLOW_CUSTOM_CONNECTIONS is off), so your own connections cannot be used here.";
const POLICY_UNREAD =
  "Studio could not read this server's connection policy, so it cannot tell whether Agent, Plan and MCP can use your own connections. Reload the page to read it again.";

describe("ownConnectionsUnavailableSentence", () => {
  test("names the switch, the browser-only storage and the custom connections switch in the design's words", () => {
    expect(ownConnectionsUnavailableSentence("SWITCH_OFF")).toBe(SWITCH_OFF);
    expect(ownConnectionsUnavailableSentence("STORAGE_LOCAL")).toBe(STORAGE_LOCAL);
    expect(ownConnectionsUnavailableSentence("CUSTOM_CONNECTIONS_OFF")).toBe(CUSTOM_CONNECTIONS_OFF);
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
