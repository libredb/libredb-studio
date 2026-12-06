/**
 * The TLS a connection's SSL mode yields for both endpoints, read from the open's context: the legacy provider's mapping
 * through Studio's panel reader, which the package states as its own copy (`connection-options.ts`). The handshake
 * itself, the server name sent and the certificate checked on a real socket, is dial.test.ts's and
 * dial-runtimes.test.ts's.
 */
import { describe, expect, test } from "bun:test";
import { readConnectionOptions } from "../../src/connection-options";
import { DatabaseConfigError } from "../../src/errors";
import { rabbitmqConnection } from "../helpers/connection";

const PEM = "-----BEGIN CERTIFICATE-----\nnot parsed here\n-----END CERTIFICATE-----\n";

describe("the TLS of both endpoints", () => {
  test("require encrypts and verifies nothing, and every verify mode verifies", () => {
    const read = (mode: string, rejectUnauthorized?: boolean) =>
      readConnectionOptions(
        rabbitmqConnection({
          host: "mq.example",
          ssl: { mode: mode as "require", ...(rejectUnauthorized === undefined ? {} : { rejectUnauthorized }) },
        }),
      );
    // Plaintext only where the password may go in the clear: this machine.
    expect(readConnectionOptions(rabbitmqConnection({ ssl: { mode: "disable" } })).management.tls).toBeNull();
    expect(read("require").management.tls?.rejectUnauthorized).toBe(false);
    for (const mode of ["verify-system", "verify-ca", "verify-full"]) {
      const { management, amqp } = read(mode);
      expect(management.tls?.rejectUnauthorized).toBe(true);
      expect(amqp?.tls).toBe(management.tls);
    }
    // The panel's own box overrides the mode's default either way.
    expect(read("require", true).management.tls?.rejectUnauthorized).toBe(true);
    expect(read("verify-full", false).management.tls?.rejectUnauthorized).toBe(false);
  });

  test("both endpoints check the certificate against the host without its trailing dot", () => {
    const { management, amqp } = readConnectionOptions(
      rabbitmqConnection({ host: "broker.example.", ssl: { mode: "verify-full" } }),
    );
    expect(management.tls?.identity).toBe("broker.example");
    expect(amqp?.tls?.identity).toBe("broker.example");
    // The dialled host keeps the dot.
    expect(amqp?.host).toBe("broker.example.");
    expect(management.origin.host).toBe("broker.example.");
  });

  test("half a client pair is refused before any socket", () => {
    for (const half of [{ clientCert: PEM }, { clientKey: PEM }]) {
      let refusal: unknown;
      try {
        readConnectionOptions(rabbitmqConnection({ host: "mq.example", ssl: { mode: "verify-full", ...half } }));
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as Error).message).toBe("Invalid ssl.clientCert and ssl.clientKey: give both or neither");
    }
    const both = readConnectionOptions(
      rabbitmqConnection({ host: "mq.example", ssl: { mode: "verify-full", clientCert: PEM, clientKey: PEM } }),
    );
    expect(both.management.tls?.cert?.toString()).toBe(PEM);
    expect(both.management.tls?.key?.toString()).toBe(PEM);
  });
});
