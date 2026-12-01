/**
 * TLS verification on every declared mode, on Bun and on every listed Node (decision D11 of the move: on no mode is
 * the package weaker than the legacy transport).
 *
 * The legacy provider dialled with the runtime's `fetch`: `disable` was plain HTTP, and every other mode was HTTPS
 * checked against the runtime's trust store with the name check, no custom authority, client pair or flag read. The
 * package states the same verification to the SDK's request explicitly (`rejectUnauthorized` true, the identity the
 * connection's host or the tunnel's far end), and these cases hold it against a real TLS listener.
 *
 * The material is made at run time by openssl (tests/helpers/tls-material.ts): an authority that signed a server
 * certificate for `DNS:localhost, IP:127.0.0.1, IP:::1`. A runtime trusts that authority only where the child is started
 * with `NODE_EXTRA_CA_CERTS` naming it, which Node reads at start-up and Bun honours too (each run below states which
 * runtime it was), so the untrusted run and the trusted run are the same child with one variable apart. Each case
 * opens the provider in the child, whose open sends the connect probe through the HTTPS listener.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DialCase } from "../helpers/dial-child";
import { type HranaServer, int, result, startHranaServer } from "../helpers/hrana-server";
import { binaries, bundleChild, type RuntimeRun, runChild } from "../helpers/runtimes";
import { makeTlsMaterial } from "../helpers/tls-material";

const TLS_MODES = ["require", "verify-system", "verify-ca", "verify-full"] as const;

const material = makeTlsMaterial();
const probe = () => result([["1", null]], [[int(1)]]);
let secure: HranaServer;
let secure6: HranaServer;
let plain: HranaServer;
let dirs: string[] = [];
const untrusted: RuntimeRun[] = [];
const trusted: RuntimeRun[] = [];

/** The cases every run makes: each TLS mode by name, the name a certificate does not carry, and two tunnels. */
function cases(): DialCase[] {
  return [
    ...TLS_MODES.map((mode) => ({
      name: mode,
      host: "localhost",
      port: secure.port,
      egress: "loopback" as const,
      tls: mode,
    })),
    { name: "disable", host: "127.0.0.1", port: plain.port, egress: "loopback", tls: "disable" },
    // The certificate names localhost and 127.0.0.1; `pinned.test` is dialled at 127.0.0.1 and checked as itself.
    { name: "another name", host: "pinned.test", port: secure.port, egress: "pinned", tls: "verify-full" },
    // Through a tunnel the socket dials the local forward, 127.0.0.1, which the certificate also names: only the far
    // end's name decides.
    {
      name: "tunnel to a name the certificate carries",
      host: "127.0.0.1",
      port: secure.port,
      egress: "loopback",
      tls: "verify-full",
      tunnelFarEnd: { host: "localhost", port: 443 },
    },
    {
      name: "tunnel to a name the certificate does not carry",
      host: "127.0.0.1",
      port: secure.port,
      egress: "loopback",
      tls: "verify-full",
      tunnelFarEnd: { host: "db.example.test", port: 443 },
    },
    // A typed URL with no TLS mode stated is HTTPS, verified as require is.
    { name: "URL with no TLS mode stated", connectionString: `libsql://localhost:${secure.port}`, egress: "loopback" },
    // Through a tunnel the socket dials the host and port fields, the local forward, and the certificate is checked
    // against the far end's name. The URL names the far end on port 443, where no listener of this run answers, so a
    // dial of its authority past the tunnel would fail.
    {
      name: "URL through a tunnel",
      host: "127.0.0.1",
      port: secure.port,
      connectionString: "libsql://localhost:443",
      egress: "loopback",
      tls: "verify-full",
      tunnelFarEnd: { host: "localhost", port: 443 },
    },
    // An IPv6 literal is checked against the certificate's IP SAN without its brackets, however the connection wrote
    // it: a URL's authority, whose hostname keeps the brackets, a bracketed host field, a bare one, or a tunnel's far
    // end.
    {
      name: "IPv6 literal in a URL",
      connectionString: `libsql://[::1]:${secure6.port}`,
      egress: "loopback",
      tls: "verify-full",
    },
    { name: "bracketed IPv6 host", host: "[::1]", port: secure6.port, egress: "loopback", tls: "verify-full" },
    { name: "bare IPv6 host", host: "::1", port: secure6.port, egress: "loopback", tls: "verify-full" },
    {
      name: "tunnel to a bracketed IPv6 far end",
      host: "127.0.0.1",
      port: secure.port,
      egress: "loopback",
      tls: "verify-full",
      tunnelFarEnd: { host: "[::1]", port: 443 },
    },
  ];
}

