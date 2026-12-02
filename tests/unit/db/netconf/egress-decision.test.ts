/**
 * NETCONF's own composed egress refusal: its case of the shared test tests/security/provider-egress-decision.test.ts ("a
 * guarded provider is built with the egress decision core took (FND-2 slice 2b)"), moved here with its title, describe
 * path, inputs and assertions kept, and that file's restore of DB_HTTP_BLOCK_PRIVATE_HOSTS copied. The rule over every
 * guarded engine stays in that file (the decision walk over each census module's `egressGuarded`), and the refused dial
 * over every socket dial in tests/unit/db/http/socket-egress.test.ts and tests/security/package-egress-dial.test.ts.
 * NETCONF's switch ports or removes tests/unit/db/netconf/ whole and names the title here in its case table.
 *
 * The listener is a TCP server bound on 127.0.0.1, which binds and accepts alike on Linux, macOS and Windows; the case
 * holds that it accepts nothing.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { type AddressInfo, createServer as createTcpServer, type Socket as TcpSocket } from "node:net";
import { DatabaseConfigError } from "@/lib/db/errors";
import { createDatabaseProvider } from "@/lib/db/factory";
import { BLOCKED_HOST } from "@/lib/db/http/egress-policy";
import type { DatabaseConnection } from "@/lib/db/types";
import { setEgressFlag } from "../../../helpers/egress-flag";

const original = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;

afterEach(() => {
  setEgressFlag(original);
});

describe("a guarded provider is built with the egress decision core took (FND-2 slice 2b)", () => {
  test("a NETCONF connection built by createDatabaseProvider with DB_HTTP_BLOCK_PRIVATE_HOSTS true is refused at 127.0.0.1 and the listener accepts nothing", async () => {
    setEgressFlag("true");
    let accepted = 0;
    const sockets: TcpSocket[] = [];
    const listener = createTcpServer((socket) => {
      accepted += 1;
      sockets.push(socket);
      socket.destroy();
    });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    try {
      // A pin readPin accepts: SHA256 and the unpadded base64 of 32 bytes, generated per run.
      const connection = {
        id: "egress-census-netconf",
        name: "egress census netconf",
        type: "netconf",
        host: "127.0.0.1",
        port: (listener.address() as AddressInfo).port,
        user: "reader",
        password: randomUUID(),
        hostKeyFingerprint: `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`,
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
      expect(accepted).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
    }
  });
});
