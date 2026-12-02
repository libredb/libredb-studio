/**
 * RabbitMQ's own refused-field cases: its entry of the shared test tests/isolated/factory.test.ts ("a field its engine
 * refuses is refused by core on every connect path (FND-2 slice 6c)"), moved here with the two `test.each` it fed, each
 * a one-row `test.each` under its describe path, so the printed titles are the same, with their inputs and assertions
 * kept. The factory functions are imported directly: RabbitMQ's provider needs no native driver stand-in, and this file
 * runs in its own process, so the shared file's rule that the factory is imported after its driver mocks does not reach
 * it. The rule over every engine (a refused field is refused by core on every connect path, and a connection's
 * declarations are read without it) stays held in that file, on its crafted PostgreSQL entry. RabbitMQ's switch ports
 * or removes tests/unit/db/rabbitmq/ whole and names each title here in its case table.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { databaseErrorBody } from "@/lib/api/error-body";
import { testConnection } from "@/lib/api/test-connection";
import { REFUSED_CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { DatabaseConfigError } from "@/lib/db/errors";
import {
  acquireExecutionProfileProvider,
  clearProviderCache,
  createDatabaseProvider,
  getExecutionProfileCacheStats,
  getOrCreateProvider,
  getProviderCacheStats,
  readProviderDeclarations,
} from "@/lib/db/factory";
import { RabbitMQProvider } from "@/lib/db/providers/stream/rabbitmq/index";
import { legacyProviderEngine } from "@/lib/db/server-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { rabbitmqConnection } from "../../../helpers/rabbitmq-connection";

afterEach(async () => {
  await clearProviderCache();
});

describe("a field its engine refuses is refused by core on every connect path (FND-2 slice 6c)", () => {
  const ENTRIES = [
    {
      type: "rabbitmq",
      field: "database",
      prototype: RabbitMQProvider.prototype,
      record: (value: string) => rabbitmqConnection({ id: "rabbitmq-s6c", database: value }),
    },
  ] as const;

  test.each(ENTRIES.map((entry) => [`${entry.type} ${entry.field}`, entry] as const))(
    "%s is refused by name on createDatabaseProvider, getOrCreateProvider, acquireExecutionProfileProvider and testConnection, and nothing is cached or connected",
    async (_name, entry) => {
      const sentence = (REFUSED_CONNECTION_FIELDS[entry.type] as Readonly<Record<string, string>>)[entry.field];
      const connect = spyOn(entry.prototype, "connect").mockImplementation(async () => {});
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const value = `refused-${crypto.randomUUID()}`;
        const record = entry.record(value);
        for (const attempt of [
          () => createDatabaseProvider(record),
          () => getOrCreateProvider(record),
          () => acquireExecutionProfileProvider(record, "agent-operations"),
          () =>
            testConnection(record, legacyProviderEngine(record.type), {}, "/api/db/test-connection", {
              logged: false,
            }),
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- each path is refused before the next is tried.
          const error: unknown = await attempt().catch((e: unknown) => e);
          expect(error).toBeInstanceOf(DatabaseConfigError);
          expect((error as Error).message).toBe(sentence);
          expect((error as Error).message).not.toContain(value);
          expect(databaseErrorBody(error)?.body.outcome).toBe("not-sent");
        }
        expect(log.mock.calls.some(([line]) => String(line).startsWith(`[DB] Creating ${entry.type} provider`))).toBe(
          false,
        );
        expect(getProviderCacheStats().size).toBe(0);
        expect(getExecutionProfileCacheStats().size).toBe(0);
        expect(connect).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
        connect.mockRestore();
      }
    },
  );

  test.each(ENTRIES.map((entry) => [`${entry.type} ${entry.field}`, entry] as const))(
    "readProviderDeclarations answers for a %s connection without the field",
    async (_name, entry) => {
      const record = entry.record(`refused-${crypto.randomUUID()}`);
      const without: Record<string, unknown> = { ...record };
      delete without[entry.field];
      const declarations = await readProviderDeclarations(record);
      const expected = await readProviderDeclarations(without as unknown as DatabaseConnection);
      expect(declarations).toEqual(expected);
    },
  );
});
