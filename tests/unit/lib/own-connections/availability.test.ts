import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetCustomConnectionsWarning } from "@/lib/config/custom-connections";
import { resetUserConnectionsAiWarning } from "@/lib/config/user-connections-ai";
import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import type { OwnConnectionsUnmet } from "@/lib/own-connections/vocabulary";

const VARIABLES = [
  "STORAGE_PROVIDER",
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "ALLOW_CUSTOM_CONNECTIONS",
] as const;

const original = new Map(VARIABLES.map((name) => [name, process.env[name]]));

/** Every variable cleared, then the available set-up: server storage, the switch on, local sign-in, nothing held. */
function available(): void {
  for (const name of VARIABLES) delete process.env[name];
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
}

function setEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

beforeEach(() => {
  available();
  resetCustomConnectionsWarning();
  resetUserConnectionsAiWarning();
});

afterEach(() => {
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

// One row per code, each on top of the available set-up.
const ALONE_ROWS: [OwnConnectionsUnmet, Record<string, string | undefined>][] = [
  // Custom connections are off under governance, and not listed: the governance hold names the cause.
  ["GOVERNANCE_HOLD", { GOVERNANCE_SOURCE: "postgres", NEXT_PUBLIC_AUTH_PROVIDER: "oidc" }],
  ["ACCESS_REVIEW_HOLD", { KUBERNETES_ACCESS_REVIEW: "on" }],
  ["SIGN_IN_MODE_HOLD", { NEXT_PUBLIC_AUTH_PROVIDER: "openshift", KUBERNETES_ACCESS_REVIEW: undefined }],
  ["CUSTOM_CONNECTIONS_OFF", { ALLOW_CUSTOM_CONNECTIONS: "false" }],
  ["STORAGE_LOCAL", { STORAGE_PROVIDER: undefined }],
  ["SWITCH_OFF", { LIBREDB_AI_ON_USER_CONNECTIONS: undefined }],
];

describe("ownConnectionsAvailability", () => {
  test("available with server storage, the switch on and nothing held", () => {
    expect(ownConnectionsAvailability()).toEqual({ available: true, unmet: [] });
  });

  test.each(ALONE_ROWS)("%s alone", (code, env) => {
    setEnv(env);
    expect(ownConnectionsAvailability()).toEqual({ available: false, unmet: [code] });
  });

  test("every unmet condition is listed, in order", () => {
    setEnv({
      STORAGE_PROVIDER: undefined,
      ALLOW_CUSTOM_CONNECTIONS: "false",
      KUBERNETES_ACCESS_REVIEW: "on",
      LIBREDB_AI_ON_USER_CONNECTIONS: undefined,
    });
    expect(ownConnectionsAvailability().unmet).toEqual([
      "ACCESS_REVIEW_HOLD",
      "CUSTOM_CONNECTIONS_OFF",
      "STORAGE_LOCAL",
      "SWITCH_OFF",
    ]);
  });

  test("governance names its own hold and not custom connections", () => {
    setEnv({ GOVERNANCE_SOURCE: "postgres", ALLOW_CUSTOM_CONNECTIONS: "false" });
    expect(ownConnectionsAvailability().unmet).toContain("GOVERNANCE_HOLD");
    expect(ownConnectionsAvailability().unmet).not.toContain("CUSTOM_CONNECTIONS_OFF");
  });

  test("openshift sign-in with the review switch off names the sign-in hold only", () => {
    setEnv({ NEXT_PUBLIC_AUTH_PROVIDER: "openshift", KUBERNETES_ACCESS_REVIEW: "off" });
    expect(ownConnectionsAvailability().unmet.filter((code) => code.endsWith("_HOLD"))).toEqual(["SIGN_IN_MODE_HOLD"]);
  });

  test("is read on every call, so a changed environment is answered at once", () => {
    expect(ownConnectionsAvailability().available).toBe(true);
    setEnv({ LIBREDB_AI_ON_USER_CONNECTIONS: "off" });
    expect(ownConnectionsAvailability()).toEqual({ available: false, unmet: ["SWITCH_OFF"] });
  });
});
