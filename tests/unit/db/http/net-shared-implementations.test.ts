/**
 * Core's HTTP module stands on the SDK's request (`@libredb/provider-sdk/net`) rather than on a copy of it: what it
 * re-exports is the SDK's own function.
 */
import { describe, expect, test } from "bun:test";
import * as net from "@libredb/provider-sdk/net";
import * as nodeTransport from "@/lib/db/http/node-transport";

describe("core's HTTP modules and the SDK's request", () => {
  test("core's TLS failure code test is the SDK's, by identity", () => {
    expect(nodeTransport.isTlsFailureCode).toBe(net.isTlsFailureCode);
  });
});
