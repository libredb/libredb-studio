import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";

// ── Mock auth ────────────────────────────────────────────────────────────────

let mockSession: { username: string; role: string; idpSubject?: string; idpIssuer?: string } | null = {
  username: "admin@test.com",
  role: "admin",
};

mock.module("@/lib/auth", () => ({
  getSession: async () => mockSession,
  readSession: mock(async () =>
    mockSession ? { kind: "authenticated", session: mockSession } : { kind: "anonymous" },
  ),
}));

// ── Mock storage factory ─────────────────────────────────────────────────────

const mockProvider = {
  getAllData: mock(async () => ({
    connections: [{ id: "c1" }],
  })),
  getCollection: mock(async () => [{ id: "c1" }]),
  setCollection: mock(async () => {}),
};

let providerEnabled = true;

mock.module("@/lib/storage/factory", () => ({
  getStorageProvider: async () => (providerEnabled ? mockProvider : null),
}));

mock.module("@/lib/storage/types", () => ({
  STORAGE_COLLECTIONS: [
    "connections",
    "history",
    "saved_queries",
    "schema_snapshots",
    "saved_charts",
    "active_connection_id",
    "audit_log",
    "masking_config",
    "threshold_config",
  ],
}));

// ── Import routes ────────────────────────────────────────────────────────────

import { GET } from "@/app/api/storage/route";
import { PUT } from "@/app/api/storage/[collection]/route";

/** GET /api/storage takes a request now: the shared guard reads the client address off it. */
function getRequest() {
  return new NextRequest("http://localhost/api/storage");
}

// ── Tests ────────────────────────────────────────────────────────────────────

/**
 * A browser copy that never read the account's rows must not be able to replace them all at once, so each request
 * writes one collection.
 */
test("the only storage route that writes an account's collections writes one of them", () => {
  const routes = [...new Glob("**/route.ts").scanSync(join(import.meta.dir, "../../../src/app/api/storage"))]
    .map((route) => route.replaceAll("\\", "/"))
    .sort();
  expect(routes).toEqual(["[collection]/route.ts", "config/route.ts", "owner/route.ts", "route.ts"]);
});

describe("GET /api/storage", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockSession = { username: "admin@test.com", role: "admin" };
    providerEnabled = true;
    mockProvider.getAllData.mockClear();
  });

  test("returns 404 when storage not enabled", async () => {
    providerEnabled = false;
    const res = await GET(getRequest());
    expect(res.status).toBe(404);
  });

  test("returns 401 with the shared guard body when not authenticated", async () => {
    mockSession = null;
    const res = await GET(getRequest());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test("returns user data on success", async () => {
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.connections).toEqual([{ id: "c1" }]);
    expect(mockProvider.getAllData).toHaveBeenCalledWith("admin@test.com");
  });
});

