/**
 * What a connection is, and every refusal it makes before anything is dialled (#1677 section 4).
 */
import { describe, expect, test } from "bun:test";
import type { ConnectionFieldValues } from "@libredb/provider-sdk/calls";
import { hostEndpointAt, readHostEndpoint } from "@libredb/provider-sdk/net";
import {
  OPCUA_FORCED_ENDPOINT_DISCOVERY,
  OPCUA_HOST_PATH_NOT_ADMITTED,
  type OpcuaConnectionInput,
  type OpcuaConnectionOptions,
  readConnection as readInput,
} from "../../src/connection-options";
import { OpcuaConfigError } from "../../src/errors";
import { OPCUA_PKI_ROOT_MISSING, type OpcuaLibraryBridge, openReadOnlySession } from "../../src/session";
import { passThroughEgress } from "../helpers/egress";
import { declaredEnvironment } from "../helpers/environment";

/** The PKI root Studio's host resolves from the manifest's state directory and hands the open (`ctx.stateDirectory`). */
const PKI_ROOT = "/app/data/opcua-pki";

/** A record a test writes: the connection's fields and, under the open context's own names, what the host hands. */
type TestRecord = Record<string, unknown> & Pick<OpcuaConnectionInput, "admittedHostPaths" | "tunnelFarEnd">;

function connection(over: Record<string, unknown>): TestRecord {
  return { host: "opc.tcp://plc.ornek.net:4840/", ...over };
}

/**
 * The reader over the open context a record describes: its fields as `ctx.connection`, its `admittedHostPaths` and
 * `tunnelFarEnd` as the context's members of those names, and `pkiRoot` as `ctx.stateDirectory` where one is given,
 * in an environment that sets none of the variables the manifest declares.
 */
function readConnection(record: TestRecord, pkiRoot: string | undefined): OpcuaConnectionOptions {
  const { admittedHostPaths, tunnelFarEnd, ...fields } = record;
  return readInput({
    connection: fields as ConnectionFieldValues,
    env: declaredEnvironment(),
    ...(admittedHostPaths === undefined ? {} : { admittedHostPaths }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd }),
    ...(pkiRoot === undefined ? {} : { stateDirectory: pkiRoot }),
  });
}

describe("the endpoint", () => {
  test("host and port are read from the URL, which is the only address there is", () => {
    const options = readConnection(connection({}), PKI_ROOT);
    expect(options.host).toBe("plc.ornek.net");
    expect(options.port).toBe(4840);
    expect(options.endpointUrl).toBe("opc.tcp://plc.ornek.net:4840/");
  });

  test("a URL in another scheme is refused", () => {
    expect(() => readConnection(connection({ host: "http://plc/" }), PKI_ROOT)).toThrow(OpcuaConfigError);
  });

  test("an empty endpoint is refused", () => {
    expect(() => readConnection(connection({ host: "" }), PKI_ROOT)).toThrow(/needs an endpoint URL/);
  });
});

describe("the security mode", () => {
  /** The strongest mode is the default, because a weaker default would silently downgrade. */
  test("nothing said means SignAndEncrypt", () => {
    expect(readConnection(connection({}), PKI_ROOT).mode).toBe("SignAndEncrypt");
  });

  test("each of the three modes is taken as given", () => {
    for (const mode of ["None", "Sign", "SignAndEncrypt"] as const) {
      expect(readConnection(connection({ securityMode: mode }), PKI_ROOT).mode).toBe(mode);
    }
  });

  /** No default for an unknown mode: defaulting would weaken a connection meant to be secured. */
  test("a mode this does not know is refused rather than defaulted", () => {
    expect(() => readConnection(connection({ securityMode: "require" }), PKI_ROOT)).toThrow(
      /None, Sign or SignAndEncrypt/,
    );
    expect(() => readConnection(connection({ securityMode: "verify-full" }), PKI_ROOT)).toThrow(
      /must not fall back to None/,
    );
  });
});

