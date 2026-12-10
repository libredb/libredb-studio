/**
 * The Kubernetes connection read from an open's context: the address, the API path, the TLS identity, the token, the
 * TLS material, the namespace list, the default namespace and both operator switches. Every refusal is a
 * `DatabaseConfigError` raised before any client exists, and none repeats the value it refuses, so the token never
 * reaches a sentence.
 *
 * Ported from Studio's tests/unit/db/kubernetes/connection-options.test.ts: each case reads the connection as the
 * legacy test wrote it (`kubernetesConnection`), handed on as an open's context (`openInput`); where the legacy test
 * set the process's environment, the open's declared environment carries the switch. The query timeout's range and the
 * tunnel's far end address are Studio's own before the package is called, so no case here reads them.
 */
import { describe, expect, test } from "bun:test";
import {
  apiPathRefusal,
  type ClusterEndpoint,
  parseNamespaceList,
  readClusterEndpoint,
  KUBERNETES_CONNECTION_SENTENCES as S,
} from "../../src/connection-options";
import { KUBERNETES_ALLOW_INSECURE_TLS, KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT } from "../../src/env-switches";
import { DatabaseConfigError } from "../../src/failures";
import {
  declaredEnv,
  kubernetesConnection,
  type OpenFacts,
  openInput,
  jwt,
  type TestConnection,
} from "../helpers/connection";

const CONTEXT: OpenFacts = { statementTimeoutMs: 30_000, studioVersion: "0.18.2" };

function read(connection: TestConnection, facts: OpenFacts = CONTEXT): ClusterEndpoint {
  return readClusterEndpoint(openInput(connection, facts));
}

function refusal(connection: TestConnection, facts: OpenFacts = CONTEXT): DatabaseConfigError {
  try {
    read(connection, facts);
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as DatabaseConfigError).kind).toBe("config");
    expect((error as DatabaseConfigError).message).not.toContain(jwt);
    return error as DatabaseConfigError;
  }
  throw new Error("expected a refusal, and the connection was accepted");
}

/** The open's facts with one operator switch set in its declared environment. */
const withSwitch = (name: string, value: string): OpenFacts => ({ ...CONTEXT, env: declaredEnv({ [name]: value }) });

describe("an accepted connection", () => {
  test("carries the origin, the bearer header, the user-agent, the default namespace and no path prefix", () => {
    const endpoint = read(kubernetesConnection());
    expect(endpoint.origin).toEqual({ scheme: "https", host: "api.example", port: 6443 });
    expect(endpoint.endpoint).toEqual({ host: "api.example", port: 6443 });
    expect(endpoint.headers).toEqual({
      authorization: `Bearer ${jwt}`,
      "user-agent": "libredb-studio/0.18.2 (kubernetes)",
    });
    expect(endpoint.apiPath).toBe("");
    expect(endpoint.defaultNamespace).toBe("default");
    expect(endpoint.namespaces).toBeUndefined();
    expect(endpoint.tls?.identity).toBe("api.example");
    expect(endpoint.tls?.rejectUnauthorized).toBe(true);
    expect(endpoint.maxSockets).toBe(4);
    expect(endpoint.callTimeoutMs).toBe(30_000);
    expect(endpoint.secretForms).toContain(jwt);
  });

  test("no token sends no authorization header; no version writes none", () => {
    const endpoint = read(kubernetesConnection({ password: "" }), { statementTimeoutMs: 1000 });
    expect(endpoint.headers).toEqual({ "user-agent": "libredb-studio (kubernetes)" });
    expect(endpoint.secretForms).toEqual([]);
  });

  test("an open handed no statement timeout keeps none, so the call's deadline alone bounds its requests", () => {
    expect(read(kubernetesConnection(), {}).callTimeoutMs).toBeUndefined();
    expect(read(kubernetesConnection(), { statementTimeoutMs: 1 }).callTimeoutMs).toBe(1);
  });

  test("an absent port is 6443", () => {
    expect(read(kubernetesConnection({ port: undefined })).origin.port).toBe(6443);
  });

  test("the API path keeps its segments and loses one trailing slash", () => {
    expect(read(kubernetesConnection({ apiPath: "/k8s/clusters/c-1/" })).apiPath).toBe("/k8s/clusters/c-1");
  });

  test("the TLS server name is the certificate identity", () => {
    const endpoint = read(kubernetesConnection({ tlsServerName: "kubernetes.default.svc" }));
    expect(endpoint.tls?.identity).toBe("kubernetes.default.svc");
    expect(endpoint.origin.host).toBe("api.example");
  });

  test("under an SSH tunnel the far end is the endpoint and the identity, the local forward is dialled", () => {
    const tunnelled = kubernetesConnection({
      host: "127.0.0.1",
      port: 40123,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "u", authMethod: "password" },
    });
    const endpoint = read(tunnelled, { ...CONTEXT, tunnelFarEnd: { host: "10.0.0.5", port: 6443 } });
    expect(endpoint.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 40123 });
    expect(endpoint.endpoint).toEqual({ host: "10.0.0.5", port: 6443 });
    expect(endpoint.tls?.identity).toBe("10.0.0.5");
  });

  test("the Default namespace and the Namespaces list are read, the default inside the list", () => {
    const endpoint = read(kubernetesConnection({ database: "shop", namespaces: "shop, web  ops" }));
    expect(endpoint.defaultNamespace).toBe("shop");
    expect(endpoint.namespaces).toEqual(["shop", "web", "ops"]);
  });

  test("a list of separators alone is no list", () => {
    expect(read(kubernetesConnection({ namespaces: " , " })).namespaces).toBeUndefined();
  });
});

