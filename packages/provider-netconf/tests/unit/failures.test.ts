/**
 * Which failure reaches the user, and dressed as what (src/failures.ts, specification 11.2).
 *
 * The legacy table was written before anything called those paths and said so. Giving it a caller is what produced
 * the measurement this file pins: through Studio's route, an unreachable address and a handshake that timed out both
 * answered HTTP 500 `INTERNAL_ERROR`, logged "Unhandled error", for facts the network decided. The package classes
 * below carry the contract kinds that turn those into a connection failure.
 *
 * Both directions, per row: the class it becomes AND that an unnamed error does NOT become one. The dial's sentences
 * are the package's own fixed ones (src/auth.ts), so the device is always named in front of them.
 */
import { test } from "bun:test";
import { ENDED_SENTENCE, HANDSHAKE_TIMEOUT_SENTENCE, UNREACHABLE_SENTENCE } from "../../src/auth";
import { DialError } from "../../src/dial";
import { asPackageError } from "../../src/failures";
import {
  AuthenticationError,
  CancelledError,
  ConnectionError,
  DatabaseConfigError,
  QueryError,
  TimeoutError,
} from "../../src/kinds";
import { XmlReaderError } from "../../src/reader-port";
import { NetconfSessionError } from "../../src/session";
import { expectBe, expectTruthy } from "../helpers/assertions";

const TARGET = { host: "192.0.2.10", port: 830 } as const;

test("a socket or transport failure is the connection's, and the sentence names the address", () => {
  for (const message of [UNREACHABLE_SENTENCE, `${UNREACHABLE_SENTENCE} (ECONNREFUSED)`, ENDED_SENTENCE]) {
    const given = asPackageError(new DialError({ kind: "transport", message }), TARGET);
    expectTruthy(given instanceof ConnectionError);
    // The address is the half the dial's fixed sentence leaves out.
    expectBe(given.message, `192.0.2.10:830: ${message}`);
  }
});

test("a handshake that ran out of its own time is the connection's timeout, naming the address", () => {
  const given = asPackageError(new DialError({ kind: "timeout", message: HANDSHAKE_TIMEOUT_SENTENCE }), TARGET);
  expectTruthy(given instanceof TimeoutError);
  expectBe(given.message, `192.0.2.10:830: ${HANDSHAKE_TIMEOUT_SENTENCE}`);
});

test("a pin that cannot be read is the settings' fault, because nothing was sent", () => {
  const given = asPackageError(
    new DialError({ kind: "configuration", reason: "pin-unreadable", message: "paste the SHA256: line" }),
    TARGET,
  );
  expectTruthy(given instanceof DatabaseConfigError);
});

test("a host key that does not match the pin is the connection's, not the credential's", () => {
  const given = asPackageError(
    new DialError({ kind: "host-key", message: "this device's key is not the pinned one", expected: "a", seen: "b" }),
    TARGET,
  );
  expectTruthy(given instanceof ConnectionError);
  expectBe(given.message, "192.0.2.10:830: this device's key is not the pinned one");
});

test("a refused credential is the credential's", () => {
  const given = asPackageError(new DialError({ kind: "refused", message: "authentication failed" }), TARGET);
  expectTruthy(given instanceof AuthenticationError);
  // The one sentence, with no address and no detail.
  expectBe(given.message, "authentication failed");
});

test("a session that ended is the connection's, because it spoils every read still on that session", () => {
  const given = asPackageError(new NetconfSessionError({ reason: "closed-by-peer" }), TARGET);
  expectTruthy(given instanceof ConnectionError);
});

test("a message the reader refused is this read's alone", () => {
  const given = asPackageError(new XmlReaderError({ kind: "doctype" }), TARGET);
  expectTruthy(given instanceof QueryError);
});

/**
 * THE ROWS WITH NO CONVERSION, and they are the ones that make the others mean something.
 *
 * A `TypeError` is not a fact about the device. Dressing it as one sends a reader to the device for
 * a defect of ours, so it is returned as the SAME OBJECT - asserted by identity, which a
 * re-wrapping would break even if the message survived. The call's own stop and a refused field
 * are package failures already, and the egress service's refusal is Studio's, so each passes as itself.
 */
test("an error of our own is raised unchanged, by identity", () => {
  const ours = new TypeError("undefined is not an object");
  expectBe(asPackageError(ours, TARGET), ours);
  expectBe(asPackageError(ours), ours);
  for (const already of [
    new TimeoutError("the call's deadline"),
    new CancelledError("the caller's stop"),
    new DatabaseConfigError("a refused field"),
    new Error("Studio's own egress refusal."),
  ]) {
    expectBe(asPackageError(already, TARGET), already);
  }
});

test("through a tunnel the sentence names the device at the far end", () => {
  const given = asPackageError(new DialError({ kind: "transport", message: UNREACHABLE_SENTENCE }), {
    host: "router.lab.example",
    port: 830,
  });
  expectBe((given as Error).message, `router.lab.example:830: ${UNREACHABLE_SENTENCE}`);
});
