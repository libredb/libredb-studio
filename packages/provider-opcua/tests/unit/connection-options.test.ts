/**
 * What a connection is, and every refusal it makes before anything is dialled (#1677 section 4).
 */
import { describe, expect, test } from "bun:test";
import type { ConnectionFieldValues } from "@libredb/provider-sdk/calls";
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
    // The far end carries the pair the reader typed, so for this engine its `host` is the endpoint URL.
    const farEnd = {
      tunnelFarEnd: { host: "opc.tcp://plc.example.net:4840", port: 4840 },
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
 * A TUNNEL REWRITES THE ADDRESS BEFORE A PROVIDER SEES IT, and for this engine the address is a URL.
 *
 * Studio's host replaces `host` with the local end and hands the real pair as `tunnelFarEnd`. Measured before this
 * was handled: `host` became a bare `127.0.0.1`, which is no
 * URL, and every tunnelled connection was refused with "An endpoint URL reads opc.tcp://host:port/path".
 */
describe("the endpoint URL through a tunnel", () => {
  /**
   * THE FIXTURE IS BUILT THE WAY THE HOST BUILDS THE CONTEXT, and that is the whole point of this block:
   * the first attempt at this read the two addresses the wrong way round, and a test whose fixture
   * inverted them agreed with it. Studio's host hands an open `host`/`port` of the forward's LOCAL end
   * and `tunnelFarEnd` holding the connection's own `host`/`port` as the reader typed them - which for
   * this engine means the far end's `host` IS the endpoint URL, because the forward is opened for the
   * connection's own host and port.
   */
  function tunnelled(typedUrl: string, over: Record<string, unknown> = {}): TestRecord {
    return {
      ...connection({
        host: "127.0.0.1",
        port: 57_321,
        sshTunnel: { enabled: true },
        ...over,
      }),
      tunnelFarEnd: { host: typedUrl, port: 4840 },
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

  test("the reader's own URL is still validated, so a wrong scheme says so", () => {
    expect(() => readConnection(tunnelled("https://plc.example.net:4840/"), PKI_ROOT)).toThrow(/opc.tcp:\/\/ only/);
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
