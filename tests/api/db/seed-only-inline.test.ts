/**
 * The button a user presses: Test Connection on a connection the browser supplies inline that sets a field only the
 * operator's seed file may set (the read roots, `refuseReadRoots` in src/lib/seed/resolve-connection.ts, or a field
 * its engine declares with no dialog, docs/SECURITY.md control 3.48). The route resolves the connection with the real
 * `resolveServedConnection`, which refuses it by name with 400, so nothing is opened. The session is mocked to an
 * administrator, and the factory is replaced so an open would show here.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as actualFactory from "@/lib/db/factory";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { createMockProvider } from "../../helpers/mock-provider";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { parseGrantRegister } from "@libredb/grant-register";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { PACKAGE_STAND_IN } from "../../helpers/fake-package-provider";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  hostPathGrants,
  PLANTED_HOST_PATH_FIELDS,
  withCatalog,
  withEngineRecord,
  withHostPathFields,
} from "../../helpers/package-catalog";

/** Test Connection's one-shot open, answering a legacy record's provider built and not connected. */
const mockOpenEngineOnce = mock(async (...args: unknown[]) => {
  void args;
  return { form: "provider", provider: createMockProvider() };
});

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "admin", username: "admin" } })),
}));
mock.module("@/lib/db/factory", () => ({
  ...actualFactory,
  openEngineOnce: mockOpenEngineOnce,
}));

const { POST: testConnectionPost } = await import("@/app/api/db/test-connection/route");

const workDir = mkdtempSync(join(tmpdir(), "libredb-seed-only-inline-"));

beforeEach(() => {
  clearRateLimitState();
  mockOpenEngineOnce.mockClear();
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("Test Connection refuses an inline connection that sets a seed-only field, before any provider is built", () => {
  /**
   * The stand-in's record, crafted to declare three fields for itself with no dialog, which only an operator's seed file
   * sets (`connection.operatorOnlyFields`, the list the resolve reads).
   */
  const OPERATOR_ONLY_FIELDS = ["acmePolicyNote", "acmeCertificatePath", "acmeKeyPath"] as const;
  const crafted = () =>
    withEngineRecord(servingCommittedPackages(PACKAGE_STAND_IN.directory), PACKAGE_STAND_IN.type, (engine) => ({
      ...engine,
      connection: Object.freeze({ ...engine.connection, operatorOnlyFields: Object.freeze([...OPERATOR_ONLY_FIELDS]) }),
    }));

  for (const field of OPERATOR_ONLY_FIELDS) {
    test(`an inline connection carrying a seed-only field ${field} answers 400 with the field's sentence, and no provider is built`, async () => {
      const connection = {
        id: "inline-planted",
        name: "Planted",
        type: PACKAGE_STAND_IN.type,
        database: "/data/app.libredb",
        [field]: join(workDir, "c.pem"),
      };
      const response = await withCatalog(crafted(), () =>
        testConnectionPost(
          createMockRequest("/api/db/test-connection", { method: "POST", body: { connection } }) as never,
        ),
      );
      expect(response.status).toBe(400);
      expect(await parseResponseJSON<Record<string, unknown>>(response)).toMatchObject({
        error: `${field} is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot set it. Remove ${field} from this connection.`,
        statusCode: 400,
      });
      expect(mockOpenEngineOnce).not.toHaveBeenCalled();
    });
  }

  test("the same inline connection without the seed-only fields reaches the factory", async () => {
    const connection = {
      id: "inline-planted",
      name: "Planted",
      type: PACKAGE_STAND_IN.type,
      database: "/data/app.libredb",
    };
    await withCatalog(crafted(), () =>
      testConnectionPost(
        createMockRequest("/api/db/test-connection", { method: "POST", body: { connection } }) as never,
      ),
    );
    expect(mockOpenEngineOnce).toHaveBeenCalledTimes(1);
  });
});

describe("Test Connection refuses a provider package's engine's host path field on an inline connection", () => {
  test("an inline connection of a provider package's engine that sets a host path field is refused before any open", async () => {
    const pkg = admittedFor("acme-hostfiles", admittedManifest("acmehostgranted", withHostPathFields()));
    const other = admittedFor("acme-hostfiles-other", admittedManifest("acmehostother"));
    const catalog = composeServerCatalog(
      [pkg, other],
      [],
      parseGrantRegister([packageRow(pkg, "acmehostgranted", hostPathGrants())], LEGACY_ENGINE_IDS),
    );
    for (const field of PLANTED_HOST_PATH_FIELDS) {
      const connection = {
        id: "inline-acme",
        name: "Acme",
        type: "acmehostgranted",
        host: "acme.internal",
        [field]: join(workDir, "c.pem"),
      };
      // oxlint-disable-next-line no-await-in-loop -- each answer is read before the next request.
      const response = await withCatalog(catalog, () =>
        testConnectionPost(
          createMockRequest("/api/db/test-connection", { method: "POST", body: { connection } }) as never,
        ),
      );
      expect(response.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- each answer is read before the next request.
      expect(await parseResponseJSON<Record<string, unknown>>(response)).toMatchObject({
        error: `${field} is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot set it. Remove ${field} from this connection.`,
        statusCode: 400,
      });
    }
    expect(mockOpenEngineOnce).not.toHaveBeenCalled();

    // An engine that does not declare the name is not refused for it: no provider of it is handed the field, and no
    // file is admitted for it, since the admission reads the connection's own engine's grant.
    const [field] = PLANTED_HOST_PATH_FIELDS;
    const connection = {
      id: "inline-other",
      name: "Other",
      type: "acmehostother",
      host: "acme.internal",
      [field]: "x",
    };
    const response = await withCatalog(catalog, () =>
      testConnectionPost(
        createMockRequest("/api/db/test-connection", { method: "POST", body: { connection } }) as never,
      ),
    );
    expect(response.status).not.toBe(400);
    expect(mockOpenEngineOnce).toHaveBeenCalledTimes(1);
  });
});