describe("PUT /api/storage/[collection]", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockSession = { username: "admin@test.com", role: "admin" };
    providerEnabled = true;
    mockProvider.setCollection.mockClear();
  });

  function makeRequest(collection: string, data: unknown) {
    return PUT(
      new NextRequest(`http://localhost/api/storage/${collection}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data }),
      }),
      { params: Promise.resolve({ collection }) },
    );
  }

  test("returns 404 when storage not enabled", async () => {
    providerEnabled = false;
    const res = await makeRequest("connections", []);
    expect(res.status).toBe(404);
  });

  test("returns 401 with the shared guard body when not authenticated", async () => {
    mockSession = null;
    const res = await makeRequest("connections", []);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test("returns 400 for invalid collection", async () => {
    const res = await makeRequest("invalid_collection", []);
    expect(res.status).toBe(400);
  });

  test("updates collection on success", async () => {
    const data = [{ id: "c1", name: "New DB" }];
    const res = await makeRequest("connections", data);
    expect(res.status).toBe(200);
    expect(mockProvider.setCollection).toHaveBeenCalledWith("admin@test.com", "connections", data);
  });

  test("returns 400 when data field is missing", async () => {
    const request = new NextRequest("http://localhost/api/storage/connections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const res = await PUT(request, { params: Promise.resolve({ collection: "connections" }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Missing required field: data");
  });

  test("returns 500 when setCollection fails", async () => {
    mockProvider.setCollection.mockRejectedValueOnce(new Error("Write failed"));
    const res = await makeRequest("connections", []);
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe("Write failed");
  });
});

// ── Malformed JSON body tests ──────────────────────────────────────────────

describe("PUT /api/storage/[collection]: malformed JSON", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockSession = { username: "admin@test.com", role: "admin" };
    providerEnabled = true;
  });

  test("returns 400 for malformed JSON body in PUT", async () => {
    const request = new NextRequest("http://localhost/api/storage/connections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{invalid json}",
    });
    const res = await PUT(request, { params: Promise.resolve({ collection: "connections" }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("Invalid JSON");
  });
});

// ── Error propagation from provider ────────────────────────────────────────

describe("API routes: provider error propagation", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockSession = { username: "admin@test.com", role: "admin" };
    providerEnabled = true;
    mockProvider.getAllData.mockClear();
    mockProvider.setCollection.mockClear();
  });

  test("GET /api/storage returns 500 on provider error", async () => {
    mockProvider.getAllData.mockRejectedValueOnce(new Error("DB connection lost"));
    const res = await GET(getRequest());
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe("DB connection lost");
  });

  test("PUT collection response includes ok:true on success", async () => {
    const res = await PUT(
      new NextRequest("http://localhost/api/storage/connections", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: [{ id: "c1" }] }),
      }),
      { params: Promise.resolve({ collection: "connections" }) },
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
  });

  test("PUT uses session username for user scoping", async () => {
    mockSession = { username: "user@test.com", role: "user" };
    const data = [{ id: "c1" }];
    await PUT(
      new NextRequest("http://localhost/api/storage/connections", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data }),
      }),
      { params: Promise.resolve({ collection: "connections" }) },
    );
    expect(mockProvider.setCollection).toHaveBeenCalledWith("user@test.com", "connections", data);
  });

  test("GET uses session username for user scoping", async () => {
    mockSession = { username: "user@test.com", role: "user" };
    await GET(getRequest());
    expect(mockProvider.getAllData).toHaveBeenCalledWith("user@test.com");
  });

  test("PUT validates all 9 valid collection names", async () => {
    const validPayloads: Record<string, unknown> = {
      connections: [],
      history: [],
      saved_queries: [],
      schema_snapshots: [],
      saved_charts: [],
      active_connection_id: "c1",
      audit_log: [],
      masking_config: {},
      threshold_config: [],
    };

    for (const [collection, data] of Object.entries(validPayloads)) {
      mockProvider.setCollection.mockClear();
      const res = await PUT(
        new NextRequest(`http://localhost/api/storage/${collection}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        }),
        { params: Promise.resolve({ collection }) },
      );
      expect(res.status).toBe(200);
    }
  });

  test("PUT returns 400 for null or non-object JSON bodies", async () => {
    for (const raw of ["null", '"text"', "[]", "42"]) {
      mockProvider.setCollection.mockClear();
      const res = await PUT(
        new NextRequest("http://localhost/api/storage/connections", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: raw,
        }),
        { params: Promise.resolve({ collection: "connections" }) },
      );
      expect(res.status).toBe(400);
      expect(mockProvider.setCollection).not.toHaveBeenCalled();
    }
  });

  test("PUT returns 400 when data shape does not match the collection", async () => {
    const invalidCases: Array<[string, unknown]> = [
      ["connections", "not-an-array"],
      ["connections", {}],
      ["masking_config", []],
      ["masking_config", "not-an-object"],
      ["active_connection_id", []],
      ["active_connection_id", 123],
    ];

    for (const [collection, data] of invalidCases) {
      mockProvider.setCollection.mockClear();
      const res = await PUT(
        new NextRequest(`http://localhost/api/storage/${collection}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        }),
        { params: Promise.resolve({ collection }) },
      );
      expect(res.status).toBe(400);
      expect(mockProvider.setCollection).not.toHaveBeenCalled();
    }
  });

  test("PUT returns 413 for oversized request bodies", async () => {
    mockProvider.setCollection.mockClear();
    const res = await PUT(
      new NextRequest("http://localhost/api/storage/connections", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(9 * 1024 * 1024 + 1),
        },
        body: JSON.stringify({ data: [] }),
      }),
      { params: Promise.resolve({ collection: "connections" }) },
    );
    expect(res.status).toBe(413);
    expect(mockProvider.setCollection).not.toHaveBeenCalled();
  });

  test("PUT returns 413 for a proxy-truncated payload just under 10 MB", async () => {
    mockProvider.setCollection.mockClear();
    const fullBody = JSON.stringify({ data: [{ note: "x".repeat(12 * 1024 * 1024) }] });
    const truncatedBody = fullBody.slice(0, 10 * 1024 * 1024 - 1);
    const res = await PUT(
      new NextRequest("http://localhost/api/storage/connections", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(truncatedBody)),
        },
        body: truncatedBody,
      }),
      { params: Promise.resolve({ collection: "connections" }) },
    );
    expect(res.status).toBe(413);
    expect(mockProvider.setCollection).not.toHaveBeenCalled();
  });

  test("PUT rejects collection names not in whitelist", async () => {
    const invalidNames = ["settings", "users", "passwords", "../connections", "CONNECTIONS"];
    for (const name of invalidNames) {
      const res = await PUT(
        new NextRequest(`http://localhost/api/storage/${name}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: [] }),
        }),
        { params: Promise.resolve({ collection: name }) },
      );
      expect(res.status).toBe(400);
    }
  });
});

