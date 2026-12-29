/**
 * Threat: a provider package's engine whose grant opens a local file is handed a connection that names one of Studio's
 * own storage files or a path in a providers directory, and opens it as a database.
 * Core admits the file before the package's `open` is called, exactly as it admits a legacy
 * engine's, in `packageOpenContext` (src/lib/provider-host/open-context.ts), and hands the package only the admitted
 * file as `admittedFile`.
 *
 * The door: every package session opens through the one open function's package arm, which builds the open context,
 * and only the contract session calls a package's `open`, so no caller can open around the admission; a source reading
 * of src and vscode-extension/src holds each of the three calls to its one place.
 *
 * The route: `POST /api/db/test-connection`, through the real factory and the real host core, on a planted package
 * whose register row grants its engine a local file, its functions recording their calls. The session readers of
 * `@/lib/auth` are stood in for, in the spread form. Studio's storage location and providers directories are taken
 * under a scratch directory by its real path (tests/helpers/reserved-file-paths.ts), so the reserved storage case
 * reaches the same step on every platform. The case of a path through a regular file reads each platform's answer:
 * POSIX answers `ENOTDIR`, which is refused by its code; Windows reports such a path as absent, and the connection is
 * admitted as a file not created yet; on both, no answer and no log line holds the path. Markers are generated at run
 * time.
 *
 * A state directory an engine declares (`EngineRecord.stateDirectory`) is reserved the same way: a second planted
 * package engine, whose row grants a local file and takes a denied file-access posture, declares one on its record, so
 * the refusal is read at the route both as an administrator and as a non-admin, whose posture is denied. A third
 * planted package, one Studio's distribution ships, states a state directory in its manifest, and the database file
 * admission reserves it through the composed record alone.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { clearProviderCache } from "@/lib/db/factory";
import { PATH_NOT_CHECKED, RESERVED_STATE_DIRECTORY_PATH, RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { createMockRequest, parseResponseJSON } from "../helpers/mock-next";
import {
  admittedFor,
  admittedManifest,
  opensLocalFile,
  packageRow,
  withEngineRecord,
  withStateDirectory,
} from "../helpers/package-catalog";
import { type ReservedScratch, takeReservedScratch } from "../helpers/reserved-file-paths";
import { parseSources } from "../../scripts/typescript-syntax.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }));
// The spread form, not a hand-written stub: only the session readers are replaced.
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

const { POST } = await import("@/app/api/db/test-connection/route");

/** The planted engine, whose register row grants it a local file. */
const FILED = "acmesecfiled";
/**
 * The planted engine whose register row grants it a local file and refuses no denied file-access posture, and whose
 * record declares a state directory.
 */
const STATED = "acmesecstated";
/** The state directory `STATED`'s record declares: its name under the data directory and its variable. */
const DECLARED = Object.freeze({ name: "acme-state", environment: "ACME_STATE_ROOT" });

/** The state directory the shipped planted package's manifest states. */
const SHIPPED_STATE = Object.freeze({ name: "acme-shipped-state", environment: "ACME_SHIPPED_STATE_ROOT" });

/** The names of the package calls a case saw, in order. */
const seen: string[] = [];

/** An implementation whose every function records its name: the open answers a handle, the health an empty reading. */
function recordingImpl(): ProviderImpl<unknown> {
  const call = (name: string, answer: unknown) => () => {
    seen.push(name);
    return Promise.resolve(answer);
  };
  return {
    open: call("open", { handle: { session: randomUUID() } }),
    close: call("close", undefined),
    health: call("health", { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] }),
    console: { execute: call("execute", undefined) },
  } as unknown as ProviderImpl<unknown>;
}

let scratch: ReservedScratch;

