/**
 * The transport options of a credential-endpoint lane: one socket, TLS checked against the origin's host, no 101
 * answer, the package's failures, and the lookup source the spec carries, through which the call's egress service
 * decides every address, a link-local one included. Studio's own lane tests (tests/unit/db/auth/lanes.test.ts at
 * 99045ca7a), their titles kept where the SDK's transport has the option; the link-local switch has none.
 */
import { describe, expect, test } from "bun:test";
import type { HttpOrigin, LookupSource } from "@libredb/provider-sdk/net";
import { authLaneOptions } from "../../src/auth-lanes";
import { BIGQUERY_FAILURES } from "../../src/transport-failures";

const HTTPS: HttpOrigin = { scheme: "https", host: "oauth2.googleapis.com", port: 443 };
const HTTP: HttpOrigin = { scheme: "http", host: "meta.internal", port: 8080 };
const lookup: LookupSource = () => null;

describe("authLaneOptions", () => {
  test("an https endpoint: TLS against its host, one socket, no headers, upgrades refused", () => {
    expect(authLaneOptions({ origin: HTTPS, lookup })).toEqual({
      origin: HTTPS,
      tls: { rejectUnauthorized: true, identity: "oauth2.googleapis.com" },
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: {},
      refusesUpgrade: true,
    });
  });

  test("a metadata endpoint: plain http and its headers", () => {
    expect(authLaneOptions({ origin: HTTP, lookup, headers: { "metadata-flavor": "Google" } })).toEqual({
      origin: HTTP,
      tls: null,
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: { "metadata-flavor": "Google" },
      refusesUpgrade: true,
    });
  });

  test("a spec's lookup source reaches the lane options, the very object handed", () => {
    const own: LookupSource = () => null;
    expect(authLaneOptions({ origin: HTTPS, lookup: own }).lookup).toBe(own);
    expect(authLaneOptions({ origin: HTTP, lookup: own, headers: {} }).lookup).toBe(own);
  });
});
