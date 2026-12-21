/**
 * The guard's lookup, `publicAddressLookup`, with node:dns mocked, so every answer is chosen here and no resolver is
 * asked. The test runner starts a process per file, keeping the module mock isolated.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { LookupAddress } from "node:dns";

const realDns = { ...(await import("node:dns")) };
const lookups: Array<{ hostname: string; all: unknown }> = [];

mock.module("node:dns", () => ({
  ...realDns,
  lookup(
    hostname: string,
    options: { all?: boolean },
    callback: (error: Error | null, addresses: LookupAddress[]) => void,
  ) {
    lookups.push({ hostname, all: options.all });
    if (hostname === "missing.example") callback(new Error("DNS failure"), []);
    else callback(null, [{ address: "8.8.8.8", family: 4 }]);
  },
}));

const { publicAddressLookup } = await import("@/lib/db/http/egress-policy");

afterEach(() => {
  lookups.length = 0;
});

describe("control 0.6: the public address lookup validates every DNS answer it returns", () => {
  test("returns DNS errors to the socket lookup callback", async () => {
    const error = await new Promise<Error | null>((resolve) => {
      publicAddressLookup("missing.example", { all: true }, (failure) => resolve(failure));
    });
    expect(error?.message).toBe("DNS failure");
  });

  test("validates every DNS answer before returning either lookup callback shape", async () => {
    const all = await new Promise<LookupAddress[]>((resolve, reject) => {
      publicAddressLookup("public.example", { all: true }, (error, addresses) => {
        if (error) reject(error);
        else if (Array.isArray(addresses)) resolve(addresses);
        else reject(new Error("Expected all DNS answers"));
      });
    });
    const one = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      publicAddressLookup("public.example", { all: false }, (error, address, family) => {
        if (error) reject(error);
        else if (typeof address === "string" && family !== undefined) resolve({ address, family });
        else reject(new Error("Expected one DNS answer"));
      });
    });
    expect(all).toEqual([{ address: "8.8.8.8", family: 4 }]);
    expect(one).toEqual({ address: "8.8.8.8", family: 4 });
    expect(lookups).toEqual([
      { hostname: "public.example", all: true },
      { hostname: "public.example", all: true },
    ]);
  });
});