describe("credentials", () => {
  test("anonymous is true over TLS with neither a token nor a client certificate, read from the fields alone", () => {
    const pair = { mode: "verify-full" as const, clientCert: crypto.randomUUID(), clientKey: crypto.randomUUID() };
    expect(read(kubernetesConnection()).anonymous).toBe(false);
    expect(read(kubernetesConnection({ password: "" })).anonymous).toBe(true);
    expect(read(kubernetesConnection({ password: undefined })).anonymous).toBe(true);
    expect(read(kubernetesConnection({ password: "", ssl: pair })).anonymous).toBe(false);
  });

  test("plain HTTP is never anonymous: the address is kubectl proxy, which signs in as the kubectl user", () => {
    const proxy = kubernetesConnection({ host: "127.0.0.1", port: 8001, password: "", ssl: { mode: "disable" } });
    expect(read(proxy, withSwitch(KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT, "true")).anonymous).toBe(false);
  });

  test("a Bearer prefix is refused with a sentence to remove it, in any case", () => {
    expect(refusal(kubernetesConnection({ password: `Bearer ${jwt}` })).message).toBe(S.bearerPrefix);
    expect(refusal(kubernetesConnection({ password: `bearer ${jwt}` })).message).toBe(S.bearerPrefix);
  });

  test("a token with CR, LF, a space or a non-ASCII character is refused, and the sentence never carries it", () => {
    for (const token of [`${jwt}\r`, `${jwt}\n`, `${jwt} x`, `${jwt}é`]) {
      expect(refusal(kubernetesConnection({ password: token })).message).toBe(S.tokenNotVisible);
    }
  });

  test("a field of the wrong type is refused naming the field", () => {
    const number = 5;
    expect(refusal(kubernetesConnection({ password: number })).message).toBe(
      "The connection's password must be a string; nothing was sent.",
    );
  });
});

describe("the API path", () => {
  test.each([
    "k8s/clusters/c-1",
    "//",
    "//k8s",
    "/k8s//c-1",
    "/k8s/./c-1",
    "/k8s/../c-1",
    "/k8s/%2Fc",
    "/k8s/%2f",
    "/k8s/%2E%2E",
    "/k8s?x=1",
    "/k8s#frag",
    "/k8s;x",
    "/k8s/c 1",
  ])("%s is refused by shape", (apiPath) => {
    expect(apiPathRefusal(apiPath)).toBe(S.apiPathShape);
    expect(refusal(kubernetesConnection({ apiPath })).message).toBe(S.apiPathShape);
  });

  test.each(["api", "apis", "proxy", "namespaces", "nodes", "services", "pods", "openapi", "version", "API"])(
    "a segment %s is refused as reserved",
    (segment) => {
      expect(apiPathRefusal(`/k8s/${segment}/c-1`)).toBe(S.apiPathReserved);
    },
  );

  test("Rancher's prefix is accepted", () => {
    expect(apiPathRefusal("/k8s/clusters/c-m-abc12")).toBeUndefined();
  });

  test("a lone / is the empty prefix, its one trailing / removed", () => {
    expect(apiPathRefusal("/")).toBeUndefined();
    expect(read(kubernetesConnection({ apiPath: "/" })).apiPath).toBe("");
  });
});

describe("names", () => {
  test("a TLS server name that is not a host name is refused", () => {
    expect(refusal(kubernetesConnection({ tlsServerName: "not a host" })).message).toBe(S.tlsServerName);
  });

  test.each(["Shop", "shop_1", "-shop", "a".repeat(64)])("a Default namespace %s is refused", (database) => {
    expect(refusal(kubernetesConnection({ database })).message).toBe(S.defaultNamespace);
  });

  test("a Namespaces entry that is not a label, and a repeat, are refused", () => {
    expect(parseNamespaceList("shop, Web")).toEqual({ refusal: S.namespacesShape });
    expect(parseNamespaceList("shop shop")).toEqual({ refusal: S.namespacesRepeat });
    expect(refusal(kubernetesConnection({ namespaces: "shop, Web" })).message).toBe(S.namespacesShape);
  });

  test("a Namespaces list of up to 1,000 entries is read; one more is refused with a sentence naming the cap", () => {
    const names = (count: number) => Array.from({ length: count }, (_unused, index) => `ns-${index}`).join(",");
    expect(parseNamespaceList(names(1_000))).toHaveLength(1_000);
    expect(parseNamespaceList(names(1_001))).toEqual({ refusal: S.namespacesTooMany });
    expect(S.namespacesTooMany).toBe(
      "Namespaces lists more than 1,000 namespaces, the most the tree shows; list fewer. Nothing was sent.",
    );
    expect(refusal(kubernetesConnection({ database: "ns-0", namespaces: names(1_001) })).message).toBe(
      S.namespacesTooMany,
    );
  });

  test("a default namespace outside a set list is refused, the empty field reading default", () => {
    expect(refusal(kubernetesConnection({ database: "ops", namespaces: "shop" })).message).toBe(S.defaultOutsideList);
    expect(refusal(kubernetesConnection({ namespaces: "shop" })).message).toBe(S.defaultOutsideList);
  });
});