beforeAll(async () => {
  secure = await startHranaServer(probe, material.server);
  secure6 = await startHranaServer(probe, material.server, "::1");
  plain = await startHranaServer(probe);
  const child = await bundleChild();
  const caDir = mkdtempSync(join(tmpdir(), "libsql-ca-"));
  dirs = [child.dir, caDir];
  const caFile = join(caDir, "ca.pem");
  writeFileSync(caFile, material.ca);
  for (const binary of binaries()) {
    // oxlint-disable-next-line no-await-in-loop -- one child at a time, so the listeners serve one runtime at once.
    untrusted.push(await runChild(binary, child.entry, cases(), { NODE_EXTRA_CA_CERTS: "" }));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    trusted.push(await runChild(binary, child.entry, cases(), { NODE_EXTRA_CA_CERTS: caFile }));
  }
}, 120_000);

afterAll(async () => {
  await secure.close();
  await secure6.close();
  await plain.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("TLS verification per declared mode, on Bun and every listed Node", () => {
  test("a Bun child and at least one Node child ran, each untrusted and trusted", () => {
    expect(untrusted[0]?.runtime.startsWith("bun ")).toBe(true);
    expect(untrusted.length).toBeGreaterThan(1);
    expect(trusted.map((run) => run.runtime)).toEqual(untrusted.map((run) => run.runtime));
  });

  test("a server whose certificate the runtime does not trust is refused on every mode but disable", () => {
    for (const { runtime, outcomes } of untrusted) {
      for (const mode of TLS_MODES) {
        const outcome = outcomes[mode];
        expect({ runtime, mode, ok: outcome?.ok, kind: outcome?.kind }).toEqual({
          runtime,
          mode,
          ok: false,
          kind: "connection",
        });
        expect(outcome?.message).toMatch(
          /^Failed to connect to libSQL: libSQL request failed: TLS connection to localhost:\d+ failed \([A-Z_]+\)$/,
        );
      }
      expect({ runtime, disable: outcomes.disable }).toEqual({ runtime, disable: { ok: true } });
    }
  });

  test("a server whose certificate the runtime trusts is admitted on every mode", () => {
    for (const { runtime, outcomes } of trusted) {
      for (const mode of [...TLS_MODES, "disable"]) {
        expect({ runtime, mode, outcome: outcomes[mode] }).toEqual({ runtime, mode, outcome: { ok: true } });
      }
    }
  });

  test("a certificate for another name is refused", () => {
    for (const { runtime, outcomes } of trusted) {
      const outcome = outcomes["another name"];
      expect({ runtime, ok: outcome?.ok, kind: outcome?.kind }).toEqual({ runtime, ok: false, kind: "connection" });
      expect(outcome?.message).toBe(
        `Failed to connect to libSQL: libSQL request failed: TLS connection to pinned.test:${secure.port} failed (ERR_TLS_CERT_ALTNAME_INVALID)`,
      );
    }
  });

  test("through a tunnel the name checked is the far end's", () => {
    for (const { runtime, outcomes } of trusted) {
      expect({ runtime, outcome: outcomes["tunnel to a name the certificate carries"] }).toEqual({
        runtime,
        outcome: { ok: true },
      });
      const refused = outcomes["tunnel to a name the certificate does not carry"];
      expect({ runtime, ok: refused?.ok, kind: refused?.kind }).toEqual({ runtime, ok: false, kind: "connection" });
      // The origin dialled is the local forward; the certificate was checked against the far end's name.
      expect(refused?.message).toBe(
        `Failed to connect to libSQL: libSQL request failed: TLS connection to 127.0.0.1:${secure.port} failed (ERR_TLS_CERT_ALTNAME_INVALID)`,
      );
    }
  });

  test("an IPv6 literal is checked against the certificate's IP SAN, bracketed or not", () => {
    const named = [
      "IPv6 literal in a URL",
      "bracketed IPv6 host",
      "bare IPv6 host",
      "tunnel to a bracketed IPv6 far end",
    ];
    for (const { runtime, outcomes } of trusted) {
      for (const name of named) {
        expect({ runtime, name, outcome: outcomes[name] }).toEqual({ runtime, name, outcome: { ok: true } });
      }
    }
  });

  test("a typed URL with no TLS mode stated is HTTPS, verified against the runtime's trust store", () => {
    for (const { runtime, outcomes } of untrusted) {
      const refused = outcomes["URL with no TLS mode stated"];
      expect({ runtime, ok: refused?.ok, kind: refused?.kind }).toEqual({ runtime, ok: false, kind: "connection" });
      expect(refused?.message).toMatch(
        /^Failed to connect to libSQL: libSQL request failed: TLS connection to localhost:\d+ failed \([A-Z_]+\)$/,
      );
    }
    for (const { runtime, outcomes } of trusted) {
      expect({ runtime, outcome: outcomes["URL with no TLS mode stated"] }).toEqual({ runtime, outcome: { ok: true } });
    }
  });

  test("through a tunnel a typed URL's authority is not dialled, and its far end's name is checked", () => {
    for (const { runtime, outcomes } of trusted) {
      expect({ runtime, outcome: outcomes["URL through a tunnel"] }).toEqual({ runtime, outcome: { ok: true } });
    }
  });
});
