/**
 * Redis's row of the provider copy's seal: Redis's row moved out of the shared test
 * tests/unit/lib/db/provider-connection.test.ts, under its describe path "providerConnection, the connection a provider
 * is built from (FND-2)", as a one-row table so its printed title is exact, with its inputs and assertions kept. The
 * rule over every engine stays in that file on its postgres, trino and etcd rows. Redis's switch removes
 * tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { createDatabaseProvider } from "@/lib/db/factory";
import { providerConnection, providerFields } from "@/lib/db/provider-connection";
import type { DatabaseConnection } from "@/lib/db/types";
import type { DatabaseType } from "@/lib/types";
import { censusConnection } from "../../../helpers/census-connection";

describe("providerConnection, the connection a provider is built from (FND-2)", () => {
  test.each([["redis", "serviceName"]] as const)(
    "the seal framed on the provider's copy equals the one framed on providerConnection of the record, for a %s record with %s, which its engine does not receive",
    async (type: DatabaseType, field) => {
      expect(providerFields(type)).not.toContain(field);
      const given = { ...censusConnection(type), [field]: "elsewhere" } as DatabaseConnection;
      const provider = await createDatabaseProvider(given);
      expect(await connectionFingerprint(provider.config, [])).toBe(
        await connectionFingerprint(providerConnection(given), []),
      );
      // The field is framed by the seal, so a frame of the record itself would differ from the provider's.
      expect(await connectionFingerprint(given, [])).not.toBe(await connectionFingerprint(provider.config, []));
    },
  );
});