describe("TLS and plain HTTP", () => {
  test("plain HTTP to a host that is not this machine is refused, with or without a token, flag or not", () => {
    const on = withSwitch(KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT, "true");
    expect(refusal(kubernetesConnection({ ssl: undefined }), on).message).toBe(S.plaintextRemote);
    expect(refusal(kubernetesConnection({ ssl: { mode: "disable" }, password: "" }), on).message).toBe(
      S.plaintextRemote,
    );
  });

  test("plain HTTP to this machine needs KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT", () => {
    const proxy = kubernetesConnection({ host: "127.0.0.1", port: 8001, ssl: undefined, password: "" });
    expect(refusal(proxy).message).toBe(S.plaintextLoopbackOff);
    const endpoint = read(proxy, withSwitch(KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT, "1"));
    expect(endpoint.origin).toEqual({ scheme: "http", host: "127.0.0.1", port: 8001 });
    expect(endpoint.tls).toBeNull();
  });

  test("plain HTTP under a tunnel is judged by the far end, never by the local forward it dials", () => {
    const forward = kubernetesConnection({ host: "127.0.0.1", port: 41_001, ssl: undefined, password: "" });
    const on = withSwitch(KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT, "true");
    expect(refusal(forward, { ...on, tunnelFarEnd: { host: "10.0.0.5", port: 8001 } }).message).toBe(S.plaintextRemote);
    const local = read(forward, { ...on, tunnelFarEnd: { host: "localhost", port: 8001 } });
    expect(local.origin).toEqual({ scheme: "http", host: "127.0.0.1", port: 41_001 });
  });

  test("require mode and a certificate check turned off need KUBERNETES_ALLOW_INSECURE_TLS", () => {
    expect(refusal(kubernetesConnection({ ssl: { mode: "require" } })).message).toBe(S.insecureTlsOff);
    expect(refusal(kubernetesConnection({ ssl: { mode: "verify-full", rejectUnauthorized: false } })).message).toBe(
      S.insecureTlsOff,
    );
    expect(
      read(kubernetesConnection({ ssl: { mode: "require" } }), withSwitch(KUBERNETES_ALLOW_INSECURE_TLS, "on")).tls
        ?.rejectUnauthorized,
    ).toBe(false);
  });

  test("require is the operator's to allow even where its settings ask for the certificate to be checked", () => {
    const required = kubernetesConnection({ ssl: { mode: "require", rejectUnauthorized: true } });
    expect(refusal(required).message).toBe(S.insecureTlsOff);
    expect(read(required, withSwitch(KUBERNETES_ALLOW_INSECURE_TLS, "true")).tls?.rejectUnauthorized).toBe(true);
  });

  test("verify-system without a CA verifies against the system store", () => {
    const endpoint = read(kubernetesConnection({ ssl: { mode: "verify-system" } }));
    expect(endpoint.tls?.rejectUnauthorized).toBe(true);
    expect(endpoint.tls?.ca).toBeUndefined();
  });

  test("a flag that is neither on nor off is refused naming it", () => {
    expect(
      refusal(kubernetesConnection({ ssl: { mode: "require" } }), withSwitch(KUBERNETES_ALLOW_INSECURE_TLS, "maybe"))
        .message,
    ).toBe("Invalid KUBERNETES_ALLOW_INSECURE_TLS: expected true or false.");
  });

  test("a client certificate without its key is refused by the shared TLS rule", () => {
    expect(refusal(kubernetesConnection({ ssl: { mode: "verify-full", clientCert: "x" } })).message).toBe(
      "Invalid ssl.clientCert and ssl.clientKey: give both or neither",
    );
  });
});

describe("the tunnel and the timeout", () => {
  // Studio decides the tunnel before the package is called, so the far end alone says a tunnel carries the connection.
  test("reads no sshTunnel: the far end alone says a tunnel was opened (FND-2 slice 5)", () => {
    for (const sshTunnel of [{ enabled: true }, { enabled: "yes" }, { enabled: false }, null, "on", []]) {
      const endpoint = read(kubernetesConnection({ sshTunnel }));
      expect(endpoint).toEqual(read(kubernetesConnection()));
    }
  });

  test("a host the shared rule refuses is refused with its sentence, as this provider's", () => {
    expect(refusal(kubernetesConnection({ host: "not a host" })).message).toBe(
      "Invalid host: expected a hostname, an IPv4 address or an IPv6 address",
    );
  });
});
