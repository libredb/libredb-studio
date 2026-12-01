/**
 * SNMP's own composed egress refusal: its case of the shared test tests/security/provider-egress-decision.test.ts ("a
 * guarded provider is built with the egress decision core took (FND-2 slice 2b)"), moved here with its title, describe
 * path, inputs and assertions kept, and that file's restore of DB_HTTP_BLOCK_PRIVATE_HOSTS copied. The rule over every
 * guarded engine stays in that file (the decision walk over each census module's `egressGuarded`), and the refused name
 * lookup over every socket dial in tests/unit/db/http/socket-egress.test.ts and tests/security/package-egress-dial.test.ts.
 * SNMP's switch removes tests/unit/db/snmp/ whole and names the title here in its case table.
 *
 * The listener is a UDP socket bound on 127.0.0.1, which binds and receives alike on Linux, macOS and Windows; the case
 * holds that nothing reaches it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST } from "@/lib/db/http/egress-policy";
import type { DatabaseConnection } from "@/lib/db/types";
import { FIXTURE_COMMUNITY } from "../../../fixtures/snmp/identity";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

describe("a guarded provider is built with the egress decision core took (FND-2 slice 2b)", () => {
  test("an SNMP connection built by createDatabaseProvider with DB_HTTP_BLOCK_PRIVATE_HOSTS true is refused at 127.0.0.1 and sends no datagram", async () => {
    setEgressFlag("true");
    let received = 0;
    const agent: Socket = createSocket("udp4");
    agent.on("message", () => {
      received += 1;
    });
    await new Promise<void>((resolve) => agent.bind(0, "127.0.0.1", () => resolve()));
    try {
      const connection = {
        id: "egress-census-snmp",
        name: "egress census snmp",
        type: "snmp",
        host: "127.0.0.1",
        port: (agent.address() as AddressInfo).port,
        password: FIXTURE_COMMUNITY,
        createdAt: new Date(),
      } as DatabaseConnection;
      const failure = await createDatabaseProvider(connection)
        .then((provider) => provider.connect())
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(BLOCKED_HOST);
      expect(received).toBe(0);
    } finally {
      agent.close();
    }
  });
});
