/**
 * Live check of the agent's path to etcd through a built Studio's MCP endpoint, by hand against the seeded
 * `etcd-auth-password` server of tests/fixtures/docker/README.md: is a connection served under the read-only profile
 * only for a user the server shows holds READ alone, is every command outside the closed table of metadata reads
 * refused before anything is sent, does an answer carry names, counts and sizes and never a key name or a value, and
 * is a key outside the user's READ ranges refused alike whether it exists or not?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: before every read the server must
 * show the user's roles hold READ only, and what a user may read is the server's RBAC. The package's tests replay what
 * the servers of tests/fixtures/etcd/v3.7.2/agent-boundary/ and mcp-scope/ answered once; only a running Studio says
 * what its MCP tool answers when it reaches the package through the host core. It replaces Studio's legacy
 * tests/live/etcd-mcp-boundary.ts at 19b49e9c9, which drove the MCP tool's handler in the process; this one knows Studio
 * only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool as
 * read-only; `list_connections` names the reader's seed with it as its `read_tool`; each read of the closed table as
 * the seeded `reader` answers rows that never name a key or carry a value; each write, key listing, value read,
 * watch, txn and second command is refused; a user holding the root role, a user with a write permission, a user
 * granted READ on every key and a user granted READ on a Kubernetes storage prefix are each refused at the open;
 * a key outside the reader's ranges is refused in the same words whether it exists or not, words that never name it;
 * the server's key space, leases, users and roles read the same after the run as before.
 *
 * Not carried from the legacy script (each is held by the package's own tests, or probed by hand at the server leg):
 * the boundary with the MCP fence bypassed and the raw requests beside it (the package's agent-provider,
 * agent-statement, agent-boundary, mcp-scope and read-only-proof tests replay the server's answers), the in-process MCP
 * harness, and the mid-run grant of a write permission (agent-read-only-proof.test.ts over midrun.json).
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the `etcd-auth-password` service of tests/fixtures/docker/README.md brought up and seeded as it says, its
 * certificate volume copied out to a directory only you can read, outside the repository; then a built Studio with
 * local auth, MCP enabled, an MCP token the operator minted in the browser, and a seed file holding five etcd
 * connections with `mcp: true`, each on that host and port with `ssl.mode` verify-full and the volume's `ca.pem`:
 * `<prefix>reader` as `reader` with `reader.password`, and `<prefix>rootrole`, `<prefix>writer`, `<prefix>everykey`
 * and `<prefix>registry` as `libredb-live-rootrole`, `libredb-live-writer`, `libredb-live-everykey` and
 * `libredb-live-registry`, each with the password LIBREDB_LIVE_ETCD_USER_PASSWORD names. No seed may name `root`: the
 * package's seed check (src/seed-check.ts) refuses an etcd seed with `mcp: true` signing in as root, and Studio then
 * refuses the whole seed file at load, so root is refused before any open and this check cannot reach it. The
 * script creates those four users and their roles when it starts, and removes them when it ends; Studio opens a
 * connection only when a call reaches it, so the seeds may name the users before they exist.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN              the MCP token
 *   LIBREDB_LIVE_ETCD_PASSWORD_PORT     etcd-auth-password's port as this script reaches it, 12479 from the host
 *   LIBREDB_LIVE_ETCD_CERTS             the copy of the certificate volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_ETCD_USER_PASSWORD     the password the four users the script creates are given
 *   LIBREDB_LIVE_ETCD_SEED_PREFIX       the seed ids' common start, such as seed:etcd-
 *
 * RUN, from packages/provider-etcd:
 *   bun run live:mcp-read
 *
 * Its only writes are the users and roles named `libredb-live-*`, which the store-side snapshot leaves out. The test
 * runner never collects it: it excludes every `live` directory of a test root by name, and the file is no `*.test.ts`.
 * It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose: each reads what the server holds after the one before.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  type EtcdctlTarget,
  type Gateway,
  gatewayRemove,
  gatewayRoleWith,
  gatewaySignIn,
  gatewayUserWith,
  type LivePermission,
  prefixRange,
  rootEnvFile,
  snapshot,
  snapshotDiff,
} from "./etcd-live-support";
import {
  Mcp,
  must,
  Outcomes,
  requireEnvironment,
  resultText,
  servedEngine,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_ETCD_PASSWORD_PORT",
  "LIBREDB_LIVE_ETCD_CERTS",
  "LIBREDB_LIVE_ETCD_USER_PASSWORD",
  "LIBREDB_LIVE_ETCD_SEED_PREFIX",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const seedId = (name: string) => `${env.LIBREDB_LIVE_ETCD_SEED_PREFIX}${name}`;
const certificate = (name: string): string => readFileSync(join(env.LIBREDB_LIVE_ETCD_CERTS, name), "utf8");
const ROOT_PASSWORD = certificate("root.password").trim();

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
/** READ on every key: etcd's range from the empty key to the end of the key space. */
const EVERY_KEY: LivePermission = { type: "READ", key: new Uint8Array([0]), rangeEnd: new Uint8Array([0]) };
const registry = prefixRange("/registry/");

/** The users the run creates, by seed name, with their role's permissions, or the root role. */
const USERS: Readonly<Record<string, readonly LivePermission[] | "root">> = {
  rootrole: "root",
  writer: [
    { type: "READ", key: bytes("/app/"), rangeEnd: prefixRange("/app/").rangeEnd },
    { type: "READWRITE", key: bytes("/scratch/"), rangeEnd: prefixRange("/scratch/").rangeEnd },
  ],
  everykey: [EVERY_KEY],
  registry: [{ type: "READ", key: registry.key, rangeEnd: registry.rangeEnd }],
};
const userOf = (name: string) => `libredb-live-${name}`;