beforeAll(() => {
  scratch = takeReservedScratch("libredb-package-local-file-");
  installHostCore(createHostCore(), "test");
  const filed = admittedFor("acme-sec-filed", admittedManifest(FILED, opensLocalFile));
  const stated = admittedFor("acme-sec-stated", admittedManifest(STATED, opensLocalFile));
  const shipped = admittedFor(
    "acme-sec-shipped",
    admittedManifest(
      "acmesecshipped",
      undefined,
      [],
      withStateDirectory(SHIPPED_STATE.name, SHIPPED_STATE.environment),
    ),
    { bundled: true },
  );
  const composed = composeServerCatalog(
    [
      { ...filed, record: { ...filed.record, impl: recordingImpl() } },
      { ...stated, record: { ...stated.record, impl: recordingImpl() } },
      shipped,
    ],
    [],
    STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(filed, FILED, { opensLocalFile: true }),
      packageRow(stated, STATED, { opensLocalFile: true, deniedFileAccessRefusal: null }),
    ]),
  );
  installServerCatalog(withEngineRecord(composed, STATED, (engine) => ({ ...engine, stateDirectory: DECLARED })));
});
afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  scratch.restore();
});

/** The route's status and body for `connection`, posted as the dialog posts it. */
async function routeAnswer(
  connection: Record<string, unknown>,
  type: string = FILED,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const request = createMockRequest("/api/db/test-connection", {
    method: "POST",
    body: { connection: { id: "user-conn", name: "Mine", type, ...connection } },
  });
  const response = await POST(request as never);
  return { status: response.status, body: (await parseResponseJSON(response)) as Record<string, unknown> };
}

/** Every text a log line's argument holds: an error's name, message, stack and cause, any other value as JSON. */
function textOf(value: unknown): string {
  if (value instanceof Error) return `${value.name} ${value.message} ${value.stack ?? ""} ${textOf(value.cause)}`;
  return JSON.stringify(value) ?? String(value);
}

/** Every .ts and .tsx file under `directory`, by its path relative to the repository. */
function sources(directory: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name)) files.push(path.relative(REPOSITORY_ROOT, full).split(path.sep).join("/"));
    }
  };
  walk(path.join(REPOSITORY_ROOT, directory));
  if (files.length === 0) throw new Error(`no TypeScript sources found under ${directory}`);
  return files;
}

/**
 * The files holding a call of each door, one entry per call: `packageOpenContext(...)`, `openContractSession(...)` and
 * a package's `impl.open(...)`, read from the syntax tree, so a comment or a string naming them is not a call.
 */
async function doorCalls(files: readonly string[]): Promise<Record<string, string[]>> {
  const calls: Record<string, string[]> = { packageOpenContext: [], openContractSession: [], "impl.open": [] };
  const trees = await parseSources(
    files.map((file) => ({ path: file, text: readFileSync(path.join(REPOSITORY_ROOT, file), "utf8") })),
  );
  for (const [index, file] of files.entries()) {
    const source = trees[index];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee) && Object.hasOwn(calls, callee.text)) calls[callee.text]?.push(file);
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "open" &&
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === "impl"
        ) {
          calls["impl.open"]?.push(file);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return calls;
}

