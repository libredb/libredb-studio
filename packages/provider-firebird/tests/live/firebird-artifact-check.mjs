/**
 * Live check of the package as its build writes it, under the runtime that runs this file (the lead's live checks L0
 * and L1 of #3185): does the built record attach to a real Firebird server, read a page and its values, and classify a
 * refused attach, under Node.js and under Bun?
 *
 * WHY THIS EXISTS. Studio's image runs `node server.js`, so the package's built artifact runs under Node.js, while the
 * package's TypeScript live checks run its sources under Bun. The bundle differs from the sources in what the build
 * changed (the driver's `__dirname`, the native loader left out, the builtin requires), and the two runtimes differ
 * in their socket and crypto modules, which the driver's wire encryption (ChaCha or Arc4) and SRP authentication use.
 * Plain JavaScript, so Node.js runs it with no loader; it imports nothing of the repository but the built entry.
 *
 * WHAT IT CHECKS: the open attaches and reads the server's version; a page of 10 rows at offset 5; a BIGINT, an
 * INT128, a TIMESTAMP and a TIMESTAMP WITH TIME ZONE of the fixture's VALUE_SAMPLES row 1, each against the value the
 * package answers for it; a wrong password refused as authentication, never a ReferenceError or a crash.
 *
 * L0, the wire encryption: start the server with only ChaCha offered and encryption required, then run this file under
 * each runtime. A runtime that fails to attach there says which runtime runs the other live checks:
 *
 *   docker run -d --name libredb-firebird-chacha --memory 1g -p 127.0.0.1:3051:3050 \
 *     -e FIREBIRD_USER=libredb -e FIREBIRD_PASSWORD -e FIREBIRD_DATABASE=libredb.fdb \
 *     -e FIREBIRD_CONF_WireCrypt=Required -e 'FIREBIRD_CONF_WireCryptPlugin=ChaCha64, ChaCha' \
 *     -v "$PWD/packages/provider-firebird/tests/fixtures/docker/firebird-init:/docker-entrypoint-initdb.d:ro" \
 *     <the image database-compose.yml pins for its firebird service>
 *
 * L1 runs it against the `firebird` service of Studio's `database-compose.yml` as it is. In both, first build the
 * package (`node packages/provider-firebird/build.mjs --outdir <absolute directory>`), then:
 *
 *   LIBREDB_LIVE_FIREBIRD_PASSWORD=<the service's FIREBIRD_PASSWORD> \
 *     node packages/provider-firebird/tests/live/firebird-artifact-check.mjs <the outdir>/dist/index.mjs
 *   (the same with `bun` in place of `node`)
 *
 * LIBREDB_LIVE_FIREBIRD_HOST (127.0.0.1), _PORT (3050), _DATABASE (/var/lib/firebird/data/libredb.fdb) and _USER
 * (LIBREDB) default to that service; the password has no default and is never printed. It writes nothing. It is NOT in
 * `bun run test`: the runner excludes a package's `tests/live/` by name. It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose.
import { lookup } from "node:dns";
import { pathToFileURL } from "node:url";

const entry = process.argv[2];
const password = process.env.LIBREDB_LIVE_FIREBIRD_PASSWORD;
if (entry === undefined || password === undefined || password === "") {
  console.error(
    "Usage: LIBREDB_LIVE_FIREBIRD_PASSWORD=<password> <node or bun> firebird-artifact-check.mjs <the built dist/index.mjs>",
  );
  process.exit(2);
}

const runtime = typeof Bun === "undefined" ? `node ${process.versions.node}` : `bun ${Bun.version}`;
const connection = {
  host: process.env.LIBREDB_LIVE_FIREBIRD_HOST ?? "127.0.0.1",
  port: Number(process.env.LIBREDB_LIVE_FIREBIRD_PORT ?? 3050),
  database: process.env.LIBREDB_LIVE_FIREBIRD_DATABASE ?? "/var/lib/firebird/data/libredb.fdb",
  user: process.env.LIBREDB_LIVE_FIREBIRD_USER ?? "LIBREDB",
  password,
};
const policy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A call's context, as Studio's host hands one: a deadline, its signal and the package's environment reader. */
function callContext() {
  return { deadline: Date.now() + 60_000, signal: AbortSignal.timeout(60_000), env: { get: () => undefined } };
}

