/**
 * Where the client's key pair comes from, and why there is no fallback (#1677 O-S4, section 6 item 5).
 *
 * MEASURED ON THE PRODUCT IMAGE: `ghcr.io/libredb/libredb-studio:0.18.2` runs as uid 1001 whose
 * passwd entry is `/nonexistent`; `os.homedir()` answers `/nonexistent`, the directory does not
 * exist, and a `mkdir` there fails EACCES. So the library's default PKI location does not merely
 * misbehave in production, it cannot be created.
 */
import { describe, expect, test } from "bun:test";
import { OpcuaConfigError } from "../../src/errors";
import { clientIdentitySource } from "../../src/pki";

// The PKI root itself is the host's decision since FND-2 slice 3: the manifest's state directory, resolved by Studio's
// host at each open (the variable, the default under Studio's data directory, the refusal of a relative value) and
// carried as it is by connection-options.ts, whose test holds that.

describe("the client's own identity", () => {
  test("a supplied certificate and key are the supplied case", () => {
    expect(
      clientIdentitySource({
        certificatePath: "/run/secrets/c.pem",
        privateKeyPath: "/run/secrets/k.pem",
      }),
    ).toBe("supplied");
  });

  test("neither supplied is the generated case", () => {
    expect(clientIdentitySource({})).toBe("generated");
    expect(clientIdentitySource({ certificatePath: "", privateKeyPath: "  " })).toBe("generated");
  });

  /** One without the other cannot open a secured channel, so it is a mistake rather than a default. */
  test("one without the other is refused", () => {
    expect(() => clientIdentitySource({ certificatePath: "/c.pem" })).toThrow(OpcuaConfigError);
    expect(() => clientIdentitySource({ privateKeyPath: "/k.pem" })).toThrow(/together or not at all/);
  });
});