// ── The owner key under governance (docs/STORAGE.md, docs/GOVERNANCE.md) ────

describe("API routes: the storage owner key", () => {
  const HISTORY = [{ id: "h1", query: "SELECT 1" }];
  let savedSource: string | undefined;

  beforeEach(() => {
    savedSource = process.env.GOVERNANCE_SOURCE;
    clearRateLimitState();
    // An OIDC session: the email for display, the identity provider's subject and issuer for identity.
    mockSession = {
      username: "alice@example.com",
      role: "user",
      idpSubject: "kc-user-1",
      idpIssuer: "https://idp.example/realms/libredb",
    };
    providerEnabled = true;
    mockProvider.getAllData.mockClear();
    mockProvider.setCollection.mockClear();
  });

  afterEach(() => {
    if (savedSource === undefined) delete process.env.GOVERNANCE_SOURCE;
    else process.env.GOVERNANCE_SOURCE = savedSource;
  });

  /** GET /api/storage and PUT /api/storage/history, one after the other; their statuses. */
  async function callEachRoute(): Promise<number[]> {
    const read = await GET(getRequest());
    const write = await PUT(
      new NextRequest("http://localhost/api/storage/history", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: HISTORY }),
      }),
      { params: Promise.resolve({ collection: "history" }) },
    );
    return [read.status, write.status];
  }

  test("governance keys getAllData and setCollection by sub:<idpSubject>", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(await callEachRoute()).toEqual([200, 200]);
    expect(mockProvider.getAllData).toHaveBeenCalledWith("sub:kc-user-1");
    expect(mockProvider.setCollection).toHaveBeenCalledWith("sub:kc-user-1", "history", HISTORY);
  });

  test("without governance an OIDC session's rows stay keyed by its username, exactly as before", async () => {
    delete process.env.GOVERNANCE_SOURCE;
    expect(await callEachRoute()).toEqual([200, 200]);
    expect(mockProvider.getAllData).toHaveBeenCalledWith("alice@example.com");
    expect(mockProvider.setCollection).toHaveBeenCalledWith("alice@example.com", "history", HISTORY);
  });

  test("governance answers 500 and reads or writes no rows for a session without an IdP subject", async () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    mockSession = { username: "alice@example.com", role: "user" };
    expect(await callEachRoute()).toEqual([500, 500]);
    expect(mockProvider.getAllData).not.toHaveBeenCalled();
    expect(mockProvider.setCollection).not.toHaveBeenCalled();
  });
});
