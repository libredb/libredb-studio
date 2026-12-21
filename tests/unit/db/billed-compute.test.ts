/**
 * Whether a connection resumes compute its engine bills for (`recordResumesBilledCompute` in
 * src/lib/db/client-capabilities.ts), read from the engine record's `connection.billedCompute`, which a provider
 * package's manifest states: always, or where a listed field holds text or the host is under a listed domain. Studio
 * sends such a connection no background check (provider-meta's `resumesBilledCompute`, fleet health's `not-checked`).
 * Every engine here is planted in memory under a neutral id (tests/helpers/package-catalog.ts).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { recordResumesBilledCompute } from "@/lib/db/client-capabilities";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { admittedFor, admittedManifest, withBilledCompute } from "../../helpers/package-catalog";

const NAMED = "acmebillednamed";
const ALWAYS = "acmebilledalways";
const NONE = "acmebillednone";
const READ = "acmebilledread";

/**
 * The reviewer's probe: an engine whose host is an account name of its own (`connection.hostReading`), read into a
 * host under the billed domain, beside the named billed compute.
 */
function withAccountReading(engine: Parameters<ReturnType<typeof withBilledCompute>>[0]): void {
  withBilledCompute()(engine);
  const connection = engine.connection as Record<string, unknown>;
  connection.sshTunnel = { offered: false, refusal: "This engine reaches its hosts over HTTPS. Turn the tunnel off." };
  connection.hostReading = {
    forms: [
      {
        pattern: { source: "^(?:https://)?([a-z0-9-]+)(?:\\.acme-cloud\\.example)?/?$", flags: "" },
        host: "$1.acme-cloud.example",
      },
    ],
    refusal: "Enter an account name such as myorg-myacct, or its https URL.",
  };
}

const CATALOG = composeServerCatalog(
  [
    admittedFor("acme-billed-named", admittedManifest(NAMED, withBilledCompute())),
    admittedFor("acme-billed-always", admittedManifest(ALWAYS, withBilledCompute({ resumedWhen: "always" }))),
    admittedFor("acme-billed-none", admittedManifest(NONE)),
    admittedFor("acme-billed-read", admittedManifest(READ, withAccountReading)),
  ],
  [],
  STUDIO_GRANT_REGISTER,
);

function recordOf(id: string): EngineRecord {
  const record = CATALOG.engines.get(id);
  if (record === undefined) throw new Error(`the catalog holds no record of ${id}`);
  return record;
}

/** A connection of engine `type` to `host`, with `extra` members, its password generated at run time. */
function connection(type: string, host: string, extra: Record<string, unknown> = {}): EngineConnection {
  return {
    id: randomUUID(),
    name: "Acme",
    type,
    host,
    port: 443,
    password: randomUUID(),
    ...extra,
  } as EngineConnection;
}

describe("recordResumesBilledCompute", () => {
  test("a named billed compute answers true where a listed field holds text", () => {
    const engine = recordOf(NAMED);
    expect(recordResumesBilledCompute(engine, connection(NAMED, "db.internal", { warehouse: "reporting" }))).toBe(true);
  });

  test("a named billed compute answers true where the host ends in a listed domain, in any case and with a trailing dot", () => {
    const engine = recordOf(NAMED);
    for (const host of [
      "tenant.gw.acme-cloud.example",
      "Tenant.GW.ACME-Cloud.Example",
      "tenant.gw.acme-cloud.example.",
      "tenant.acme-cloud.example.cn",
    ]) {
      expect([host, recordResumesBilledCompute(engine, connection(NAMED, host))]).toEqual([host, true]);
    }
  });

  test("a named billed compute reads a bare host as the open connects to it, one `/` at its end left off", () => {
    const engine = recordOf(NAMED);
    expect(recordResumesBilledCompute(engine, connection(NAMED, "tenant.gw.acme-cloud.example/"))).toBe(true);
    expect(recordResumesBilledCompute(engine, connection(NAMED, "tenant.gw.acme-cloud.example."))).toBe(true);
    expect(recordResumesBilledCompute(engine, connection(NAMED, "tenant.gw.acme-cloud.example//"))).toBe(false);
  });

  test("a named billed compute answers false where no listed field holds text and the host is under no listed domain", () => {
    const engine = recordOf(NAMED);
    for (const [host, extra] of [
      ["db.internal", {}],
      ["db.internal", { warehouse: "" }],
      ["db.internal", { warehouse: 7 }],
      ["acme-cloud.example", {}],
      ["tenant.acme-cloud.example.org", {}],
      ["tenant.notacme-cloud.example", {}],
      ["tenant.notacme-cloud.example.com", {}],
    ] as const) {
      expect([host, extra, recordResumesBilledCompute(engine, connection(NAMED, host, extra))]).toEqual([
        host,
        extra,
        false,
      ]);
    }
  });

  test("a named billed compute reads the host an engine's host reading names, not the text as typed", () => {
    const engine = recordOf(READ);
    for (const host of [
      "myorg-myacct",
      "https://myorg-myacct",
      "myorg-myacct.acme-cloud.example/",
      "https://MyOrg-MyAcct.acme-cloud.example/",
    ]) {
      expect([host, recordResumesBilledCompute(engine, connection(READ, host))]).toEqual([host, true]);
    }
    // A text no form reads names no host, so no host of it is under a listed domain.
    expect(recordResumesBilledCompute(engine, connection(READ, "jdbc:acme://myorg.acme-cloud.example"))).toBe(false);
  });

  test("always answers true", () => {
    const engine = recordOf(ALWAYS);
    expect(recordResumesBilledCompute(engine, connection(ALWAYS, "db.internal"))).toBe(true);
  });

  test("an engine that states none answers false", () => {
    const engine = recordOf(NONE);
    expect(engine.connection.billedCompute).toBeNull();
    expect(
      recordResumesBilledCompute(engine, connection(NONE, "tenant.gw.acme-cloud.example", { warehouse: "reporting" })),
    ).toBe(false);
  });
});
