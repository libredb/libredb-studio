import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { Pool } from "pg";
import { pgConnection } from "@/lib/pg-ssl";
import { loadTlsFixtures, type TlsKeyPair } from "../../helpers/tls-fixtures";

/**
 * What a real pg Pool sends with the connection string and the `ssl` option pgConnection hands it (docs/STORAGE.md,
 * PostgreSQL), against an in-process server on loopback that answers PostgreSQL's SSLRequest. The server ends every
 * startup it reads with an error response, so a client that got that far shows the server's SQLSTATE 28000, and one
 * that refused the certificate never sent a startup message at all.
 */
const ROOT = join(import.meta.dir, "..", "..", "..");
const FIXTURES = join(ROOT, "tests", "fixtures", "tls");
const CA_FILE = join(FIXTURES, "ca.crt");
const OTHER_CA_FILE = join(FIXTURES, "other-ca.crt");
const TLS = loadTlsFixtures();
/** Four copies of this whole file ran in 1.1 to 1.2 s each with coverage on one shared core (taskset -c 0), so 15 s is ample. */
const CASE_TIMEOUT_MS = 15_000;
const REACHED = "28000";
/** The code both runtimes give a certificate that no trusted CA signed. */
const UNTRUSTED_CERTIFICATE = "UNABLE_TO_VERIFY_LEAF_SIGNATURE";
const SSL_REQUEST_CODE = 80877103;
/** The modes that, without sslrootcert, check the certificate against the runtime's roots plus NODE_EXTRA_CA_CERTS. */
const RUNTIME_TRUST_MODES = ["require", "verify-ca", "verify-full", "verify-system"] as const;
/** How long a child may run before it is killed, so two in one test end inside CASE_TIMEOUT_MS. */
const CHILD_DEADLINE_MS = 5_000;

/**
 * The child that dials the fake once per mode in RUNTIME_TRUST_MODES with the Pool pgConnection builds, and prints the
 * runtime that ran it and the error code each first query ended with. NODE_EXTRA_CA_CERTS is read once, when a runtime
 * starts, so only a child started with it set shows what it does. Each dial gives up after 1 s, so against a server
 * that never answers the four end inside CHILD_DEADLINE_MS and the child prints each mode's own code.
 */
const CHILD_SOURCE = `
import { Pool } from ${JSON.stringify(require.resolve("pg"))};
import { pgConnection } from ${JSON.stringify(join(ROOT, "src", "lib", "pg-ssl.ts"))};
const port = Number(process.argv[2]);
const outcomes = {};
for (const mode of ${JSON.stringify(RUNTIME_TRUST_MODES)}) {
  const url = \`postgresql://studio:pw@127.0.0.1:\${port}/app?sslmode=\${mode}\`;
  const pool = new Pool(pgConnection("STORAGE_POSTGRES_URL", url, { max: 1, connectionTimeoutMillis: 1000 }));
  pool.on("error", () => {});
  try {
    await pool.query("select 1");
    outcomes[mode] = "answered";
  } catch (error) {
    outcomes[mode] = String(error.code ?? error.message);
  } finally {
    await pool.end();
  }
}
const runtime = typeof Bun === "undefined" ? "node" : "bun";
process.stdout.write(JSON.stringify({ runtime, outcomes }) + "\\n");
`;

/** The runtimes production and the tests run on: the node on PATH, and this Bun. */
function runtimes(): Array<[string, string]> {
  const node = Bun.which("node");
  if (node === null) throw new Error("No Node binary on PATH: the NODE_EXTRA_CA_CERTS rows run one");
  return [
    ["node", node],
    ["bun", process.execPath],
  ];
}

interface Seen {
  sslRequest: boolean;
  startupOverTls: boolean;
  plaintextStartup: boolean;
}

interface FakePostgres {
  readonly port: number;
  seen: Seen;
  close(): Promise<void>;
}

/** An ErrorResponse with SQLSTATE 28000, the answer to every startup message the fake reads. */
function errorResponse(): Buffer {
  const body = Buffer.from("SFATAL\0C28000\0Mreached the fake server\0\0");
  const head = Buffer.alloc(5);
  head.write("E", 0);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

async function fakePostgres(host: string, pair: TlsKeyPair): Promise<FakePostgres> {
  const sockets = new Set<Socket>();
  const fake = { seen: { sslRequest: false, startupOverTls: false, plaintextStartup: false } } as FakePostgres;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.once("data", (data: Buffer) => {
      if (data.length === 8 && data.readInt32BE(4) === SSL_REQUEST_CODE) {
        fake.seen.sslRequest = true;
        socket.write("S");
        const secure = new TLSSocket(socket, { isServer: true, key: pair.key, cert: pair.cert });
        secure.on("error", () => {});
        secure.once("data", () => {
          fake.seen.startupOverTls = true;
          secure.end(errorResponse());
        });
      } else {
        fake.seen.plaintextStartup = true;
        socket.end(errorResponse());
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: 0, host }, resolve);
  });
  return Object.assign(fake, {
    port: (server.address() as { port: number }).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  });
}

