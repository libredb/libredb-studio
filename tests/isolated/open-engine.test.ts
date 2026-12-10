/**
 * The one open function (src/lib/provider-host/open-engine.ts): every engine opens through its record, the one ordered
 * open check first (`assertOpenable` in src/lib/db/open-check.ts) and then the record's open, a package record's through
 * its package's `open`, which answers the package's connected session.
 *
 * Under tests/isolated because it admits fixture packages (tests/helpers/package-session-fixture.ts) and installs the
 * server catalog they compose, which the loader's registry and the catalog keep for the life of the process. The
 * check is observed through a spy on its module namespace, which sees a call from another module. Nothing awaits a
 * timer; the package's open answers at once. No file mode, link or line ending is relied on.
 */
// oxlint-disable no-await-in-loop -- each refused open is read from the calls it alone recorded, so the opens run one at a time.
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "@/lib/db/errors";
import { errorCode, errorKind, errorOutcome } from "@/lib/db/error-record";
import * as openCheck from "@/lib/db/open-check";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
} from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { openEngine } from "@/lib/provider-host/open-engine";
import { admitSessionPackages, setHooks } from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

const ENGINE = "acmeopenengine";
const providers = scratchDirectory("studio-open-engine-");
let pkg: EngineRecord;

/** The package's hooks every case but the late failure's runs on. */
const HOOKS = {
  open: (ctx: unknown) => {
    opens.push(ctx as OpenContext);
    return Promise.resolve({ handle: { session: randomUUID() } });
  },
  close: () => Promise.resolve(),
};

/** What the package's hooks saw: the open contexts its `open` was called with, and the handles it answered. */
const opens: OpenContext[] = [];

beforeAll(async () => {
  pkg = (
    await admitSessionPackages(providers, [{ name: "acme-open-engine", engine: ENGINE, env: ["LIBREDB_TEST_OE"] }])
  ).get(ENGINE) as EngineRecord;
  setHooks(ENGINE, HOOKS);
});
afterAll(() => {
  forgetServerCatalog();
  removeScratch(providers);
});
afterEach(() => {
  opens.length = 0;
});

/** A package connection with a generated secret and `fields`. */
function packageConnection(fields: Record<string, unknown> = {}): EngineConnection {
  return {
    id: `oe-${randomUUID()}`,
    name: "OE",
    type: ENGINE,
    host: "db.local",
    password: randomUUID(),
    ...fields,
  } as unknown as EngineConnection;
}

/** The bounds of a package's open: a deadline far enough away and a signal no one aborts. */
function within() {
  return { deadline: Date.now() + 60_000, signal: new AbortController().signal };
}

