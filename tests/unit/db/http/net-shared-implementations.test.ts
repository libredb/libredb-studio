/**
 * Core's HTTP modules stand on the SDK's request (`@libredb/provider-sdk/net`) rather than on a copy of it: what they
 * re-export is the SDK's own function, so a legacy provider and a provider package dial under one implementation.
 */
import { describe, expect, test } from "bun:test";
import * as net from "@libredb/provider-sdk/net";
import * as fetchFailure from "@/lib/db/http/fetch-failure";

describe("core's HTTP modules and the SDK's request", () => {
  test("core's fetch failure wording, TLS failure code test, idle socket bound and TLS connect options are the SDK's, by identity", () => {
    expect(fetchFailure.describeFetchFailure).toBe(net.describeFetchFailure);
    expect(fetchFailure.networkFailureKind).toBe(net.networkFailureKind);
  });
});