describe("the security policy", () => {
  test("a typed policy URI is carried trimmed, and a blank one is absent rather than empty", () => {
    const policy = "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256";
    expect(readConnection(connection({ securityPolicyUri: `  ${policy}  ` }), PKI_ROOT).policyUri).toBe(policy);
    expect(readConnection(connection({ securityPolicyUri: "   " }), PKI_ROOT).policyUri).toBeUndefined();
    expect(readConnection(connection({}), PKI_ROOT).policyUri).toBeUndefined();
  });
});

describe("the identity", () => {
  test("no username is an anonymous session", () => {
    const options = readConnection(connection({}), PKI_ROOT);
    expect(options.identity).toBe("anonymous");
    expect(options.user).toBeUndefined();
  });

  test("a username is a username session", () => {
    const password = crypto.randomUUID();
    const options = readConnection(connection({ user: "okuyucu", password }), PKI_ROOT);
    expect(options.identity).toBe("username");
    expect(options.user).toBe("okuyucu");
  });

  test("a password with no username names no identity, and is refused", () => {
    const password = crypto.randomUUID();
    expect(() => readConnection(connection({ password }), PKI_ROOT)).toThrow(/names no identity/);
  });
});

describe("the pinned server certificate", () => {
  const PLC = "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a";

  test("an operator's paste is normalised however their tool printed it", () => {
    expect(
      readConnection(
        connection({
          // The same thumbprint as `PLC`, in the upper-case colon-separated form a certificate
          // dialog prints: what the operator actually has on their clipboard.
          serverCertificateThumbprint: PLC.toUpperCase().replace(/(..)(?=.)/g, "$1:"),
        }),
        PKI_ROOT,
      ).pinnedThumbprint,
    ).toBe(PLC);
  });

  test("no pin is no pin, rather than an empty one", () => {
    expect(
      readConnection(connection({ serverCertificateThumbprint: "  " }), PKI_ROOT).pinnedThumbprint,
    ).toBeUndefined();
  });

  test("something that is not a thumbprint is refused, with the form it should take", () => {
    expect(() => readConnection(connection({ serverCertificateThumbprint: "deadbeef" }), PKI_ROOT)).toThrow(
      /64 hexadecimal/,
    );
  });
});

