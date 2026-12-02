/**
 * `tlsIdentityOf`: the name a legacy provider checks its server's certificate against. Through an SSH tunnel the socket
 * dials the tunnel's local forward, which core wrote into `host`, so the name is the tunnel's far end, which only core
 * sets (`TUNNEL_FAR_END`); otherwise it is the host the provider dials. It never defaults: a far end or a host with no
 * name is refused by name, never read as the local forward.
 */
import { describe, expect, test } from "bun:test";
import { DatabaseConfigError } from "@/lib/db/errors";
import { tlsIdentityOf } from "@/lib/db/http/node-transport";
import { type DatabaseConnection, TUNNEL_FAR_END, type WithTunnelFarEnd } from "@/lib/types";

/** A record that names `host`, as a provider dials it directly. */
function direct(host: string): DatabaseConnection & WithTunnelFarEnd {
  return { id: "tls-identity", name: "tls identity", type: "mysql", host, port: 3306, createdAt: new Date() };
}

/** A record as `tunnelledConnection` hands it on: `host` is the local forward, the far end beside it. */
function throughTunnel(farHost: string): DatabaseConnection & WithTunnelFarEnd {
  return { ...direct("127.0.0.1"), [TUNNEL_FAR_END]: { host: farHost, port: 3306 } };
}

function refusal(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected tlsIdentityOf to refuse");
}

describe("tlsIdentityOf", () => {
  test("tlsIdentityOf answers the tunnel's far end, never the local forward the socket dials", () => {
    expect(tlsIdentityOf(throughTunnel("db.far.test"), "127.0.0.1")).toEqual({
      name: "db.far.test",
      throughTunnel: true,
    });
  });

  test("tlsIdentityOf answers the dialled host when no tunnel carries the connection", () => {
    expect(tlsIdentityOf(direct("db.example"), "db.example")).toEqual({ name: "db.example", throughTunnel: false });
  });

  test("tlsIdentityOf strips the brackets of an IPv6 far end", () => {
    expect(tlsIdentityOf(throughTunnel("[fd00::5]"), "127.0.0.1").name).toBe("fd00::5");
    expect(tlsIdentityOf(direct("[fd00::6]"), "[fd00::6]").name).toBe("fd00::6");
  });

  test("tlsIdentityOf refuses an empty far end by name", () => {
    const error = refusal(() => tlsIdentityOf(throughTunnel(""), "127.0.0.1"));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  });

  test("tlsIdentityOf refuses an empty dialled host by name", () => {
    const error = refusal(() => tlsIdentityOf(direct(""), ""));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(
      "The connection names no host, so there is no name to check the server's certificate against.",
    );
  });
});
