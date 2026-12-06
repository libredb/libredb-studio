/**
 * A provider package's sessions over the provider doubles of ./mock-provider.ts, for a route test that serves a
 * committed package with the double as its session (`servingMockProvider`) and hands a case's own double to the route
 * the way the factory's editor open answers it.
 *
 * `MockProviderSlot` is the implementation such a file serves: its open answers the slot's current double as the
 * session's handle (`mockProviderImpl`), and every later call of that session reads the handle it was opened with, so
 * a session opened while a case's double was current keeps reading that double. `packageEntryOf` opens a session of a
 * case's own double through the factory's one open function and the host core, and answers the editor cache's entry of
 * it, for a case that states which entry the editor's open answers (a stand-in of `getOrCreateEditorSession` resolving
 * it once). It is kept apart from ./mock-provider.ts and ./editor-session-entry.ts because it imports the provider
 * factory, which several files that import those helpers replace with a module of their own.
 */
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { type CachedSession, openEngineOnce } from "@/lib/db/factory";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseProvider } from "@/lib/db/types";
import { openedSession } from "@/lib/provider-host/open-engine";
import type { DatabaseConnection } from "@/lib/types";
import { mockProviderImpl } from "./mock-provider";

/** The implementation a file serves over the double it holds as current: each open answers the current double. */
export class MockProviderSlot {
  /** The double the next open answers as its session's handle. */
  current: DatabaseProvider;

  /** `mockProviderImpl` of the current double, its open read when it is called. */
  readonly impl: ProviderImpl<DatabaseProvider>;

  constructor(initial: DatabaseProvider) {
    this.current = initial;
    this.impl = {
      ...mockProviderImpl(initial),
      open: (ctx) => mockProviderImpl(this.current).open(ctx),
    };
  }
}

/**
 * The editor cache's entry of a session of `engine` over `provider`, opened for `connection` through the factory's one
 * open function and the host core while `provider` is `slot`'s current double; the slot's current double is put back
 * after the open. The installed catalog must serve `engine` with `slot.impl`.
 *
 * @throws What the open throws: a refusal of `connection`, or the double's failure to connect.
 */
export async function packageEntryOf(
  slot: MockProviderSlot,
  provider: DatabaseProvider,
  connection: DatabaseConnection,
  engine: EngineRecord,
): Promise<CachedSession> {
  const held = slot.current;
  slot.current = provider;
  try {
    const within = { deadline: Date.now() + 60_000, signal: new AbortController().signal };
    const opened = openedSession(await openEngineOnce(connection, engine, {}, within, {}, 60_000));
    return {
      opened: { form: "session", ...opened },
      engine,
      connectionId: connection.id,
      frame: connection.id,
      lastUsed: Date.now(),
      running: 0,
    };
  } finally {
    slot.current = held;
  }
}