describe("the PKI root and the client's own identity", () => {
  /**
   * THE ROOT IS THE ONE THE HOST HANDED THE OPEN. Studio's host resolves it from the manifest's state directory (the
   * variable, the default under the data directory, the refusal of a relative variable), so the reader carries it into
   * the options as it is and reads no environment; an open handed none carries none, and its session is refused by
   * name (`openReadOnlySession`).
   */
  test("the PKI root the provider was built with is carried into the options as it is, and none as none", () => {
    expect(readConnection(connection({}), PKI_ROOT).pkiRoot).toBe(PKI_ROOT);
    expect("pkiRoot" in readConnection(connection({}), undefined)).toBe(false);
  });

  test("the PKI root resolves from the declared state directory", () => {
    // Whatever absolute root the host resolved, the POSIX default under the data directory, a root with spaces, or a
    // Windows drive path, is the options' root byte for byte: the reader joins, normalises and resolves nothing.
    for (const root of ["/app/data/opcua-pki", "/srv/a b/opcua-pki", "C:\\ProgramData\\LibreDB\\opcua-pki"]) {
      expect(
        readInput({
          connection: connection({}) as ConnectionFieldValues,
          env: declaredEnvironment(),
          stateDirectory: root,
        }).pkiRoot,
      ).toBe(root);
    }
  });

  test("an open without a state directory is refused by name before any dial", async () => {
    // The host hands no state directory: the reader carries none, and the session refuses before the library is
    // asked for anything, GetEndpoints included, so no socket and no certificate store exists.
    const asked: string[] = [];
    const bridge = new Proxy({} as OpcuaLibraryBridge, {
      get: (_target, member) => () => {
        asked.push(String(member));
        throw new Error("the bridge was asked for something");
      },
    });
    const read = readInput({
      connection: connection({}) as ConnectionFieldValues,
      env: declaredEnvironment(),
      socketEgress: passThroughEgress(),
    });
    const refused = await openReadOnlySession(bridge, read).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect((refused as OpcuaConfigError).kind).toBe("config");
    expect((refused as Error).message).toBe(OPCUA_PKI_ROOT_MISSING);
    expect(asked).toEqual([]);
  });

  test("a certificate without its key is refused", () => {
    expect(() =>
      readConnection(
        connection({ clientCertificatePath: "/c.pem", admittedHostPaths: { clientCertificatePath: "/c.pem" } }),
        PKI_ROOT,
      ),
    ).toThrow(/together or not at all/);
  });

  test("both supplied is carried through", () => {
    const options = readConnection(
      connection({
        clientCertificatePath: "/run/secrets/c.pem",
        clientPrivateKeyPath: "/run/secrets/k.pem",
        admittedHostPaths: {
          clientCertificatePath: "/run/secrets/c.pem",
          clientPrivateKeyPath: "/run/secrets/k.pem",
        },
      }),
      PKI_ROOT,
    );
    expect(options.clientCertificatePath).toBe("/run/secrets/c.pem");
    expect(options.clientPrivateKeyPath).toBe("/run/secrets/k.pem");
  });

  /**
   * Studio's host hands a package no host path field in `ctx.connection`: it keeps them out of the declared values and
   * hands each set one in `ctx.admittedHostPaths` alone (`declaredValues` and `packageHostPaths` in Studio's
   * src/lib/provider-host/open-context.ts). So the identity is the admitted pair, read without the connection naming it.
   */
  test("the admitted pair is carried through when the connection holds no host path field, as the host hands it", () => {
    const options = readConnection(
      connection({
        admittedHostPaths: {
          clientCertificatePath: "/run/secrets/c.pem",
          clientPrivateKeyPath: "/run/secrets/k.pem",
        },
      }),
      PKI_ROOT,
    );
    expect([options.clientCertificatePath, options.clientPrivateKeyPath]).toEqual([
      "/run/secrets/c.pem",
      "/run/secrets/k.pem",
    ]);
  });

  test("an admitted certificate without an admitted key is refused, as the host hands them", () => {
    for (const admitted of [{ clientCertificatePath: "/c.pem" }, { clientPrivateKeyPath: "/k.pem" }]) {
      expect(() => readConnection(connection({ admittedHostPaths: admitted }), PKI_ROOT)).toThrow(
        /together or not at all/,
      );
    }
  });

  /**
   * The certificate and key are files on Studio's own host, so Studio's host admits them before the open and hands
   * them as `ctx.admittedHostPaths`; the reader hands the library the paths the host admitted, and refuses by name a
   * connection that names one the host never admitted.
   */
  test("a certificate and key the factory did not admit are refused by name", () => {
    const both = { clientCertificatePath: "/run/secrets/c.pem", clientPrivateKeyPath: "/run/secrets/k.pem" };
    const cases: [Record<string, string> | undefined, string][] = [
      [undefined, "clientCertificatePath"],
      [{ clientCertificatePath: "/run/secrets/c.pem" }, "clientPrivateKeyPath"],
      [{ clientPrivateKeyPath: "/run/secrets/k.pem" }, "clientCertificatePath"],
    ];
    for (const [admitted, field] of cases) {
      const record = connection(admitted === undefined ? both : { ...both, admittedHostPaths: admitted });
      let refused: unknown = null;
      try {
        readConnection(record, PKI_ROOT);
      } catch (error) {
        refused = error;
      }
      expect([field, refused instanceof OpcuaConfigError]).toEqual([field, true]);
      expect((refused as Error).message).toBe(`${field}: ${OPCUA_HOST_PATH_NOT_ADMITTED}`);
    }
  });

  test("a client certificate or key path the host did not admit is refused by name", () => {
    // The kind is the contract's config, and the sentence names the field, never the path the connection holds.
    let refused: unknown = null;
    try {
      readConnection(
        connection({
          clientCertificatePath: "/run/secrets/c.pem",
          clientPrivateKeyPath: "/run/secrets/k.pem",
          admittedHostPaths: { clientCertificatePath: "/run/secrets/c.pem", clientPrivateKeyPath: undefined },
        }),
        PKI_ROOT,
      );
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect((refused as OpcuaConfigError).kind).toBe("config");
    expect((refused as Error).message).toBe(`clientPrivateKeyPath: ${OPCUA_HOST_PATH_NOT_ADMITTED}`);
    expect((refused as Error).message).not.toContain("/run/secrets");
  });

  test("the options carry the admitted absolute paths, not the record's spelling", () => {
    const options = readConnection(
      connection({
        clientCertificatePath: "pki/c.pem",
        clientPrivateKeyPath: "pki/k.pem",
        admittedHostPaths: {
          clientCertificatePath: "/srv/studio/pki/c.pem",
          clientPrivateKeyPath: "/srv/studio/pki/k.pem",
        },
      }),
      PKI_ROOT,
    );
    expect(options.clientCertificatePath).toBe("/srv/studio/pki/c.pem");
    expect(options.clientPrivateKeyPath).toBe("/srv/studio/pki/k.pem");
  });

  test("an absent or empty path needs no admission, and none is carried", () => {
    for (const empty of [undefined, null, ""]) {
      const options = readConnection(
        connection({ clientCertificatePath: empty, clientPrivateKeyPath: empty }),
        PKI_ROOT,
      );
      expect(["clientCertificatePath" in options, "clientPrivateKeyPath" in options]).toEqual([false, false]);
    }
  });

  /**
   * ONE RULE FOR WHAT A SET PATH IS: the pair check (`clientIdentitySource`) reads a path of white space alone as no path,
   * so the admission reads it the same way, and a connection holding such a pair opens with the generated identity
   * rather than being refused for a file it names none of.
   */
  test("a path of white space alone is no path, for the pair check and the admission alike", () => {
    const options = readConnection(connection({ clientCertificatePath: "  ", clientPrivateKeyPath: "\t" }), PKI_ROOT);
    expect(["clientCertificatePath" in options, "clientPrivateKeyPath" in options]).toEqual([false, false]);
  });
});

/**
 * THE DIALOG'S OWN FIELD, and the SSL panel's is not read at all.
 *
 * Measured before this test existed: the dialog wrote `securityMode`, this reader read `sslMode`,
 * and a reader who chose **None** got a SignAndEncrypt dial and a refusal that blamed the server
 * for offering no SignAndEncrypt endpoint. The shared SSL panel is not offered for this engine
 * either (`showSslPanel: false`), so its vocabulary never reaches here.
 */
describe("the field the dialog writes", () => {
  test("the SSL panel's own mode is ignored, whatever it says", () => {
    const withSslMode = readConnection(
      connection({
        securityMode: "None",
        sslMode: "verify-full",
        ssl: { mode: "require" },
      }),
      PKI_ROOT,
    );
    expect(withSslMode.mode).toBe("None");
    // And with no security mode at all, the provider's own default stands.
    expect(readConnection(connection({ sslMode: "require" }), PKI_ROOT).mode).toBe("SignAndEncrypt");
  });
});

/**
 * A PIN ON A `None` CHANNEL IS REFUSED, because this provider measured that it cannot be enforced
 * there and then enforced it anyway. `security.ts` records the measurement: with a strict
 * certificate manager a None connect succeeds and `checkCertificate` is never called, so the trust
 * list is never consulted - and the thumbprint the pin is compared against came from an unsigned
 * GetEndpoints reply, which any host answering on that address can write.
 *
 * Measured before the refusal: `None` + the right pin opened a session and `None` + a wrong pin was
 * refused by name, which teaches an operator that the pin is protecting them - while the dialog's
 * own hint and the guide both say a certificate cannot be pinned on a None channel.
 */
describe("a pin and the mode it is pinned on", () => {
  const PIN = "b9432ed131e30092d2a0619284763a403c33fc3929546728864b27b475c9529a";

  test("a pin on None is refused, and the sentence names both ways out", () => {
    expect(() =>
      readConnection(connection({ securityMode: "None", serverCertificateThumbprint: PIN }), PKI_ROOT),
    ).toThrow(/cannot be enforced on a None channel/);
    expect(() =>
      readConnection(connection({ securityMode: "None", serverCertificateThumbprint: PIN }), PKI_ROOT),
    ).toThrow(/Choose Sign or Sign and Encrypt[\s\S]*or clear the pin/);
  });

  test.each(["Sign", "SignAndEncrypt"])("a pin on %s is carried, because there it means something", (mode) => {
    const read = readConnection(connection({ securityMode: mode, serverCertificateThumbprint: PIN }), PKI_ROOT);
    expect(read.pinnedThumbprint).toBe(PIN);
  });

  /** And None with no pin is still allowed: the refusal is about the PAIR, not about the mode. */
  test("None with no pin is unchanged", () => {
    const read = readConnection(connection({ securityMode: "None" }), PKI_ROOT);
    expect(read.mode).toBe("None");
    expect(read.pinnedThumbprint).toBeUndefined();
  });
});

describe("the tunnel", () => {
  test("an enabled tunnel is carried, because the plaintext rule reads it", () => {
    // The far end is the endpoint URL's own host and port, the address the forward was opened for.
    const farEnd = {
      tunnelFarEnd: { host: "plc.example.net", port: 4840 },
    };
    expect(readConnection(connection({ sshTunnel: { enabled: true }, ...farEnd }), PKI_ROOT).tunnelled).toBe(true);
    expect(readConnection(connection({ sshTunnel: { enabled: false } }), PKI_ROOT).tunnelled).toBe(false);
    expect(readConnection(connection({}), PKI_ROOT).tunnelled).toBe(false);
  });

  // Studio's host decides the tunnel before any open and refuses one that is on and was not opened, so the far end
  // alone says a tunnel carries the connection.
  test("reads tunnelled from the far end alone, never from sshTunnel (FND-2 slice 5)", () => {
    for (const sshTunnel of [{ enabled: true }, { enabled: "yes" }, null, "on"]) {
      const read = readConnection(connection({ sshTunnel }), PKI_ROOT);
      expect(read.tunnelled).toBe(false);
      expect(read.endpointUrl).toBe(readConnection(connection({}), PKI_ROOT).endpointUrl);
    }
  });
});

/**
 * A TUNNEL MOVES THE ADDRESS BEFORE A PROVIDER SEES IT, and for this engine the address is a URL.
 *
 * The manifest states that `host` holds an endpoint URL (`connection.hostEndpoint`), so Studio's host reads that URL
 * with the SDK's reader, opens the forward for the URL's own host and port, and hands the open `host` as the same URL at
 * the forward's local end, its scheme and path kept, with the URL's host and port as `tunnelFarEnd`. The package dials
 * the URL it is handed and never reads the far end as one.
 */
describe("the endpoint URL through a tunnel", () => {
  const SCHEMES = [{ scheme: "opc.tcp", defaultPort: 4840 }];

  /**
   * THE FIXTURE IS BUILT THE WAY THE HOST BUILDS THE CONTEXT, and that is the whole point of this block: the first
   * attempt at this read the two addresses the wrong way round, and a test whose fixture inverted them agreed with it.
   * `host` is the typed URL at the forward's local end, written by the SDK function Studio's host calls for it
   * (`hostEndpointAt`, which core's `hostAtLocalEnd` calls), `port` the local port, and `tunnelFarEnd` the URL's own
   * host and port, the address the forward was opened for.
   */
  function tunnelled(typedUrl: string, farEnd?: { host: string; port: number }): TestRecord {
    const refusal = (message: string): Error => new Error(message);
    const typed = readHostEndpoint(typedUrl, SCHEMES, refusal);
    return {
      ...connection({
        host: hostEndpointAt(typed, "127.0.0.1", 57_321, refusal),
        port: 57_321,
        sshTunnel: { enabled: true },
      }),
      tunnelFarEnd: farEnd ?? { host: typed.host, port: typed.port },
    };
  }

  test("the local end is dialled, and the scheme and path the reader typed are kept", () => {
    const read = readConnection(tunnelled("opc.tcp://plc.example.net:4840/milo"), PKI_ROOT);
    expect(read.endpointUrl).toBe("opc.tcp://127.0.0.1:57321/milo");
    expect(read.host).toBe("127.0.0.1");
    expect(read.port).toBe(57_321);
    expect(read.tunnelled).toBe(true);
  });

  test("a URL with no path keeps none, so the dialled address is the bare authority", () => {
    const read = readConnection(tunnelled("opc.tcp://plc.example.net:4840"), PKI_ROOT);
    expect(read.endpointUrl).toBe("opc.tcp://127.0.0.1:57321");
  });

  /**
   * The far end is the URL's bare host and port, which is no URL, so a package that parsed it as one refused every
   * tunnelled open; and `port` is read nowhere, since the URL the host hands carries the local port itself.
   */
  test("the far end is never read as the endpoint: the URL the host hands at the tunnel's local end is the one dialled", () => {
    const handed = tunnelled("opc.tcp://plc.example.net:4840/milo");
    for (const farEnd of [
      { host: "plc.example.net", port: 4840 },
      { host: "not a url", port: 1 },
    ]) {
      const read = readConnection({ ...handed, tunnelFarEnd: farEnd }, PKI_ROOT);
      expect({ endpointUrl: read.endpointUrl, host: read.host, port: read.port, tunnelled: read.tunnelled }).toEqual({
        endpointUrl: "opc.tcp://127.0.0.1:57321/milo",
        host: "127.0.0.1",
        port: 57_321,
        tunnelled: true,
      });
    }
    const { port: _port, ...portless } = handed;
    expect(readConnection(portless, PKI_ROOT).port).toBe(57_321);
  });

  /** The control: with no tunnel, the typed URL is dialled unchanged. */
  test("without a tunnel nothing is rebuilt", () => {
    const read = readConnection(connection({ host: "opc.tcp://plc.example.net:4840/milo" }), PKI_ROOT);
    expect(read.endpointUrl).toBe("opc.tcp://plc.example.net:4840/milo");
    expect(read.host).toBe("plc.example.net");
  });
});

/*
 * THE LIBRARY'S OWN ENVIRONMENT CAN SEND A SOCKET AROUND THE EGRESS SERVICE. With
 * `NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY` set, node-opcua-client fetches the server's certificate before every
 * connect of a client that holds none, the package's GetEndpoints dial included, through a temporary client of its own
 * that takes no transport factory (`fetchServerCertificate`). The package cannot hand that dial a certificate, since it
 * is the dial that reads one, so the open is refused by name, before anything is dialled. The variable is read through
 * the call's declared environment, with the library's own rule: a number other than zero at the start of the value.
 */
describe("the library's environment", () => {
  const VARIABLE = "NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY";

  function readIn(values: Record<string, string | undefined>): OpcuaConnectionOptions {
    return readInput({
      connection: connection({}) as ConnectionFieldValues,
      env: declaredEnvironment(values),
      stateDirectory: PKI_ROOT,
      socketEgress: passThroughEgress(),
    });
  }

  test.each(["1", "2", " 1", "1 yes", "-1"])(
    "an environment that forces the library to discover endpoints is refused by name before any dial: %p",
    (value) => {
      const refused = (() => {
        try {
          readIn({ [VARIABLE]: value });
          return undefined;
        } catch (error) {
          return error;
        }
      })();
      expect(refused).toBeInstanceOf(OpcuaConfigError);
      expect((refused as Error).message).toBe(OPCUA_FORCED_ENDPOINT_DISCOVERY);
      expect((refused as Error).message).toContain(VARIABLE);
    },
  );

  test.each([undefined, "", "0", "no", "yes"])(
    "a value the library reads as no number or zero forces nothing, so the connection is read: %p",
    (value) => {
      expect(readIn({ [VARIABLE]: value }).endpointUrl).toBe("opc.tcp://plc.ornek.net:4840/");
    },
  );
});