/** What `work` rejected with. */
async function rejection(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

describe("the one open function", () => {
  test("openEngine runs the one ordered open check on the context it opens with before the package record's open", async () => {
    const order: string[] = [];
    const assertOpenable = openCheck.assertOpenable;
    const check = spyOn(openCheck, "assertOpenable").mockImplementation((...args) => {
      order.push("check");
      assertOpenable(...args);
    });
    try {
      const owner = { allowExternalFileAccess: true, owner: "owner-a", ownerPoolMax: 2 };
      const opened = packageConnection();
      await openEngine(pkg, {
        connection: opened,
        execution: owner,
        purpose: "connect",
        within: within(),
        statementTimeoutMs: 60_000,
      });
      expect(order).toEqual(["check"]);
      expect(check.mock.calls).toEqual([[pkg, opened, owner, "connect"]]);
      expect(opens).toHaveLength(1);
      expect(opens[0]?.policy.allowExternalFileAccess).toBe(true);
      expect(opens[0]?.pool).toMatchObject({ min: 0, max: 2 });

      // A refused connection reaches no open.
      order.length = 0;
      opens.length = 0;
      const error = await rejection(
        openEngine(pkg, {
          connection: packageConnection({ readOnly: "yes" }),
          execution: {},
          purpose: "connect",
          within: within(),
          statementTimeoutMs: 60_000,
        }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(errorOutcome(error)).toBe("not-sent");
      expect(order).toEqual(["check"]);
      expect(opens).toEqual([]);
    } finally {
      check.mockRestore();
    }
  });

  test("a package record opens to a connected session with its package's environment", async () => {
    const connection = packageConnection();
    const bounds = within();
    const session = await openEngine(pkg, {
      connection,
      execution: { allowExternalFileAccess: true },
      purpose: "connect",
      within: bounds,
      statementTimeoutMs: 60_000,
    });
    const opened = session;
    expect(opens).toHaveLength(1);
    expect([opens[0]?.engine, opens[0]?.connectionId, opens[0]?.deadline]).toEqual([
      ENGINE,
      connection.id,
      bounds.deadline,
    ]);
    expect(opens[0]?.signal).toBe(bounds.signal);
    expect(typeof opened.session.close).toBe("function");
    expect(opened.env.get("LIBREDB_TEST_OE")).toBeUndefined();
    expect(() => opened.env.get("PATH")).toThrow();
  });

  test("a package record's opened session carries the socket egress service its open was handed", async () => {
    const session = await openEngine(pkg, {
      connection: packageConnection(),
      execution: {},
      purpose: "connect",
      within: within(),
      statementTimeoutMs: 60_000,
    });
    const handed = opens[0]?.socketEgress;

    expect(typeof handed?.lookup).toBe("function");
    expect(session.socketEgress).toBe(handed as never);
  });

  test("a package record's open is handed the statement timeout its caller states as its context's member", async () => {
    const statementTimeoutMs = 1_000 + Math.floor(Math.random() * 60_000);
    await openEngine(pkg, {
      connection: packageConnection(),
      execution: {},
      purpose: "connect",
      within: within(),
      statementTimeoutMs,
    });
    expect(opens).toHaveLength(1);
    expect(opens[0]?.statementTimeoutMs).toBe(statementTimeoutMs);
  });

  test("a package record's open whose caller states a statement timeout that is no whole number of milliseconds is a host defect raised before its open is called", async () => {
    for (const statementTimeoutMs of [0, 1.5, Number.NaN]) {
      // oxlint-disable-next-line no-await-in-loop -- each refused open is read on its own.
      const error = (await rejection(
        openEngine(pkg, {
          connection: packageConnection(),
          execution: {},
          purpose: "connect",
          within: within(),
          statementTimeoutMs,
        }),
      )) as Error;
      expect(error.constructor).toBe(Error);
      expect(error.message).toBe(
        "An engine was opened with a statement timeout that is no whole number of milliseconds from 1 to 2147483647: a host defect.",
      );
    }
    expect(opens).toEqual([]);
  });

  test("a package record's open without a deadline and a signal is a host defect raised before the package's open is called", async () => {
    const error = (await rejection(
      openEngine(pkg, { connection: packageConnection(), execution: {}, purpose: "connect" }),
    )) as Error;
    expect(error.constructor).toBe(Error);
    expect(error.message).toContain("deadline");
    expect(opens).toEqual([]);
  });

  test("a package record's open whose caller states no statement timeout is a host defect raised before the package's open is called", async () => {
    const error = (await rejection(
      openEngine(pkg, {
        connection: packageConnection(),
        execution: {},
        purpose: "connect",
        within: within(),
      }),
    )) as Error;
    expect(error.constructor).toBe(Error);
    expect(error.message).toBe(
      "A provider package's engine was opened without a statement timeout: every Studio open of a package states the one its connection runs under, so a caller that states none is a host defect.",
    );
    expect(opens).toEqual([]);
  });

  test("a package's open that fails after its caller stopped waiting is logged by its connection, kind and code, never its text", async () => {
    let opened!: () => void;
    const reached = new Promise<void>((resolve) => {
      opened = resolve;
    });
    let fail!: (error: unknown) => void;
    setHooks(ENGINE, {
      ...HOOKS,
      open: () => {
        opened();
        return new Promise((_, reject) => {
          fail = reject;
        });
      },
    });
    let logged!: (args: unknown[]) => void;
    const line = new Promise<unknown[]>((resolve) => {
      logged = resolve;
    });
    const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      logged(args);
    });
    try {
      const connection = packageConnection();
      const stop = new AbortController();
      const work = openEngine(pkg, {
        connection,
        execution: {},
        purpose: "connect",
        within: { deadline: Date.now() + 60_000, signal: stop.signal },
        statementTimeoutMs: 60_000,
      });
      await reached;
      const reason = new Error("the caller stopped waiting");
      stop.abort(reason);
      expect(await rejection(work)).toBe(reason);

      const text = randomUUID();
      const late = new Error(`the package failed late: ${text}`);
      fail(late);
      const [message, fields] = await line;
      expect(message).toBe("[DB] A provider package's open Studio stopped waiting for failed afterwards.");
      expect(fields).toEqual({ connectionId: connection.id, kind: errorKind(late), code: errorCode(late) });
      expect(JSON.stringify(fields)).not.toContain(text);
    } finally {
      warn.mockRestore();
      setHooks(ENGINE, HOOKS);
    }
  });
});