/** What the fake saw, and the error code the pool's first query ended with. */
async function attempt(fake: FakePostgres, url: string): Promise<Seen & { code: string }> {
  fake.seen = { sslRequest: false, startupOverTls: false, plaintextStartup: false };
  const pool = new Pool(pgConnection("STORAGE_POSTGRES_URL", url, { max: 1, connectionTimeoutMillis: 5000 }));
  pool.on("error", () => {});
  let code: string;
  try {
    await pool.query("select 1");
    code = "answered";
  } catch (error) {
    code = String((error as { code?: string }).code ?? (error as Error).message);
  } finally {
    await pool.end();
  }
  return { ...fake.seen, code };
}

const ACCEPTED = { sslRequest: true, startupOverTls: true, plaintextStartup: false, code: REACHED };
const PLAINTEXT = { sslRequest: false, startupOverTls: false, plaintextStartup: true, code: REACHED };
const REFUSED = { sslRequest: true, startupOverTls: false, plaintextStartup: false };

describe("the TLS a pg Pool gets from pgConnection, against a server on loopback", () => {
  let trusted: FakePostgres;
  let wrongHost: FakePostgres;
  let ipv6: FakePostgres;
  let warnings: ReturnType<typeof spyOn>;
  let childDir: string;

  beforeAll(async () => {
    childDir = mkdtempSync(join(tmpdir(), "libredb-pg-tls-child-"));
    writeFileSync(join(childDir, "child.ts"), CHILD_SOURCE);
    const build = await Bun.build({
      entrypoints: [join(childDir, "child.ts")],
      target: "node",
      format: "esm",
      outdir: childDir,
      external: ["pg-native"],
    });
    if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
    warnings = spyOn(process, "emitWarning");
    trusted = await fakePostgres("127.0.0.1", TLS.server);
    wrongHost = await fakePostgres("127.0.0.1", TLS.wrongHost);
    ipv6 = await fakePostgres("::1", TLS.server);
  });

  afterAll(async () => {
    await Promise.all([trusted.close(), wrongHost.close(), ipv6.close()]);
    warnings.mockRestore();
    rmSync(childDir, { recursive: true, force: true });
  });

  afterEach(() => {
    // pg's own reading of sslmode prints a SECURITY WARNING; pg never reads one here.
    const printed = (warnings.mock.calls as unknown[][]).map((call) => String(call[0]));
    warnings.mockClear();
    expect(printed.filter((text) => text.includes("SECURITY WARNING"))).toEqual([]);
  });

  /** What `fake` saw, and the code per mode, when a child `binary` started with `env` dials it. */
  async function childAttempts(
    binary: string,
    fake: FakePostgres,
    env: Record<string, string>,
  ): Promise<{ exitCode: number | null; ran: unknown; outcomes: unknown; seen: Seen; stderr: string }> {
    fake.seen = { sslRequest: false, startupOverTls: false, plaintextStartup: false };
    const child = Bun.spawn([binary, join(childDir, "child.js"), String(fake.port)], {
      cwd: childDir,
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", ...env },
      timeout: CHILD_DEADLINE_MS,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const printed = exitCode === 0 ? (JSON.parse(stdout) as { runtime: unknown; outcomes: unknown }) : undefined;
    return {
      exitCode,
      ran: printed?.runtime,
      outcomes: printed?.outcomes,
      seen: fake.seen,
      stderr: exitCode === 0 ? "" : stderr.slice(-2000),
    };
  }

  const url = (fake: FakePostgres, host: string, query: string): string =>
    `postgresql://studio:pw@${host}:${fake.port}/app${query === "" ? "" : `?${query}`}`;

  test(
    "require, verify-ca and verify-full refuse a certificate the named CA did not sign, and accept the right one",
    async () => {
      for (const mode of ["require", "verify-ca", "verify-full"]) {
        // oxlint-disable-next-line no-await-in-loop -- one fake records one attempt at a time.
        const untrusted = await attempt(
          trusted,
          url(trusted, "127.0.0.1", `sslmode=${mode}&sslrootcert=${OTHER_CA_FILE}`),
        );
        expect({ mode, outcome: untrusted }).toMatchObject({ mode, outcome: REFUSED });
        expect(untrusted.code).not.toBe(REACHED);
        // oxlint-disable-next-line no-await-in-loop -- one fake records one attempt at a time.
        const right = await attempt(trusted, url(trusted, "127.0.0.1", `sslmode=${mode}&sslrootcert=${CA_FILE}`));
        expect({ mode, outcome: right }).toEqual({ mode, outcome: ACCEPTED });
      }
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "verify-system and require without sslrootcert refuse a certificate of a CA the runtime does not trust",
    async () => {
      for (const mode of ["verify-system", "require"]) {
        // oxlint-disable-next-line no-await-in-loop -- one fake records one attempt at a time.
        const outcome = await attempt(trusted, url(trusted, "127.0.0.1", `sslmode=${mode}`));
        expect({ mode, outcome }).toMatchObject({ mode, outcome: REFUSED });
      }
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "require, verify-ca, verify-full and verify-system without sslrootcert trust the CA NODE_EXTRA_CA_CERTS names, on Node and Bun",
    async () => {
      for (const [runtime, binary] of runtimes()) {
        // oxlint-disable-next-line no-await-in-loop -- one fake records one child at a time.
        const run = await childAttempts(binary, trusted, { NODE_EXTRA_CA_CERTS: CA_FILE });
        expect({ runtime, ...run }).toEqual({
          runtime,
          exitCode: 0,
          ran: runtime,
          outcomes: Object.fromEntries(RUNTIME_TRUST_MODES.map((mode) => [mode, REACHED])),
          seen: { sslRequest: true, startupOverTls: true, plaintextStartup: false },
          stderr: "",
        });
      }
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "the same modes refuse that CA in a runtime started without NODE_EXTRA_CA_CERTS, on Node and Bun",
    async () => {
      for (const [runtime, binary] of runtimes()) {
        // oxlint-disable-next-line no-await-in-loop -- one fake records one child at a time.
        const run = await childAttempts(binary, trusted, {});
        expect({ runtime, exitCode: run.exitCode, ran: run.ran, seen: run.seen }).toEqual({
          runtime,
          exitCode: 0,
          ran: runtime,
          seen: { sslRequest: true, startupOverTls: false, plaintextStartup: false },
        });
        const outcomes = run.outcomes as Record<string, string>;
        expect({ runtime, modes: Object.keys(outcomes) }).toEqual({ runtime, modes: [...RUNTIME_TRUST_MODES] });
        // The refusal itself, the same code on Node and Bun: a dial that timed out must not pass as one.
        for (const mode of RUNTIME_TRUST_MODES)
          expect({ runtime, mode, code: outcomes[mode] }).toEqual({ runtime, mode, code: UNTRUSTED_CERTIFICATE });
      }
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "a certificate for another host name is refused, even from the trusted CA",
    async () => {
      for (const mode of ["require", "verify-ca", "verify-full"]) {
        // oxlint-disable-next-line no-await-in-loop -- one fake records one attempt at a time.
        const outcome = await attempt(wrongHost, url(wrongHost, "127.0.0.1", `sslmode=${mode}&sslrootcert=${CA_FILE}`));
        expect({ mode, outcome }).toMatchObject({ mode, outcome: REFUSED });
        expect(outcome.code).not.toBe(REACHED);
      }
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "no-verify accepts a certificate no trusted CA signed, and so does a remote host without sslmode",
    async () => {
      expect(await attempt(wrongHost, url(wrongHost, "127.0.0.1", "sslmode=no-verify"))).toEqual(ACCEPTED);
      // A remote host without sslmode gets the very ssl option no-verify gets, so the dial above holds for it too.
      const ssl = (query: string) =>
        pgConnection("STORAGE_POSTGRES_URL", url(wrongHost, "db.example.com", query), {}).ssl;
      expect(ssl("")).toEqual(ssl("sslmode=no-verify"));
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "disable sends plaintext to any host, and [::1] without sslmode is local, so it sends plaintext",
    async () => {
      expect(await attempt(trusted, url(trusted, "127.0.0.1", "sslmode=disable"))).toEqual(PLAINTEXT);
      expect(await attempt(ipv6, url(ipv6, "[::1]", ""))).toEqual(PLAINTEXT);
      expect(await attempt(ipv6, url(ipv6, "[::1]", "sslmode=verify-full&sslrootcert=" + CA_FILE))).toEqual(ACCEPTED);
    },
    CASE_TIMEOUT_MS,
  );

  test(
    "ssl=false is refused before any connection, instead of ending the process at the first one",
    () => {
      trusted.seen = { sslRequest: false, startupOverTls: false, plaintextStartup: false };
      expect(() => pgConnection("STORAGE_POSTGRES_URL", url(trusted, "127.0.0.1", "ssl=false"), {})).toThrow(
        "STORAGE_POSTGRES_URL sets ssl, which Studio does not take",
      );
      expect(trusted.seen).toEqual({ sslRequest: false, startupOverTls: false, plaintextStartup: false });
    },
    CASE_TIMEOUT_MS,
  );
});