/** Each read of the closed table, with what its answer must hold. */
const READS: readonly string[] = [
  "endpoint status",
  "member list",
  "alarm list",
  "auth status",
  "get /config/a",
  "get /app/cfg",
];

/** Commands the closed table leaves out, each refused before it is sent. */
const REFUSED: readonly string[] = [
  "put /app/cfg x",
  "del /app/cfg",
  "get /app/ --prefix",
  "get /app/ --prefix --keys-only",
  "get /config/a --print-value-only",
  "watch /app/cfg",
  "txn",
  "lease grant 60",
  "compaction 1",
  "defrag",
  "user list",
  "endpoint status\nmember list",
];

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  env.LIBREDB_LIVE_ETCD_USER_PASSWORD,
  ROOT_PASSWORD,
]);
const check = outcomes.check.bind(outcomes);

/** The rows of an answer that must not be an error, as one JSON text. */
function rowsOf(result: ToolResult): string {
  must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
  const content = result.structuredContent as { rows?: unknown[] } | undefined;
  must(content?.rows !== undefined, `no structured rows: ${resultText(result).slice(0, 300)}`);
  return JSON.stringify(content.rows);
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`etcd live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const scratch = mkdtempSync(join(tmpdir(), "libredb-etcd-mcp-"));
  const store: EtcdctlTarget = {
    container: "libredb-etcd-auth-password",
    flags: ["--endpoints=https://127.0.0.1:2379", "--cacert=/certs/ca.pem"],
    envFile: rootEnvFile(scratch, ROOT_PASSWORD),
  };
  const gateway: Gateway = {
    origin: `https://127.0.0.1:${env.LIBREDB_LIVE_ETCD_PASSWORD_PORT}`,
    tls: { ca: certificate("ca.pem"), cert: certificate("gateway-client.crt"), key: certificate("gateway-client.key") },
  };
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (seed: string, statement: string): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seedId(seed), statement });
  const names = Object.keys(USERS);

  try {
    await gatewaySignIn(gateway, "root", ROOT_PASSWORD);
    await gatewayRemove(gateway, names.map(userOf), names.map(userOf));
    const before = snapshot(store, true);
    for (const [name, permissions] of Object.entries(USERS)) {
      if (permissions === "root") {
        await gatewayUserWith(gateway, userOf(name), env.LIBREDB_LIVE_ETCD_USER_PASSWORD, ["root"]);
      } else {
        await gatewayRoleWith(gateway, userOf(name), permissions);
        await gatewayUserWith(gateway, userOf(name), env.LIBREDB_LIVE_ETCD_USER_PASSWORD, [userOf(name)]);
      }
    }

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );
    await check(`tools/list offers ${READ_TOOL} as read-only`, async () => {
      const listed = (await mcp.request("tools/list")) as {
        tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
      };
      const tool = listed.tools.find((entry) => entry.name === READ_TOOL);
      must(tool !== undefined, `tools ${listed.tools.map((entry) => entry.name).join(", ")}`);
      must(tool.annotations?.readOnlyHint === true, `annotations ${JSON.stringify(tool.annotations)}`);
      return listed.tools.map((entry) => entry.name).join(", ");
    });
    await check(`list_connections names the reader's seed with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === seedId("reader"));
      must(entry !== undefined, `no reader seed among ${content.connections.map((c) => c.id).join(", ")}`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    for (const statement of READS) {
      const key = statement.startsWith("get ") ? statement.slice("get ".length) : undefined;
      await check(`${statement.replace(/^get \S+/, "get <key>")} answers rows that never name its key`, async () => {
        const result = await read("reader", statement);
        const rows = rowsOf(result);
        must(key === undefined || !JSON.stringify(result).includes(key), "the answer names its key");
        return rows.slice(0, 200);
      });
    }
    for (const statement of REFUSED) {
      await check(`${JSON.stringify(statement)} is refused`, async () =>
        refusalOf(await read("reader", statement)).slice(0, 160),
      );
    }
    for (const [seed, what] of [
      ["rootrole", "a user holding the root role"],
      ["writer", "a user with a write permission"],
      ["everykey", "a user granted READ on every key"],
      ["registry", "a user granted READ on a Kubernetes storage prefix"],
    ] as const) {
      await check(`${what} is refused at the open, in the tool's sentence`, async () => {
        const refusal = refusalOf(await read(seed, "endpoint status"));
        must(
          refusal.includes(`${READ_TOOL} cannot run on this connection: `),
          `the refusal says: ${refusal.slice(0, 300)}`,
        );
        return refusal.slice(0, 160);
      });
    }
    await check("a key outside the reader's ranges is refused in the same words, existing or not", async () => {
      const present = refusalOf(await read("reader", "get /config/b"));
      const absent = refusalOf(await read("reader", "get /config/absent"));
      must(present === absent.replaceAll("/config/absent", "/config/b"), "the two refusals differ");
      must(!present.includes("/config/b") && !absent.includes("/config/absent"), "a refusal names the key");
      return present.slice(0, 160);
    });

    await check("the key space, leases, users and roles read the same after the run", async () => {
      await gatewayRemove(gateway, names.map(userOf), names.map(userOf));
      const difference = snapshotDiff(before, snapshot(store, true));
      must(difference === "", `the server changed:\n${difference.slice(0, 2000)}`);
      return "unchanged";
    });
  } finally {
    await gatewayRemove(gateway, names.map(userOf), names.map(userOf));
    rmSync(scratch, { recursive: true, force: true });
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