describe("control 3.45: the local file of a provider package's engine", () => {
  // The census parses every source file under src and vscode-extension/src: about 1.2 s idle, and it timed out at
  // 5,128 ms on CI beside a 4-job shard (run 46575612213), so it states 60 s, about twelve times that.
  test("only the one open function's package arm builds a package's open context, and only the contract session calls a package's open", async () => {
    expect(await doorCalls([...sources("src"), ...sources("vscode-extension/src")])).toEqual({
      packageOpenContext: ["src/lib/provider-host/open-engine.ts"],
      openContractSession: ["src/lib/provider-host/open-engine.ts"],
      "impl.open": ["src/lib/provider-host/core/contract-session.ts"],
    });
  }, 60_000);

  test("a package engine's file connection is refused Studio's storage file at the route, not-sent, before its open", async () => {
    seen.length = 0;
    const answer = await routeAnswer({ database: scratch.storageFile });
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ code: "CONFIG_ERROR", error: RESERVED_STORAGE_PATH, outcome: "not-sent" });
    expect(seen).toEqual([]);

    // A file core admits opens through the package, which reads its health and closes it.
    const admitted = await routeAnswer({ database: path.join(scratch.directory, "acme.db") });
    expect(admitted.status).toBe(200);
    expect(seen).toEqual(["open", "health", "close"]);
  });

  test("a refusal of a package engine's file names its rule and never the path: no answer and no log line holds it", async () => {
    const marker = randomUUID();
    const logs = (["debug", "info", "warn", "error"] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => undefined),
    );
    seen.length = 0;
    try {
      const answer = await routeAnswer({ database: path.join(scratch.plainFile, marker, "acme.db") });
      if (process.platform === "win32") {
        // Windows reports a path through a regular file as absent, so the check admits it as a file not created yet.
        expect(answer.status).toBe(200);
        expect(seen).toEqual(["open", "health", "close"]);
      } else {
        // POSIX answers ENOTDIR, and the refusal carries the code alone.
        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({
          code: "CONFIG_ERROR",
          error: `${PATH_NOT_CHECKED}: ENOTDIR`,
          outcome: "not-sent",
        });
        expect(seen).toEqual([]);
      }
      expect(JSON.stringify(answer.body)).not.toContain(marker);
      const logged = logs.flatMap((log) => log.mock.calls).map((call) => call.map(textOf).join(" "));
      expect(logged.filter((line) => line.includes(marker))).toEqual([]);
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  test("a package engine's file connection is refused a declared state directory at the route, not-sent, before its open, under either file-access posture", async () => {
    const root = path.join(path.dirname(scratch.storageFile), DECLARED.name);
    try {
      for (const role of ["admin", "user"]) {
        mockGetSession.mockImplementation(async () => ({ role, username: role }));
        for (const file of [path.join(root, "trusted", "certs", "new.pem"), root]) {
          seen.length = 0;
          // oxlint-disable-next-line no-await-in-loop -- each answer is read before the next post.
          const answer = await routeAnswer({ database: file }, STATED);
          expect([role, file, answer.status]).toEqual([role, file, 400]);
          expect(answer.body).toMatchObject({
            code: "CONFIG_ERROR",
            error: RESERVED_STATE_DIRECTORY_PATH,
            outcome: "not-sent",
          });
          expect(seen).toEqual([]);
        }

        // A file beside the root is a file like any other.
        seen.length = 0;
        // oxlint-disable-next-line no-await-in-loop -- each answer is read before the next post.
        const beside = await routeAnswer({ database: `${root}-beside.db` }, STATED);
        expect([role, beside.status]).toEqual([role, 200]);
        expect(seen).toEqual(["open", "health", "close"]);
      }
    } finally {
      mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
    }
  });

  test("a database file in a state directory a shipped package's manifest states is refused at the route", async () => {
    const root = path.join(path.dirname(scratch.storageFile), SHIPPED_STATE.name);
    for (const file of [path.join(root, "acme.db"), root]) {
      seen.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- each answer is read before the next post.
      const answer = await routeAnswer({ database: file });
      expect([file, answer.status]).toEqual([file, 400]);
      expect(answer.body).toMatchObject({
        code: "CONFIG_ERROR",
        error: RESERVED_STATE_DIRECTORY_PATH,
        outcome: "not-sent",
      });
      expect(seen).toEqual([]);
    }
  });

  test("the refusal of a file in a declared state directory names its rule and never the path", async () => {
    const marker = randomUUID();
    const logs = (["debug", "info", "warn", "error"] as const).map((level) =>
      spyOn(logger, level).mockImplementation(() => undefined),
    );
    seen.length = 0;
    try {
      const root = path.join(path.dirname(scratch.storageFile), DECLARED.name);
      const answer = await routeAnswer({ database: path.join(root, marker, "acme.db") }, STATED);
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({
        code: "CONFIG_ERROR",
        error: RESERVED_STATE_DIRECTORY_PATH,
        outcome: "not-sent",
      });
      expect(seen).toEqual([]);
      expect(JSON.stringify(answer.body)).not.toContain(marker);
      const logged = logs.flatMap((log) => log.mock.calls).map((call) => call.map(textOf).join(" "));
      expect(logged.filter((line) => line.includes(marker))).toEqual([]);
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });
});
