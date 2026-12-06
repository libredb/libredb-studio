/**
 * Prometheus error mapping (#1085, section 5.5)
 *
 * Every category of the transport contract, and an engine errorType this build does not know, mapped to the package's
 * error classes, each the contract kind Studio answers it as. The transport errors are built directly here: the
 * transport's own tests pin how each category arises, and this file pins only what each one becomes.
 *
 * The legacy mapping built Studio's classes, which carried the statement, the deadline, the host and the port beside
 * the message; a package's failure reaches Studio as its kind and its message, so those members are not carried. What
 * is not a transport error is passed on as it is: the package's own failures, a refusal of the call's egress service,
 * which is Studio's own answer, and a defect, which no fixed sentence may disguise.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { redirectSentence } from "@libredb/provider-sdk/net";
import { toPrometheusFailure } from "../../src/errors";
import { authorizationFor, RESPONSE_BYTE_CAP } from "../../src/http-transport";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  type PrometheusFailure,
  QueryCancelledError,
  QueryError,
  TimeoutError,
} from "../../src/kinds";
import { prometheusFailures, tunnelCertificateSentence } from "../../src/transport-failures";
import { type PrometheusErrorDetail, PrometheusTransportError } from "../../src/transport";

function transportFailure(
  category: string,
  message = `the ${category} sentence`,
  detail: PrometheusErrorDetail = {},
): PrometheusTransportError {
  return new PrometheusTransportError(category, message, detail);
}

type ErrorClass = new (...args: never[]) => PrometheusFailure;

describe("the class each category becomes (5.5)", () => {
  test.each<[string, string, ErrorClass, string]>([
    ["bad_data", "QueryError", QueryError, "query"],
    ["execution", "QueryError", QueryError, "query"],
    ["unmeasurable", "QueryError", QueryError, "query"],
    ["unserved", "QueryError", QueryError, "query"],
    ["not_found", "QueryError", QueryError, "query"],
    ["not_acceptable", "QueryError", QueryError, "query"],
    ["timeout", "TimeoutError", TimeoutError, "timeout"],
    ["deadline", "TimeoutError", TimeoutError, "timeout"],
    ["canceled", "QueryCancelledError", QueryCancelledError, "cancelled"],
    ["aborted", "QueryCancelledError", QueryCancelledError, "cancelled"],
    ["unavailable", "ConnectionError", ConnectionError, "connection"],
    ["internal", "ConnectionError", ConnectionError, "connection"],
    ["network", "ConnectionError", ConnectionError, "connection"],
    ["protocol", "ConnectionError", ConnectionError, "connection"],
    ["unauthorized", "AuthenticationError", AuthenticationError, "authentication"],
    ["credential", "DatabaseConfigError", DatabaseConfigError, "config"],
  ])("%s becomes a %s, its message carried verbatim", (category, name, errorClass, kind) => {
    const original = transportFailure(category);

    const mapped = toPrometheusFailure(original);

    expect(mapped).toBeInstanceOf(errorClass);
    expect((mapped as PrometheusFailure).name).toBe(name);
    expect((mapped as PrometheusFailure).message).toBe(original.message);
    expect((mapped as PrometheusFailure).kind as string).toBe(kind);
  });
});

describe("a refused credential (#1085 S3)", () => {
  test("is a DatabaseConfigError whose message is the transport's own, which never holds the value", () => {
    const marker = randomUUID();
    let refusal: unknown;
    try {
      authorizationFor({ user: "reader", password: `pw\n${marker}` });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(PrometheusTransportError);

    const mapped = toPrometheusFailure(refusal) as DatabaseConfigError;

    expect(mapped).toBeInstanceOf(DatabaseConfigError);
    expect(mapped.message).toBe((refusal as PrometheusTransportError).message);
    // The control: the message names the field, so the absences below are of the value, not of a message.
    expect(mapped.message).toContain("password or token");
    expect(mapped.message).not.toContain(marker);
    expect(mapped.message).not.toContain(Buffer.from(`reader:pw\n${marker}`, "utf8").toString("base64"));
  });
});

describe("anything that is not a transport error", () => {
  test("a failure of the package's own classes passes through as the same object", () => {
    const configError = new DatabaseConfigError("The host is not a hostname or an IP literal");
    const queryError = new QueryError("already mapped");

    expect(toPrometheusFailure(configError)).toBe(configError);
    expect(toPrometheusFailure(queryError)).toBe(queryError);
  });

  test("the ConnectionError the transport's redirect refusal is built as passes through as the same object (#1085 S2)", () => {
    const sentence = redirectSentence(
      307,
      "https://login.example.com/sso?token=abc",
      "http://prom.internal:9090/api/v1/rules",
    );
    const refusal = prometheusFailures(undefined).failure("redirect", sentence as string);
    // The control: the SDK named the status and the target origin, and neither the target's path nor its query, so
    // what passes through below is that refusal and not a message this file built.
    expect(refusal).toBeInstanceOf(ConnectionError);
    expect(refusal.message).toContain("HTTP 307");
    expect(refusal.message).toContain("https://login.example.com");
    expect(refusal.message).not.toContain("/sso");
    expect(refusal.message).not.toContain("token=abc");

    expect(toPrometheusFailure(refusal)).toBe(refusal);
  });

  test("any other value passes through as itself: an egress refusal is Studio's own answer, and a defect is never disguised", () => {
    const egressRefusal = new Error("refused by the egress rule");
    const defect = new TypeError("a defect in the package");
    const thrown = "a thrown string";

    expect(toPrometheusFailure(egressRefusal)).toBe(egressRefusal);
    expect(toPrometheusFailure(defect)).toBe(defect);
    expect(toPrometheusFailure(thrown)).toBe(thrown);
  });
});

describe("the messages built here (#1085 S5 and #1085 S8)", () => {
  test("a TLS failure is named once by its Node error code, from the message request.ts sends", () => {
    const tls = transportFailure("tls", "The TLS connection failed (DEPTH_ZERO_SELF_SIGNED_CERT)", {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });

    const mapped = toPrometheusFailure(tls) as ConnectionError;

    expect(mapped).toBeInstanceOf(ConnectionError);
    expect(mapped.message).toBe(
      "The TLS connection to the server failed (DEPTH_ZERO_SELF_SIGNED_CERT). The request was not retried over plain HTTP.",
    );
    expect(mapped.message.split("DEPTH_ZERO_SELF_SIGNED_CERT")).toHaveLength(2);
  });

  test("a TLS failure whose message already names the code in another form still names it once", () => {
    const tls = transportFailure("tls", "DEPTH_ZERO_SELF_SIGNED_CERT: self-signed certificate", {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });

    const mapped = toPrometheusFailure(tls) as ConnectionError;

    expect(mapped).toBeInstanceOf(ConnectionError);
    expect(mapped.message).toBe(
      "The TLS connection to the server failed (DEPTH_ZERO_SELF_SIGNED_CERT). The request was not retried over plain HTTP.",
    );
  });

  test("a TLS failure with no code keeps the transport's message", () => {
    const mapped = toPrometheusFailure(transportFailure("tls", "the handshake was reset", {})) as ConnectionError;

    expect(mapped).toBeInstanceOf(ConnectionError);
    expect(mapped.message).toBe(
      "The TLS connection to the server failed: the handshake was reset. The request was not retried over plain HTTP.",
    );
  });

  test("through an SSH tunnel, a certificate that does not name the far end is worded naming it", () => {
    const farEnd = "prometheus.far.test";
    const mapped = toPrometheusFailure(
      transportFailure("tls", tunnelCertificateSentence(farEnd), {}),
    ) as ConnectionError;

    expect(mapped).toBeInstanceOf(ConnectionError);
    // The legacy provider's sentence, byte for byte.
    expect(mapped.message).toBe(
      `The TLS connection to the server failed: the server's certificate does not name ${farEnd}, the host the SSH ` +
        "tunnel forwards to (ERR_TLS_CERT_ALTNAME_INVALID). The request was not retried over plain HTTP.",
    );
  });

  test("an answer past the byte cap names the cap and says how to ask for less", () => {
    const tooLarge = transportFailure("too_large", "past the cap", { limitBytes: RESPONSE_BYTE_CAP });

    const mapped = toPrometheusFailure(tooLarge) as QueryError;

    expect(mapped).toBeInstanceOf(QueryError);
    expect(mapped.message).toBe(
      `The server's answer passed the ${RESPONSE_BYTE_CAP.toLocaleString("en-US")}-byte response cap and was not ` +
        "read to the end. Ask for less: a narrower range, a larger step, or fewer series.",
    );
  });

  test("an answer past a cap it was not told still says how to ask for less", () => {
    const mapped = toPrometheusFailure(transportFailure("too_large", "past the cap", {})) as QueryError;

    expect(mapped).toBeInstanceOf(QueryError);
    expect(mapped.message).toBe(
      "The server's answer passed the response cap and was not read to the end. Ask for less: a narrower range, " +
        "a larger step, or fewer series.",
    );
  });
});
