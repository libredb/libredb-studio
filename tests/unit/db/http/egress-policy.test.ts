import { afterEach, describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  assertPublicDnsAnswers,
  assertPublicLiteralHost,
  BLOCKED_HOST,
  guardedNodeOptions,
  LOOPBACK_NETWORKS,
  linkLocalRefusingLookup,
  publicAddressLookup,
  socketEgress,
} from "@/lib/db/http/egress-policy";
import { ALLOWS_PRIVATE_HOSTS, BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
const original = process.env[flag];
afterEach(() => {
  setEgressFlag(original);
});

describe("control 0.6: opt-in HTTP database destination policy", () => {
  test.each([
    ["loopback", "127.0.0.1"],
    ["other loopback", "127.4.5.6"],
    ["unspecified", "0.0.0.0"],
    ["private 10/8", "10.1.2.3"],
    ["private 172.16/12", "172.31.255.254"],
    ["private 192.168/16", "192.168.1.1"],
    ["link-local metadata", "169.254.169.254"],
    ["IPv6 loopback", "[::1]"],
    ["IPv6 unique-local", "fd00::1"],
    ["IPv6 link-local", "fe80::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped metadata", "::ffff:169.254.169.254"],
    ["6to4 tunnel", "2002::1"],
    ["NAT64 tunnel", "64:ff9b::a00:1"],
    ["internal SRv6 range", "5f00::1"],
    ["IPv6 benchmark range", "2001:2::1"],
  ])("refuses %s before building a request with a blocking decision", (_label, host) => {
    expect(() => assertPublicLiteralHost(host, BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
    try {
      assertPublicLiteralHost(host, BLOCKS_PRIVATE_HOSTS);
    } catch (error) {
      expect((error as Error).message).not.toContain(host);
    }
  });

  test("keeps public literals and hostnames available with a blocking decision", () => {
    expect(() => assertPublicLiteralHost("8.8.8.8", BLOCKS_PRIVATE_HOSTS)).not.toThrow();
    expect(() => assertPublicLiteralHost("168.63.129.16", BLOCKS_PRIVATE_HOSTS)).not.toThrow();
    expect(() => assertPublicLiteralHost("[2606:4700:4700::1111]", BLOCKS_PRIVATE_HOSTS)).not.toThrow();
    expect(() => assertPublicLiteralHost("db.example.com", BLOCKS_PRIVATE_HOSTS)).not.toThrow();
  });

  test("leaves local connections enabled with an allowing decision", () => {
    expect(() => assertPublicLiteralHost("127.0.0.1", ALLOWS_PRIVATE_HOSTS)).not.toThrow();
    expect(() => assertPublicLiteralHost("[::1]", ALLOWS_PRIVATE_HOSTS)).not.toThrow();
  });

  test("refuses mixed DNS answers, mapped IPv4, and an empty result", () => {
    expect(() => assertPublicDnsAnswers([{ address: "8.8.8.8", family: 4 }])).not.toThrow();
    expect(() =>
      assertPublicDnsAnswers([
        { address: "8.8.8.8", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ]),
    ).toThrow(DatabaseConfigError);
    expect(() => assertPublicDnsAnswers([{ address: "::ffff:7f00:1", family: 6 }])).toThrow(DatabaseConfigError);
    expect(() => assertPublicDnsAnswers([{ address: "fd00::1", family: 6 }])).toThrow(DatabaseConfigError);
    expect(() => assertPublicDnsAnswers([])).toThrow(DatabaseConfigError);
  });

  test("passes the validating lookup to a fresh socket", () => {
    expect(guardedNodeOptions("db.example.com", BLOCKS_PRIVATE_HOSTS)).toEqual({
      lookup: publicAddressLookup,
      agent: false,
    });
    expect(() => guardedNodeOptions("[::1]", BLOCKS_PRIVATE_HOSTS)).toThrow(DatabaseConfigError);
  });
});

describe("control 0.6: LOOPBACK_NETWORKS", () => {
  /** Two addresses inside each row, so a row that is listed and not consumed by the blocked list fails here. */
  const PROBES: Record<string, readonly string[]> = {
    "127.0.0.0": ["127.0.0.1", "127.255.255.254"],
    "::1": ["[::1]", "0:0:0:0:0:0:0:1"],
  };

  test("are exactly the IPv4 and IPv6 loopback networks", () => {
    expect(LOOPBACK_NETWORKS).toEqual([
      ["127.0.0.0", 8, "ipv4"],
      ["::1", 128, "ipv6"],
    ]);
    expect(LOOPBACK_NETWORKS.map(([network]) => network)).toEqual(Object.keys(PROBES));
  });

  test("the blocked list refuses an address inside every row", () => {
    for (const [network] of LOOPBACK_NETWORKS) {
      for (const host of PROBES[network]) {
        expect(() => assertPublicLiteralHost(host, BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
      }
    }
  });
});

describe("control 0.6: the guard decides by the decision it is handed (FND-2 slice 2b)", () => {
  test("assertPublicLiteralHost and guardedNodeOptions refuse 127.0.0.1 with a blocking decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset", () => {
    setEgressFlag(undefined);
    expect(() => assertPublicLiteralHost("127.0.0.1", BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
    expect(() => guardedNodeOptions("[::1]", BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
  });

  test("and let it through with an allowing decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is true", () => {
    setEgressFlag("true");
    expect(() => assertPublicLiteralHost("127.0.0.1", ALLOWS_PRIVATE_HOSTS)).not.toThrow();
    expect(guardedNodeOptions("127.0.0.1", ALLOWS_PRIVATE_HOSTS)).toEqual({});
  });

  test("socketEgress refuses 127.0.0.1 with a blocking decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is unset", () => {
    setEgressFlag(undefined);
    expect(() => socketEgress("127.0.0.1", { refusesLinkLocal: false }, BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
    expect(() => socketEgress("127.0.0.1", { refusesLinkLocal: true }, BLOCKS_PRIVATE_HOSTS)).toThrow(BLOCKED_HOST);
  });

  test("socketEgress lets 127.0.0.1 through with an allowing decision while DB_HTTP_BLOCK_PRIVATE_HOSTS is true", () => {
    setEgressFlag("true");
    expect(socketEgress("127.0.0.1", { refusesLinkLocal: false }, ALLOWS_PRIVATE_HOSTS)).toBeUndefined();
    expect(socketEgress("127.0.0.1", { refusesLinkLocal: true }, ALLOWS_PRIVATE_HOSTS)).toBe(linkLocalRefusingLookup);
  });
});