/** The open's context: the call's, the connection, the policy, and an egress service over the system's resolver. */
function openContext(fields) {
  return {
    ...callContext(),
    socketEgress: { lookup: () => lookup },
    engine: "firebird",
    connectionId: "firebird-artifact-check",
    connection: fields,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

let failures = 0;
function print(line) {
  // A line that would carry the password fails in its place.
  if (line.includes(password)) {
    failures++;
    console.log("FAIL a line held the password the run was given, and was not printed");
    return;
  }
  console.log(line);
}

async function check(title, fn) {
  try {
    print(`PASS [${runtime}] ${title}: ${await fn()}`);
  } catch (error) {
    failures++;
    const found = error?.[Symbol.for("libredb.provider-error")];
    print(
      `FAIL [${runtime}] ${title}: ${found?.kind ?? "no kind"} ${found?.engineCode ?? ""} ${error?.constructor?.name}: ${error?.message}`,
    );
  }
}

function must(condition, message) {
  if (!condition) throw new Error(message);
}

const record = (await import(pathToFileURL(entry).href)).default;

/** Every row of `statement`'s first result on `session`, under `page`, every source closed. */
async function rowsOf(session, statement, page = { unlimited: true }) {
  const answer = await record.impl.console.execute(session, { statement, params: [], page }, callContext());
  const rows = [];
  try {
    for (;;) {
      const batch = await answer.results[0].next({ maxRows: 1_000, maxBytes: 16 * 1024 * 1024, measure: () => 0 });
      rows.push(...batch.rows);
      if (batch.done) break;
    }
  } finally {
    for (const source of answer.results) await source.close();
  }
  return rows;
}

let session;
await check("the built record attaches and reads the server's version", async () => {
  const answer = await record.impl.open(openContext(connection));
  session = answer.handle;
  return answer.serverVersion;
});

if (session !== undefined) {
  await check("a page of 10 rows at offset 5", async () => {
    const rows = await rowsOf(session, "SELECT N FROM MANY_ROWS ORDER BY N", { limit: 10, offset: 5 });
    must(rows.length === 10 && rows[0][0] === 5, `got ${JSON.stringify(rows)}`);
    return "5 to 14";
  });
  await check("a BIGINT, an INT128, a TIMESTAMP and a TIMESTAMP WITH TIME ZONE read exactly", async () => {
    const [row] = await rowsOf(
      session,
      "SELECT A_BIGINT, A_INT128, A_TIMESTAMP, A_TIMESTAMP_TZ FROM VALUE_SAMPLES WHERE ID = 1",
    );
    must(row[0] === "9223372036854775807", `BIGINT ${JSON.stringify(row[0])}`);
    must(row[1] === "12345678901234567890123456789", `INT128 ${JSON.stringify(row[1])}`);
    must(row[2] === "2024-06-01 12:34:56.789", `TIMESTAMP ${JSON.stringify(row[2])}`);
    must(
      row[3] instanceof Date && row[3].toISOString() === "2024-06-01T09:00:00.000Z",
      `TIMESTAMP WITH TIME ZONE ${row[3]}`,
    );
    return JSON.stringify(row);
  });
  await check("the session closes", async () => {
    await record.impl.close(session, callContext());
    return "closed";
  });
}

await check("a wrong password is refused as authentication", async () => {
  try {
    const answer = await record.impl.open(openContext({ ...connection, password: `${password}-wrong` }));
    await record.impl.close(answer.handle, callContext());
  } catch (error) {
    const found = error?.[Symbol.for("libredb.provider-error")];
    must(found?.kind === "authentication", `${found?.kind ?? "no kind"}: ${error?.constructor?.name}`);
    return `${found.kind} ${found.engineCode}`;
  }
  throw new Error("the wrong password was accepted");
});

console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
