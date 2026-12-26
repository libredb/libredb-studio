import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realAuth from "@/lib/auth";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { grantedSnapshot } from "../../helpers/governance/granted-snapshot";
import { settingsChecks, useStoredSettings } from "../../helpers/stored-settings";

const mockGetSession = mock(async (): Promise<{ role: string; username: string } | null> => ({
  role: "user",
  username: "ada",
}));

// Spread over the real module: a partial replacement stays installed process-wide and breaks the
// next importer of an export this one forgot.
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));

const { GET } = await import("@/app/api/connections/policy/route");

const VARIABLES = [
  "ALLOW_CUSTOM_CONNECTIONS",
  "GOVERNANCE_SOURCE",
  "STORAGE_PROVIDER",
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "KUBERNETES_ACCESS_REVIEW",
] as const;
const original = new Map(VARIABLES.map((name) => [name, process.env[name]]));

/** What the answer says of a user's own connections with browser storage and the switch unset, the default. */
const OWN_DEFAULT = { available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] };

beforeEach(() => {
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
  for (const name of VARIABLES) delete process.env[name];
});

afterEach(() => {
  resetGovernanceState();
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("GET /api/connections/policy", () => {
  test("answers 401 and says nothing about the policy without a session", async () => {
    mockGetSession.mockResolvedValue(null);

    const res = await GET();

    expect(res.status).toBe(401);
    // The session-required body every route answers (#1484): the code is what sends the browser to sign in.
    expect(await res.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test("has the stored settings checked after the session, before it reads any", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    const remove = useStoredSettings({}, () => {
      process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
    });
    try {
      mockGetSession.mockResolvedValue(null);
      expect((await GET()).status).toBe(401);
      expect(settingsChecks()).toBe(0);
      mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
      expect(await (await GET()).json()).toMatchObject({ ownConnections: { available: true } });
      expect(settingsChecks()).toBe(1);
    } finally {
      remove();
    }
  });

  test("says that a stored switch is not known, and never that it is off", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    const remove = useStoredSettings("refused");
    try {
      expect(await (await GET()).json()).toEqual({
        customConnections: true,
        ownConnections: { available: false, unmet: ["SETTINGS_UNKNOWN"] },
      });
    } finally {
      remove();
    }
  });

  test("allows custom connections by default", async () => {
    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ customConnections: true, ownConnections: OWN_DEFAULT });
  });

  test("the answer says whether the user's own connections are available, and what is unmet", async () => {
    // STORAGE_PROVIDER unset, switch unset, custom connections default
    expect(await (await GET()).json()).toEqual({
      customConnections: true,
      ownConnections: { available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] },
    });

    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
    expect(await (await GET()).json()).toEqual({
      customConnections: true,
      ownConnections: { available: true, unmet: [] },
    });
  });

  test("answers false to every role once the operator switches them off", async () => {
    process.env.ALLOW_CUSTOM_CONNECTIONS = " Off ";
    const REFUSED = {
      customConnections: false,
      ownConnections: { available: false, unmet: ["CUSTOM_CONNECTIONS_OFF", "STORAGE_LOCAL", "SWITCH_OFF"] },
    };

    const asUser = await GET();
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });
    const asAdmin = await GET();

    expect(asUser.status).toBe(200);
    expect(await asUser.json()).toEqual(REFUSED);
    expect(asAdmin.status).toBe(200);
    expect(await asAdmin.json()).toEqual(REFUSED);
  });

  test("governance reports governance true and custom connections off", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    // The variable says on; governance serves the governance source's connections only, whatever it says.
    process.env.ALLOW_CUSTOM_CONNECTIONS = "true";

    const res = await GET();

    expect(res.status).toBe(200);
    // No snapshot has set queryLog.statementCapture yet, so the registry default applies.
    expect(await res.json()).toEqual({
      customConnections: false,
      governance: true,
      statementCapture: "none",
      ownConnections: { available: false, unmet: ["GOVERNANCE_HOLD", "STORAGE_LOCAL", "SWITCH_OFF"] },
    });
  });

  test("governance reports statementCapture full", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: { values: new Map([["queryLog.statementCapture", "full"]]), ignored: [], malformed: 0 },
    });

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      customConnections: false,
      governance: true,
      statementCapture: "full",
      ownConnections: { available: false, unmet: ["GOVERNANCE_HOLD", "STORAGE_LOCAL", "SWITCH_OFF"] },
    });
  });

  test("without governance a recorded statementCapture is not reported", async () => {
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: { values: new Map([["queryLog.statementCapture", "full"]]), ignored: [], malformed: 0 },
    });

    const res = await GET();

    expect(await res.json()).toEqual({ customConnections: true, ownConnections: OWN_DEFAULT });
  });
});
