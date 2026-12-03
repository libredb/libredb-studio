/**
 * The HTTP request entry, `@libredb/provider-sdk/net`: the request a package dials HTTP with, and the factory kit
 * Studio's byte transport is built from, each also exported by the package root.
 *
 * The SSL / TLS panel's mode mapping is never this entry's, so a package dialling HTTP states its verification itself
 * and cannot take a mode's default by import.
 */
import { describe, expect, test } from "bun:test";
import * as packageRoot from "@libredb/provider-sdk";
import * as net from "@libredb/provider-sdk/net";

/** The run-time names of the request a package dials with. */
const REQUEST_NAMES = [
  "IDLE_SOCKET_MS",
  "createTextTransport",
  "describeFetchFailure",
  "endpointUrl",
  "expandIPv6",
  "hostEndpointAt",
  "httpOrigin",
  "isTlsFailureCode",
  "networkFailureKind",
  "onOrigin",
  "originHost",
  "readHostEndpoint",
  "redirectSentence",
  "tlsConnectOptions",
  "tlsIdentityOptions",
  "validateHost",
  "validatePort",
];

/** The run-time names of the factory kit, which packages/provider-sdk/src/net/kit.ts re-exports. */
const KIT_NAMES = [
  "HEADER_NAME",
  "INVALID_MAX_RESPONSE_BYTES",
  "SIGNER_FAILED",
  "SWITCHED_PROTOCOLS",
  "abortFailure",
  "admit",
  "checkedConnectionHeaders",
  "checkedSigner",
  "connectionOf",
  "dispatch",
  "isPositiveInteger",
  "optedIn",
  "perRequestHeaders",
  "redirectRefusal",
  "retryAfterOf",
  "signedHeaders",
  "tooLarge",
  "transportCore",
];

describe("the net entry", () => {
  test("the net entry exports exactly the request's names and the factory kit's, and the package root exports each by identity", () => {
    const names = Object.keys(net).sort();
    expect(names).toEqual([...REQUEST_NAMES, ...KIT_NAMES].sort());
    for (const name of names) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (net as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }
    for (const studioOnly of ["nodeTlsMaterial", "VERIFY_BY_MODE"]) {
      expect(Object.keys(net)).not.toContain(studioOnly);
      expect(Object.keys(packageRoot)).not.toContain(studioOnly);
    }
  });
});
