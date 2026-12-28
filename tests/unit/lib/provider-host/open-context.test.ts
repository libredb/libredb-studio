/**
 * The open context core builds for an admitted provider package's engine (src/lib/provider-host/open-context.ts):
 * only the fields the declaration admits, core's own decisions, the deadline the caller derived from the engine's
 * connect budget, and the package's declared environment.
 *
 * Engines are composed in memory from the SDK's minimal manifest (tests/helpers/package-catalog.ts), except in the
 * connection string census, which composes each shipped package's own manifest; every secret is generated at run time. The trust material setting is kept per process, so the case that reads it runs the engine
 * that does not read it first.
 *
 * An engine with no register row reads the local file claim at its restrictive value, so the `database`
 * of its connections is read as a file name and checked against Studio's reserved paths: the whole file runs against a
 * storage location and providers directories under a scratch directory named by its real path
 * (tests/helpers/reserved-file-paths.ts), so the reserved storage case reaches the same step on every platform and
 * nothing of the checkout is read as reserved. No file mode, link or line ending is relied on.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as dns from "node:dns";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { parseGrantRegister } from "@/lib/grant-register";
import { DEFAULT_CONNECT_BUDGET_MS, type SocketEgress, UndeclaredEnvironmentError } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { READ_ROOTS_REQUIRED_SENTENCE } from "@/lib/db/compatibility";
import { egressDecision } from "@/lib/db/egress-decision";
import { DatabaseConfigError, StudioProfileRefusal } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { BLOCKED_HOST, LINK_LOCAL_HOST } from "@/lib/db/http/egress-policy";
import { RESERVED_STATE_DIRECTORY_PATH, RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { DEFAULT_POOL_CONFIG } from "@/lib/db/types";
import { setExtraCaCerts } from "../../../helpers/extra-ca-certs";
import {
  METADATA_HOST_REFUSED,
  packageConfirmationConnection,
  packageConnectBudget,
  packageEnvironment,
  packageOpenContext,
} from "@/lib/provider-host/open-context";
import { LAUNCH_DIRECTORY_VARIABLE } from "@/lib/provider-host/launch-directory";
import { recordedSocketEgressRefusal } from "@/lib/provider-host/socket-egress-refusals";
import { LITERAL_SEED_FILE, OPERATOR_SEED, TUNNEL_FAR_END } from "@/lib/types";
import { setEgressFlag } from "../../../helpers/egress-flag";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  opensLocalFile,
  hostPathGrants,
  packageRow,
  PLANTED_HOST_PATH_FIELDS,
  withCatalog,
  withDeclaredFields,
  withEngineRecord,
  withHostPathFields,
  withMetadataEndpoint,
  withOperatorOnlyFields,
  withStateDirectory,
} from "../../../helpers/package-catalog";
import { namingConfirmationReader } from "../../../helpers/planted-confirmation-readers";
import { committedPackageEngine } from "../../../helpers/committed-package-catalog";
import { takeReservedScratch } from "../../../helpers/reserved-file-paths";
import { nonEmptySubjects } from "../../../helpers/served-subjects";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { withStudioVersion } from "../../../helpers/studio-version";

/** A name that answers the instance metadata address, so the answer never depends on a platform's resolver. */
const METADATA_NAME = "metadata.acme.example";
const realDns = { ...dns };
mock.module("node:dns", () => ({
  ...realDns,
  lookup(
    hostname: string,
    options: dns.LookupAllOptions,
    callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
  ) {
    if (hostname === METADATA_NAME) callback(null, [{ address: "169.254.169.254", family: 4 }]);
    else realDns.lookup(hostname, options, callback);
  },
}));

const scratch = takeReservedScratch("libredb-open-context-");
const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

/** The engine of `id` composed from the minimal manifest changed by `edit`, as the server catalog holds it. */
function engineOf(id: string, edit: (engine: EditableEngine) => void = () => undefined): EngineRecord {
  const catalog = composeServerCatalog(
    [admittedFor(`acme-${id}`, admittedManifest(id, edit))],
    [],
    STUDIO_GRANT_REGISTER,
  );
  return catalog.engines.get(id) as EngineRecord;
}

/** Fields `host` and `password` only, a budget of 90 s, and the TLS modes `require` and `verify-full`. */
function narrowFields(engine: EditableEngine): void {
  engine.connection.fields = ["host", "password"];
  delete engine.connection.defaults;
  engine.connection.connectBudgetMs = 90_000;
  (engine.connection.tls as Record<string, unknown>).modes = ["require", "verify-full"];
}

const narrow = engineOf("acmeocnarrow", narrowFields);
const plain = engineOf("acmeocplain");

/** A connection of `engine` with `fields`. */
function connectionOf(engine: EngineRecord, fields: Record<string, unknown> = {}): EngineConnection {
  return { id: "conn-oc", name: "OC", type: engine.id, ...fields } as unknown as EngineConnection;
}

/** The refusal `build` throws. */
function refusalOf(build: () => unknown): DatabaseConfigError {
  try {
    build();
  } catch (error) {
    return error as DatabaseConfigError;
  }
  throw new Error("expected a refusal");
}

const signal = new AbortController().signal;
const ENV_SET = `ACME_OC_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
const flagBefore = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
afterAll(() => {
  delete process.env[ENV_SET];
  setEgressFlag(flagBefore);
  scratch.restore();
});

/** The error `service.lookup(host)` throws before any lookup is answered. */
function thrownAt(service: SocketEgress, host: string): unknown {
  try {
    service.lookup(host);
  } catch (error) {
    return error;
  }
  throw new Error(`expected the lookup of ${host} to be refused`);
}

/** What `lookup` hands the socket for `host`, asked as Node's socket asks with `all: true`: its error or its answers. */
function answerOf(lookup: LookupFunction, host: string): Promise<{ error: unknown; addresses: LookupAddress[] }> {
  return new Promise((resolve) => {
    lookup(host, { all: true }, (error, addresses) => {
      resolve({ error, addresses: Array.isArray(addresses) ? addresses : [] });
    });
  });
}

describe("the open context of a provider package's engine", () => {
  test("the open context carries the deadline, the connect budget and only the fields the declaration admits", () => {
    const password = randomUUID();
    const agentPassword = randomUUID();
    const deadline = Date.now() + packageConnectBudget(narrow);
    const ctx = packageOpenContext({
      connection: connectionOf(narrow, {
        host: "db.local",
        password,
        user: "writer",
        agentUser: "agent",
        agentPassword,
        sshTunnel: { enabled: false, host: "bastion", port: 22, username: "u", authMethod: "password" },
        zzzUndeclared: "x",
        ssl: { mode: "require" },
      }),
      engine: narrow,
      execution: {},
      deadline,
      signal,
    });

    expect(ctx.engine).toBe("acmeocnarrow");
    expect(ctx.connectionId).toBe("conn-oc");
    expect(ctx.connection).toEqual({ host: "db.local", password });
    expect(Object.isFrozen(ctx.connection)).toBe(true);
    expect(JSON.stringify(ctx)).not.toContain(agentPassword);
    expect(Object.keys(ctx).sort()).toEqual(
      [
        "connection",
        "connectionId",
        "deadline",
        "egress",
        "engine",
        "env",
        "policy",
        "pool",
        "signal",
        "socketEgress",
        "tls",
        "trust",
      ].sort(),
    );
    expect(ctx.deadline).toBe(deadline);
    expect(ctx.signal).toBe(signal);
    expect(packageConnectBudget(narrow)).toBe(90_000);
    expect(packageConnectBudget(plain)).toBe(DEFAULT_CONNECT_BUDGET_MS);
    expect(ctx.policy).toEqual({
      readOnly: false,
      sendsStatements: false,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    });

    const granted = packageOpenContext({
      connection: {
        ...connectionOf(plain, { managed: true }),
        [LITERAL_SEED_FILE]: true,
      } as EngineConnection,
      engine: plain,
      execution: { allowExternalFileAccess: true },
      deadline,
      signal,
    });
    expect(granted.connection).toEqual({});
    expect(granted.policy).toMatchObject({ allowExternalFileAccess: true, managed: true, literalSeedFile: true });
    expect(Object.hasOwn(granted, "tls")).toBe(false);
  });

  test("a bare host ending in one / is handed without it, as the open check read it, and a host an engine reads itself is handed as written", () => {
    const handed = (engine: EngineRecord, host: string) =>
      packageOpenContext({
        connection: connectionOf(engine, { host }),
        engine,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      }).connection.host;
    expect(handed(narrow, "127.0.0.1/")).toBe("127.0.0.1");
    expect(handed(narrow, "db.local")).toBe("db.local");
    expect(handed(narrow, "/")).toBe("/");
    const snowflake = committedPackageEngine("provider-snowflake", "snowflake").record;
    expect(handed(snowflake, "https://myorg-myacct.snowflakecomputing.com/")).toBe(
      "https://myorg-myacct.snowflakecomputing.com/",
    );
  });

  test("the open context carries Studio's version where the build reports one, read when it is built, and no key where it reports none", async () => {
    const version = randomUUID();
    const build = () =>
      packageOpenContext({
        connection: connectionOf(plain),
        engine: plain,
        execution: {},
        deadline: Date.now() + 60_000,
        signal,
      });

    const reported = await withStudioVersion(version, build);
    const unreported = await withStudioVersion(undefined, build);

    expect(reported.studioVersion).toBe(version);
    expect(Object.hasOwn(unreported, "studioVersion")).toBe(false);
  });

  test("the open context carries the statement timeout the request names, and no key where it names none", () => {
    const statementTimeoutMs = 1_000 + Math.floor(Math.random() * 60_000);
    const request = {
      connection: connectionOf(plain),
      engine: plain,
      execution: {},
      deadline: Date.now() + 60_000,
      signal,
    };

    const named = packageOpenContext({ ...request, statementTimeoutMs });
    const unnamed = packageOpenContext(request);

    expect(named.statementTimeoutMs).toBe(statementTimeoutMs);
    expect(Object.hasOwn(unnamed, "statementTimeoutMs")).toBe(false);
  });

  test("the open context states the query timeout an operator set on the connection, and no key where none is set", () => {
    const contextOf = (overrides: Record<string, unknown>) =>
      packageOpenContext({
        connection: connectionOf(plain, overrides),
        engine: plain,
        execution: {},
        deadline: Date.now() + 60_000,
        signal,
        statementTimeoutMs: 60_000,
      });
    expect(contextOf({ queryTimeout: 20_000 }).operatorQueryTimeoutMs).toBe(20_000);
    expect(Object.hasOwn(contextOf({}), "operatorQueryTimeoutMs")).toBe(false);
  });

  test("a field value outside the contract's value forms is refused by field, never by value", () => {
    const secret = randomUUID();
    for (const [field, value] of [
      ["host", { secret }],
      ["password", Number.NaN],
      ["host", [secret, 1]],
    ] as const) {
      const error = refusalOf(() =>
        packageOpenContext({
          connection: connectionOf(narrow, { [field]: value }),
          engine: narrow,
          execution: {},
          deadline: Date.now() + 1000,
          signal,
        }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe(
        `The connection's ${field} is not a value Studio hands a provider package: it takes a text, a finite number, true or false, or a list of texts.`,
      );
      expect(error.message).not.toContain(secret);
      expect(errorOutcome(error)).toBe("not-sent");
    }
    // A list of texts is handed on, on a field that names no file: an engine with no register row has its `database`
    // read as the file it opens, which must be text.
    const listed = packageOpenContext({
      connection: connectionOf(plain, { host: "h", port: 7001, user: ["a", "b"], password: null }),
      engine: plain,
      execution: {},
      deadline: Date.now() + 1000,
      signal,
    });
    expect(listed.connection).toEqual({ host: "h", port: 7001, user: ["a", "b"] });
  });

  test("tls is the connection's ssl only for a mode the declaration lists, and refused by name otherwise", () => {
    const caCert = randomUUID();
    const open = (ssl: unknown) =>
      packageOpenContext({
        connection: connectionOf(narrow, { ssl }),
        engine: narrow,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    expect(open({ mode: "verify-full", caCert, rejectUnauthorized: true, extra: 1 }).tls).toEqual({
      mode: "verify-full",
      caCert,
      rejectUnauthorized: true,
    });
    expect(Object.hasOwn(open(null), "tls")).toBe(false);
    for (const ssl of [{ mode: "disable" }, "require"]) {
      const error = refusalOf(() => open(ssl));
      expect(error.message).toBe(
        "The connection's TLS mode is not one its provider package declares for the engine, so Studio does not open it.",
      );
      expect(errorOutcome(error)).toBe("not-sent");
    }
    expect(refusalOf(() => open({ mode: "require", caCert: 1 })).message).toBe(
      "The connection's TLS caCert is not a text.",
    );
    expect(refusalOf(() => open({ mode: "require", rejectUnauthorized: "yes" })).message).toBe(
      "The connection's TLS rejectUnauthorized is not a boolean.",
    );
  });

  // A seed file's ssl may leave out the mode (src/lib/seed/types.ts), and release 1.3.0 read such a panel as
  // verify-full (nodeTlsMaterial in src/lib/db/http/node-transport.ts@58adba536): a 1.3 connection keeps opening.
  test("an ssl that names no mode is handed as verify-full where the engine lists it, and refused where it does not", () => {
    const caCert = randomUUID();
    const openOn = (engine: EngineRecord, ssl: unknown) =>
      packageOpenContext({
        connection: connectionOf(engine, { ssl }),
        engine,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    expect(openOn(narrow, {}).tls).toEqual({ mode: "verify-full" });
    expect(openOn(narrow, { caCert, rejectUnauthorized: true }).tls).toEqual({
      mode: "verify-full",
      caCert,
      rejectUnauthorized: true,
    });
    const requireOnly = engineOf("acmeocrequireonly", (engine) => {
      (engine.connection.tls as Record<string, unknown>).modes = ["require"];
    });
    const error = refusalOf(() => openOn(requireOnly, {}));
    expect(error.message).toBe(
      "The connection's TLS mode is not one its provider package declares for the engine, so Studio does not open it.",
    );
    expect(errorOutcome(error)).toBe("not-sent");
  });

  // The probe of `engines[].connection.tls.modes` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): its none, an empty list,
  // is a statement that the engine takes no TLS, while the reading natural to a member left out is every mode.
  test("an engine that lists no TLS mode is refused every ssl a connection sets, and one that lists the mode is handed it", () => {
    const noTls = engineOf("acmeocnotls", (engine) => {
      (engine.connection.tls as Record<string, unknown>).modes = [];
    });
    const open = (engine: EngineRecord) =>
      packageOpenContext({
        connection: connectionOf(engine, { ssl: { mode: "require" } }),
        engine,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    expect(open(narrow).tls).toEqual({ mode: "require" });
    const error = refusalOf(() => open(noTls));
    expect(error.message).toBe(
      "The connection's TLS mode is not one its provider package declares for the engine, so Studio does not open it.",
    );
    expect(errorOutcome(error)).toBe("not-sent");
  });

  test("trust material is read only for a declaration that reads it, and egress is core's decision", () => {
    const reads = engineOf("acmeoctrust", (engine) => {
      engine.connection.readsTrustMaterial = true;
    });
    const before = process.env.NODE_EXTRA_CA_CERTS;
    setExtraCaCerts(`/nonexistent-${randomUUID()}/ca.pem`);
    try {
      const notRead = packageOpenContext({
        connection: connectionOf(plain),
        engine: plain,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
      expect(notRead.trust).toEqual({ certificates: [] });
      expect(notRead.egress).toEqual(egressDecision());
      const error = refusalOf(() =>
        packageOpenContext({
          connection: connectionOf(reads),
          engine: reads,
          execution: {},
          deadline: Date.now() + 1000,
          signal,
        }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message.startsWith("Invalid NODE_EXTRA_CA_CERTS:")).toBe(true);
    } finally {
      // The refused file is kept per process until forgotten, so the census below reads the variable afresh.
      setExtraCaCerts(before);
    }
  });

  test("a declaration that leaves its connect budget out is waited for the host's default budget", () => {
    // The member left out, the declaration's only spelling of an engine that takes the host's default (#3252).
    const leftOut = engineOf("acmeocnobudget", (engine) => {
      delete (engine.connection as { connectBudgetMs?: number }).connectBudgetMs;
    });

    expect(leftOut.catalog.connectBudgetMs).toBeNull();
    expect(packageConnectBudget(leftOut)).toBe(DEFAULT_CONNECT_BUDGET_MS);
    // The control: a budget the declaration states is the one the host waits for.
    expect(packageConnectBudget(narrow)).toBe(90_000);
  });

  test("a declaration that leaves the trust material claim out is handed no certificate", () => {
    // The member left out, the declaration's only spelling of a provider that reads no trust material (#3252).
    const leftOut = engineOf("acmeocnotrust", (engine) => {
      delete (engine.connection as { readsTrustMaterial?: boolean }).readsTrustMaterial;
    });
    const before = process.env.NODE_EXTRA_CA_CERTS;
    // A file no read could open, so a context that read the trust material would be refused, not handed none.
    setExtraCaCerts(`/nonexistent-${randomUUID()}/ca.pem`);
    try {
      expect(leftOut.connection.readsTrustMaterial).toBe(false);
      const context = packageOpenContext({
        connection: connectionOf(leftOut),
        engine: leftOut,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
      expect(context.trust).toEqual({ certificates: [] });
    } finally {
      setExtraCaCerts(before);
    }
  });

  test("the environment reader answers a declared name from the process and refuses any other by name, never reading it", () => {
    const value = randomUUID();
    process.env[ENV_SET] = value;
    const manifest = admittedManifest("acmeocenv");
    const declared = { ...manifest, runtime: { ...manifest.runtime, env: [{ name: ENV_SET, purpose: "a test" }] } };
    const env = packageEnvironment(declared);
    expect(env.get(ENV_SET)).toBe(value);
    expect(() => env.get("PATH")).toThrow(UndeclaredEnvironmentError);
    expect(() => packageEnvironment(manifest).get(ENV_SET)).toThrow(UndeclaredEnvironmentError);
  });

  test("the pool is core's default for a shared session and the owner's share for an owned one", () => {
    const open = (execution: Record<string, unknown>) =>
      packageOpenContext({
        connection: connectionOf(plain),
        engine: plain,
        execution,
        deadline: Date.now() + 1000,
        signal,
      }).pool;
    expect(open({})).toEqual({ ...DEFAULT_POOL_CONFIG });
    expect(open({ owner: "sub-1", ownerPoolMax: 3 })).toEqual({ ...DEFAULT_POOL_CONFIG, min: 0, max: 3 });
  });

  test("the pool is the metadata session's smaller pool when the open asks for it, shared and owned", () => {
    const pool = { min: 0, max: 2 } as const;
    const open = (execution: Record<string, unknown>) =>
      packageOpenContext({
        connection: connectionOf(plain),
        engine: plain,
        execution,
        deadline: Date.now() + 1000,
        signal,
        pool,
      }).pool;
    expect(open({})).toEqual({ ...DEFAULT_POOL_CONFIG, min: 0, max: 2 });
    expect(open({ owner: "sub-1", ownerPoolMax: 7 })).toEqual({ ...DEFAULT_POOL_CONFIG, min: 0, max: 2 });
  });
});

describe("a declared path variable the environment reader hands a package", () => {
  // Paths are built with node:path for the running platform, so a value relative on one platform is relative on all
  // three ("ic" and "relative-dir" carry no root or drive), and the launch directory is the scratch's absolute root.
  const ENV_PATH = `ACME_OC_PATH_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const ENV_PLAIN = `ACME_OC_PLAIN_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const launchBefore = process.env[LAUNCH_DIRECTORY_VARIABLE];
  const manifest = admittedManifest("acmeocpath");
  const declared = {
    ...manifest,
    runtime: {
      ...manifest.runtime,
      env: [
        { name: ENV_PATH, purpose: "a test", path: true as const },
        { name: ENV_PLAIN, purpose: "a test" },
      ],
    },
  };
  const launchDirectory = scratch.directory;

  /** Runs `body` with the launch directory set to `value`, or unset where it is undefined, and restores it after. */
  function withLaunchDirectory(value: string | undefined, body: () => void): void {
    if (value === undefined) delete process.env[LAUNCH_DIRECTORY_VARIABLE];
    else process.env[LAUNCH_DIRECTORY_VARIABLE] = value;
    try {
      body();
    } finally {
      if (launchBefore === undefined) delete process.env[LAUNCH_DIRECTORY_VARIABLE];
      else process.env[LAUNCH_DIRECTORY_VARIABLE] = launchBefore;
    }
  }

  afterAll(() => {
    delete process.env[ENV_PATH];
    delete process.env[ENV_PLAIN];
  });

  test("a declared path variable's relative value is handed resolved against the launch directory", () => {
    const relative = path.join("ic", randomUUID());
    process.env[ENV_PATH] = relative;
    withLaunchDirectory(launchDirectory, () => {
      expect(packageEnvironment(declared).get(ENV_PATH)).toBe(path.resolve(launchDirectory, relative));
    });
  });

  test("an absolute value, a blank value and a variable not declared as a path are handed as set", () => {
    withLaunchDirectory(launchDirectory, () => {
      const env = packageEnvironment(declared);
      const absolute = path.join(scratch.directory, randomUUID());
      for (const value of [absolute, "", "   "]) {
        process.env[ENV_PATH] = value;
        expect({ value, handed: env.get(ENV_PATH) }).toEqual({ value, handed: value });
      }
      delete process.env[ENV_PATH];
      expect(env.get(ENV_PATH)).toBeUndefined();
      const relative = path.join("ic", randomUUID());
      process.env[ENV_PLAIN] = relative;
      expect(env.get(ENV_PLAIN)).toBe(relative);
    });
  });

  test("with no launch directory a relative value is handed as set", () => {
    const relative = path.join("ic", randomUUID());
    process.env[ENV_PATH] = relative;
    withLaunchDirectory(undefined, () => {
      expect(packageEnvironment(declared).get(ENV_PATH)).toBe(relative);
    });
  });

  test("a launch directory that is not absolute is refused by name", () => {
    process.env[ENV_PATH] = path.join("ic", randomUUID());
    for (const value of ["relative-dir", ""]) {
      withLaunchDirectory(value, () => {
        let thrown: unknown;
        try {
          packageEnvironment(declared).get(ENV_PATH);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(DatabaseConfigError);
        expect((thrown as Error).message).toContain(LAUNCH_DIRECTORY_VARIABLE);
      });
    }
  });
});

describe("control 3.8: the read-only policy a package's open is handed", () => {
  test("the policy is read-only where the caller's execution context asks for readOnly, and a read-only statement session's exactly where it asks for both readOnly and sendsStatements", () => {
    // `plain`'s grant requires read roots, without which its read-only statement session is refused before the policy.
    const policy = (execution: Record<string, unknown>) => {
      const { readOnly, sendsStatements, refuseWrites } = packageOpenContext({
        connection: connectionOf(plain, { agentReadRoots: [randomUUID()] }),
        engine: plain,
        execution,
        deadline: Date.now() + 1000,
        signal,
      }).policy;
      return { readOnly, sendsStatements, refuseWrites };
    };
    expect(policy({ readOnly: true, sendsStatements: true })).toEqual({
      readOnly: true,
      sendsStatements: true,
      refuseWrites: false,
    });
    // readOnly without sendsStatements is the read-only metadata session's policy: read-only, sending no statement.
    for (const execution of [{ readOnly: true }, { readOnly: true, sendsStatements: false }]) {
      expect({ execution, policy: policy(execution) }).toEqual({
        execution,
        policy: { readOnly: true, sendsStatements: false, refuseWrites: false },
      });
    }
    // sendsStatements without readOnly, or neither, is the editor's policy: a statement-sending session is read-only
    // here.
    const editorLike: Record<string, unknown>[] = [
      { sendsStatements: true },
      {},
      { readOnly: false, sendsStatements: true },
    ];
    for (const execution of editorLike) {
      expect({ execution, policy: policy(execution) }).toEqual({
        execution,
        policy: { readOnly: false, sendsStatements: false, refuseWrites: false },
      });
    }
  });

  test("the policy refuses writes exactly where the connection's read-only switch is on, whatever the session", () => {
    // `plain`'s grant requires read roots, without which its read-only statement session is refused before the policy.
    const refuseWrites = (fields: Record<string, unknown>, execution: Record<string, unknown>) =>
      packageOpenContext({
        connection: connectionOf(plain, { ...fields, agentReadRoots: [randomUUID()] }),
        engine: plain,
        execution,
        deadline: Date.now() + 1000,
        signal,
      }).policy.refuseWrites;
    // The switch is the connection's own mode (a seed's `readOnly: true`, the dialog's toggle), not the session's: an
    // editor session on a read-only connection refuses writes, and a read-only agent session on a writable one does not
    // on that account.
    for (const execution of [{}, { readOnly: true }, { readOnly: true, sendsStatements: true }]) {
      expect({ execution, refuseWrites: refuseWrites({ readOnly: true }, execution) }).toEqual({
        execution,
        refuseWrites: true,
      });
      for (const fields of [{}, { readOnly: false }, { readOnly: "true" }]) {
        expect({ execution, fields, refuseWrites: refuseWrites(fields, execution) }).toEqual({
          execution,
          fields,
          refuseWrites: false,
        });
      }
    }
  });
});

describe("the seed id a package's open is handed", () => {
  test("the open context carries the seed's id exactly where the connection is the operator's seed of that id", () => {
    const open = (id: string) =>
      packageOpenContext({
        connection: { ...connectionOf(plain), id, seedId: "acme" },
        engine: plain,
        execution: {},
        deadline: Date.now() + packageConnectBudget(plain),
        signal,
      });

    const seeded = open("seed:acme");
    expect(seeded.seedId).toBe("acme");
    expect(seeded.connectionId).toBe("seed:acme");
    // An inline record's own seedId, and a seed id that is not the connection's, never reach the package.
    for (const id of ["user-conn", "seed:other"]) {
      const ctx = open(id);
      expect(Object.hasOwn(ctx, "seedId")).toBe(false);
      expect(ctx.connectionId).toBe(id);
    }
  });
});

describe("the socket egress service of a package's open", () => {
  test("an entry of the operator's seed file is handed a decision that reaches private hosts; a seed id alone is not", async () => {
    setEgressFlag("true");
    const open = (fields: object) =>
      packageOpenContext({
        connection: { ...connectionOf(plain), id: "seed:acme", seedId: "acme", managed: true, ...fields },
        engine: plain,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    const seeded = open({ [OPERATOR_SEED]: true });
    const service = seeded.socketEgress as SocketEgress;
    expect(seeded.egress).toEqual({ blocksPrivateHosts: false, source: "set" });
    expect(typeof service.lookup("10.0.0.1")).toBe("function");
    const loopback = await answerOf(service.lookup("localhost"), "localhost");
    expect(loopback.error).toBeNull();
    // The addresses no connection reaches stay refused for the operator's entry too, in every form.
    for (const host of [
      "169.254.169.254",
      "::ffff:169.254.169.254",
      "[::ffff:a9fe:a9fe]",
      "64:ff9b::a9fe:a9fe",
      "fd00:ec2::254",
      "fe80::1",
      "::1%lo",
    ]) {
      expect((thrownAt(service, host) as Error).message).toBe(LINK_LOCAL_HOST);
    }
    // A name that resolves to one is refused at its answer.
    const named = await answerOf(service.lookup(METADATA_NAME), METADATA_NAME);
    expect((named.error as Error).message).toBe(LINK_LOCAL_HOST);
    expect(named.addresses).toEqual([]);

    // A row others wrote carries the id and no mark, as a discovered or governed one does, and so does an inline record.
    for (const fields of [{}, { literal: true }, { [LITERAL_SEED_FILE]: true }, { id: "user-conn" }]) {
      const guarded = open(fields);
      expect(guarded.egress).toEqual({ blocksPrivateHosts: true, source: "set" });
      expect((thrownAt(guarded.socketEgress as SocketEgress, "10.0.0.1") as Error).message).toBe(BLOCKED_HOST);
    }
  });

  test("the open context carries a socket egress service built from the process's egress decision, which refuses as core's not-sent configuration error", async () => {
    const openUnder = (flag: string | undefined) => {
      setEgressFlag(flag);
      return packageOpenContext({
        connection: connectionOf(plain),
        engine: plain,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    };
    const refusedAs = (error: unknown, sentence: string) => {
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect((error as Error).message).toBe(sentence);
      expect(errorOutcome(error)).toBe("not-sent");
    };

    const blocking = openUnder("true");
    const service = blocking.socketEgress as SocketEgress;
    expect(blocking.egress).toEqual({ blocksPrivateHosts: true, source: "set" });
    expect(Object.isFrozen(service)).toBe(true);
    refusedAs(thrownAt(service, "127.0.0.1"), BLOCKED_HOST);
    refusedAs(thrownAt(service, "10.0.0.1"), BLOCKED_HOST);
    // The guard's sentence wins where both rules refuse, as for a legacy dial.
    refusedAs(thrownAt(service, "169.254.169.254"), BLOCKED_HOST);
    // A name is checked at its DNS answer, which the socket receives as the lookup's error.
    const named = await answerOf(service.lookup("localhost"), "localhost");
    refusedAs(named.error, BLOCKED_HOST);
    expect(named.addresses).toEqual([]);

    const allowing = openUnder(undefined).socketEgress as SocketEgress;
    refusedAs(thrownAt(allowing, "169.254.169.254"), LINK_LOCAL_HOST);
    refusedAs(thrownAt(allowing, "fe80::1%lo"), LINK_LOCAL_HOST);
    expect(typeof allowing.lookup("127.0.0.1")).toBe("function");
    const loopback = await answerOf(allowing.lookup("localhost"), "localhost");
    expect(loopback.error).toBeNull();
    expect(loopback.addresses.length).toBeGreaterThan(0);
    for (const { address } of loopback.addresses) expect(["127.0.0.1", "::1"]).toContain(address);
  });
});

describe("control 3.40: the metadata egress service of a package's open", () => {
  const suffix = randomUUID().replaceAll("-", "_").toUpperCase();
  const OPT_IN = `ACME_OC_IDENTITY_${suffix}`;
  const HOST = `ACME_OC_METADATA_${suffix}`;
  const DEFAULT_HOST = "169.254.169.254";
  const SEEDED = { id: "seed:meta", seedId: "meta", managed: true, host: "db.acme.example" };

  /** An engine whose manifest declares the metadata endpoint, granted `metadataEndpoint` by its row where `granted`. */
  const endpointEngine = (id: string, granted: boolean, declared = true): EngineRecord => {
    const manifest = admittedManifest(
      id,
      undefined,
      [],
      declared ? withMetadataEndpoint(OPT_IN, HOST, DEFAULT_HOST) : () => undefined,
    );
    const pkg = admittedFor(`acme-${id}`, manifest);
    const register = parseGrantRegister([packageRow(pkg, id, { metadataEndpoint: granted })], []);
    return composeServerCatalog([pkg], [], register).engines.get(id) as EngineRecord;
  };
  const granted = endpointEngine("acmeocmeta", true);
  const contextOf = (engine: EngineRecord, fields: Record<string, unknown> = SEEDED) =>
    packageOpenContext({
      connection: connectionOf(engine, fields),
      engine,
      execution: {},
      deadline: Date.now() + 1000,
      signal,
    });
  /** Runs `body` with the opt-in variable set to `optIn` and the host variable to `host`, each unset for undefined. */
  const under = <T>(optIn: string | undefined, host: string | undefined, body: () => T): T => {
    const set = (name: string, value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    set(OPT_IN, optIn);
    set(HOST, host);
    try {
      return body();
    } finally {
      delete process.env[OPT_IN];
      delete process.env[HOST];
    }
  };
  const refusedAs = (error: unknown, sentence: string) => {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe(sentence);
    expect(errorOutcome(error)).toBe("not-sent");
  };

  test("a granted, opted-in, operator-seeded open is handed a metadata egress that answers its one declared host at a link-local address", async () => {
    setEgressFlag(undefined);
    const atDefault = under("true", undefined, () => contextOf(granted).metadataEgress as SocketEgress);
    expect(Object.isFrozen(atDefault)).toBe(true);
    const answered = await answerOf(atDefault.lookup(DEFAULT_HOST), DEFAULT_HOST);
    expect(answered.error).toBeNull();
    expect(answered.addresses.map(({ address }) => address)).toEqual([DEFAULT_HOST]);

    // The host variable, where set, names the one host instead of the default, its port read past.
    const named = under("true", "169.254.169.253:8080", () => contextOf(granted).metadataEgress as SocketEgress);
    const elsewhere = await answerOf(named.lookup("169.254.169.253"), "169.254.169.253");
    expect(elsewhere.error).toBeNull();
    expect(elsewhere.addresses.map(({ address }) => address)).toEqual(["169.254.169.253"]);
    refusedAs(thrownAt(named, DEFAULT_HOST), METADATA_HOST_REFUSED);

    // The operator's private host guard still applies to the declared host, in its own sentence.
    setEgressFlag("true");
    const guarded = under("true", undefined, () => contextOf(granted).metadataEgress as SocketEgress);
    refusedAs(thrownAt(guarded, DEFAULT_HOST), BLOCKED_HOST);
    setEgressFlag(undefined);
  });

  test("a browser-sent connection is handed none", () => {
    setEgressFlag(undefined);
    under("true", undefined, () => {
      // A connection a browser or a client sends is never the operator's (its managed flag is false), and a seed
      // file read in literal mode is written from data its users control.
      const browser = contextOf(granted, { id: "conn-meta", managed: false, host: "db.acme.example" });
      const literal = contextOf(granted, { ...SEEDED, [LITERAL_SEED_FILE]: true });
      const unmarked = contextOf(granted, { id: "conn-meta", host: "db.acme.example" });
      for (const ctx of [browser, literal, unmarked]) expect(Object.hasOwn(ctx, "metadataEgress")).toBe(false);
      expect(Object.hasOwn(contextOf(granted), "metadataEgress")).toBe(true);
    });
  });

  test("without the operator's opt-in it is handed none", () => {
    setEgressFlag(undefined);
    for (const optIn of [undefined, "", "TRUE", "True", " true", "true ", "1", "yes"]) {
      const ctx = under(optIn, undefined, () => contextOf(granted));
      expect([optIn, Object.hasOwn(ctx, "metadataEgress")]).toEqual([optIn, false]);
    }
  });

  test("without the grant it is handed none", () => {
    setEgressFlag(undefined);
    under("true", undefined, () => {
      // A declared endpoint whose row does not grant it, and a row that grants it to a manifest declaring none.
      const ungranted = endpointEngine("acmeocmetanogrant", false);
      const undeclared = endpointEngine("acmeocmetanone", true, false);
      expect(ungranted.grants.metadataEndpoint).toBe(false);
      expect(undeclared.grants.metadataEndpoint).toBe(false);
      expect(granted.grants.metadataEndpoint).toBe(true);
      for (const engine of [ungranted, undeclared, plain]) {
        expect(Object.hasOwn(contextOf(engine), "metadataEgress")).toBe(false);
      }
    });
  });

  test("the metadata egress refuses every other host in core's sentence, not sent", async () => {
    setEgressFlag(undefined);
    const service = under("true", undefined, () => contextOf(granted).metadataEgress as SocketEgress);
    // The connection's own host, another link-local address, a name and a loopback address are all refused.
    for (const host of ["db.acme.example", "169.254.169.253", "metadata.google.internal", "127.0.0.1", ""]) {
      const refused = thrownAt(service, host);
      refusedAs(refused, METADATA_HOST_REFUSED);
      // Recorded as core's own refusal, so a package that rejects with it is answered in core's words.
      expect(recordedSocketEgressRefusal(refused)?.message).toBe(METADATA_HOST_REFUSED);
    }
    expect(METADATA_HOST_REFUSED).not.toContain("db.acme.example");
    // A host variable that names no host leaves no host the service answers.
    const unreadable = under("true", "http://169.254.169.254", () => contextOf(granted).metadataEgress as SocketEgress);
    for (const host of [DEFAULT_HOST, "http://169.254.169.254"])
      refusedAs(thrownAt(unreadable, host), METADATA_HOST_REFUSED);
  });

  test("the socket egress of the same open still refuses a link-local address", () => {
    setEgressFlag(undefined);
    const ctx = under("true", undefined, () => contextOf(granted));
    expect(Object.hasOwn(ctx, "metadataEgress")).toBe(true);
    refusedAs(thrownAt(ctx.socketEgress, DEFAULT_HOST), LINK_LOCAL_HOST);
  });
});

describe("control 3.50: the SSH tunnel a package's open runs through", () => {
  test("a tunnelled package open is handed the local end and the far end, never the record's address as the far end", () => {
    const password = randomUUID();
    const privateKey = randomUUID();
    const passphrase = randomUUID();
    const bastion = `bastion-${randomUUID()}.example`;
    const record = {
      host: "db.internal",
      port: 5432,
      sshTunnel: {
        enabled: true,
        host: bastion,
        port: 22,
        username: "jump",
        authMethod: "privateKey",
        password,
        privateKey,
        passphrase,
      },
    };
    const farEnd = { host: "far.example", port: 7001 };
    // The copy core opens with, as `tunnelledConnection` in src/lib/db/factory.ts makes it: the local end as `host` and
    // `port`, and the far end, read off the tunnel and deliberately unequal to the record's address, under the marker.
    const tunnelled = (engine: EngineRecord) =>
      ({
        ...connectionOf(engine, record),
        host: "127.0.0.1",
        port: 40123,
        [TUNNEL_FAR_END]: farEnd,
      }) as EngineConnection;
    const open = (engine: EngineRecord, connection: EngineConnection) =>
      packageOpenContext({
        connection,
        engine,
        execution: {},
        deadline: Date.now() + packageConnectBudget(engine),
        signal,
      });

    const ctx = open(plain, tunnelled(plain));
    expect([ctx.connection.host, ctx.connection.port]).toEqual(["127.0.0.1", 40123]);
    expect(ctx.tunnelFarEnd).toEqual(farEnd);
    expect(ctx.tunnelFarEnd).not.toEqual({ host: "db.internal", port: 5432 });
    expect(Object.isFrozen(ctx.tunnelFarEnd)).toBe(true);
    expect(Object.hasOwn(ctx, "tunnelRoute")).toBe(false);
    // Every member but the environment reader and the signal, which hold no connection value.
    const text = JSON.stringify({ ...ctx, env: undefined, signal: undefined });
    for (const secret of [password, privateKey, passphrase, bastion]) expect(text).not.toContain(secret);

    // A declaration naming `host` and not `port` is still handed the local port, so the tunnel core opened is usable.
    const narrowed = open(narrow, tunnelled(narrow));
    expect([narrowed.connection.host, narrowed.connection.port]).toEqual(["127.0.0.1", 40123]);
    expect(narrowed.tunnelFarEnd).toEqual(farEnd);

    // No far end: no `tunnelFarEnd`, and no field the declaration does not name, as before.
    const untunnelled = open(narrow, connectionOf(narrow, { host: "db.internal", port: 5432 }));
    expect(Object.hasOwn(untunnelled, "tunnelFarEnd")).toBe(false);
    expect(untunnelled.connection).toEqual({ host: "db.internal" });
  });
});

describe("control 3.45: the local file a package's open is handed", () => {
  /** `engine` opening a local file by its database alone: it leaves its connection string record out (#3253). */
  const opensFileByDatabase = (engine: EditableEngine): void => {
    opensLocalFile(engine);
    delete (engine.connection as Record<string, unknown>).connectionString;
  };

  test("a record granted a local file is handed the file core admitted, as an absolute path or the in-memory name, and a record not granted one is handed none", () => {
    const granted = admittedFor("acme-ocfile", admittedManifest("acmeocfile", opensLocalFile));
    const noString = admittedFor("acme-ocfilenostring", admittedManifest("acmeocfilenostring", opensFileByDatabase));
    const refused = admittedFor("acme-ocnofile", admittedManifest("acmeocnofile"));
    const fileNoRow = admittedFor("acme-ocfilenorow", admittedManifest("acmeocfilenorow", opensLocalFile));
    const serverNoRow = admittedFor("acme-ocservernorow", admittedManifest("acmeocservernorow"));
    const catalog = composeServerCatalog(
      [granted, noString, refused, fileNoRow, serverNoRow],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([
        packageRow(granted, "acmeocfile", { opensLocalFile: true }),
        packageRow(noString, "acmeocfilenostring", { opensLocalFile: true }),
        packageRow(refused, "acmeocnofile", { opensLocalFile: false }),
      ]),
    );
    const contextOf = (id: string, fields: Record<string, unknown>) => {
      const engine = catalog.engines.get(id) as EngineRecord;
      return packageOpenContext({
        connection: connectionOf(engine, fields),
        engine,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    };
    const absolute = path.join(scratch.directory, "acme.db");

    // A relative name is resolved against the working directory, an absolute one is handed as it is.
    const relative = contextOf("acmeocfile", { database: "data/app.db" });
    expect(relative.admittedFile).toBe(path.resolve("data/app.db"));
    expect(relative.connection).toEqual({ database: "data/app.db" });
    expect(contextOf("acmeocfile", { database: absolute }).admittedFile).toBe(absolute);
    expect(contextOf("acmeocfile", { database: ":memory:" }).admittedFile).toBe(":memory:");
    // A connection string the declaration accepts names the file, after its scheme.
    expect(contextOf("acmeocfile", { database: "x.db", connectionString: "file:data/y.db" }).admittedFile).toBe(
      path.resolve("data/y.db"),
    );
    // One the declaration does not accept is not read: `database` names the file.
    expect(contextOf("acmeocfilenostring", { database: "x.db", connectionString: "file:data/y.db" }).admittedFile).toBe(
      path.resolve("x.db"),
    );
    // No name, or an empty one, hands no file, so the package's own open refuses it in its own words.
    for (const fields of [{}, { database: "" }]) {
      expect(Object.hasOwn(contextOf("acmeocfile", fields), "admittedFile")).toBe(false);
    }

    // A declaration and a row that both state no local file: none, whatever the connection holds, a caller's own
    // `admittedFile` included.
    const none = contextOf("acmeocnofile", { database: absolute, admittedFile: absolute });
    expect(Object.hasOwn(none, "admittedFile")).toBe(false);
    expect(none.connection).toEqual({ database: absolute });

    // With no row the claim reads its restrictive value, so the file is admitted whatever the declaration states.
    expect(contextOf("acmeocfilenorow", { database: absolute }).admittedFile).toBe(absolute);
    expect(contextOf("acmeocservernorow", { host: "h", database: "app" }).admittedFile).toBe(path.resolve("app"));

    // Every refusal is core's, not-sent, naming no provider.
    const error = refusalOf(() => contextOf("acmeocfile", { database: scratch.storageFile }));
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(RESERVED_STORAGE_PATH);
    expect(error.provider).toBeUndefined();
    expect(errorOutcome(error)).toBe("not-sent");
  });

  /** The open context of `id` in a catalog of `admitted` whose register rows all state no local file. */
  const rowRefusedContext = (
    admitted: readonly ReturnType<typeof admittedFor>[],
    ids: readonly string[],
    id: string,
    fields: Record<string, unknown>,
  ) => {
    const catalog = composeServerCatalog(
      admitted,
      [],
      STUDIO_GRANT_REGISTER.withPackageRows(
        admitted.map((pkg, index) => packageRow(pkg, ids[index] as string, { opensLocalFile: false })),
      ),
    );
    const engine = catalog.engines.get(id) as EngineRecord;
    return packageOpenContext({
      connection: connectionOf(engine, fields),
      engine,
      execution: {},
      deadline: Date.now() + 1000,
      signal,
    });
  };

  // The probe of `engines[].connection.opensLocalFile` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): at its none, false,
  // under a row that grants no local file, the reserved-path refusal is skipped and the name is handed on as a field.
  test("a database path that names Studio's storage is refused for an engine granted a local file, and handed on for one that is not", () => {
    const declaring = admittedFor("acme-ocdeclfile", admittedManifest("acmeocdeclfile", opensLocalFile));
    const plainFile = admittedFor("acme-ocplainfile", admittedManifest("acmeocplainfile"));
    const ids = ["acmeocdeclfile", "acmeocplainfile"];
    const fields = { database: scratch.storageFile };

    const error = refusalOf(() => rowRefusedContext([declaring, plainFile], ids, "acmeocdeclfile", fields));
    expect(error.message).toBe(RESERVED_STORAGE_PATH);
    expect(errorOutcome(error)).toBe("not-sent");
    const handed = rowRefusedContext([declaring, plainFile], ids, "acmeocplainfile", fields);
    expect(Object.hasOwn(handed, "admittedFile")).toBe(false);
    expect(handed.connection).toEqual(fields);
  });

  // A local file engine that leaves `connection.connectionString.accepted` out reads it as false: the reserved-path
  // refusal is not applied to the connection string, which is not read at all.
  test("a connection string that names Studio's storage is refused for a local file engine that accepts the string, and not read for one that does not", () => {
    const accepting = admittedFor("acme-ocstringfile", admittedManifest("acmeocstringfile", opensLocalFile));
    const declining = admittedFor("acme-ocnostringfile", admittedManifest("acmeocnostringfile", opensFileByDatabase));
    const ids = ["acmeocstringfile", "acmeocnostringfile"];
    const fields = { database: "x.db", connectionString: scratch.storageFile };

    const error = refusalOf(() => rowRefusedContext([accepting, declining], ids, "acmeocstringfile", fields));
    expect(error.message).toBe(RESERVED_STORAGE_PATH);
    expect(errorOutcome(error)).toBe("not-sent");
    expect(rowRefusedContext([accepting, declining], ids, "acmeocnostringfile", fields).admittedFile).toBe(
      path.resolve("x.db"),
    );
  });

  /** The open context of `id` in `catalog` for a connection of `fields`. */
  const contextIn = (catalog: ReturnType<typeof composeServerCatalog>, id: string, fields: Record<string, unknown>) => {
    const engine = catalog.engines.get(id) as EngineRecord;
    return packageOpenContext({
      connection: connectionOf(engine, fields),
      engine,
      execution: {},
      deadline: Date.now() + 1000,
      signal,
    });
  };

  test("an engine record under a row that grants no local file is handed the same open context whether or not it accepts a connection string", () => {
    const listing = admittedFor(
      "acme-ocrowstring",
      admittedManifest("acmeocrowstring", (engine) => (engine.connection.fields as string[]).push("connectionString")),
    );
    const declining = composeServerCatalog(
      [listing],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(listing, "acmeocrowstring", { opensLocalFile: false })]),
    );
    expect(declining.engines.get("acmeocrowstring")?.connection.connectionStringAccepted).toBe(false);
    const accepting = withEngineRecord(declining, "acmeocrowstring", (engine) => ({
      ...engine,
      connection: { ...engine.connection, connectionStringAccepted: true },
    }));
    const fields = { host: "db.local", database: "app", connectionString: scratch.storageFile };
    const handed = (catalog: typeof declining) => {
      const context = contextIn(catalog, "acmeocrowstring", fields);
      return { admitsFile: Object.hasOwn(context, "admittedFile"), connection: context.connection };
    };

    expect(handed(accepting)).toEqual(handed(declining));
    expect(handed(declining)).toEqual({ admitsFile: false, connection: fields });
  });

  test("a connection of an engine that opens a local file and lists no connectionString is handed no connection string, and its file is named by its database", () => {
    const pkg = admittedFor("acme-ocdbfile", admittedManifest("acmeocdbfile", opensFileByDatabase));
    const catalog = composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, "acmeocdbfile", { opensLocalFile: true })]),
    );
    const context = contextIn(catalog, "acmeocdbfile", { database: "x.db", connectionString: "file:data/y.db" });

    expect(context.admittedFile).toBe(path.resolve("x.db"));
    expect(Object.hasOwn(context.connection, "connectionString")).toBe(false);
  });

  test("an engine with no row that declares no local file is read as opening one: its file is named by its database, and a connection string it lists is handed on as its field", () => {
    const pkg = admittedFor(
      "acme-ocnorowstring",
      admittedManifest("acmeocnorowstring", (engine) =>
        (engine.connection.fields as string[]).push("connectionString"),
      ),
    );
    const catalog = composeServerCatalog([pkg], [], STUDIO_GRANT_REGISTER.withPackageRows([]));
    const engine = catalog.engines.get("acmeocnorowstring") as EngineRecord;
    expect(engine.grants.opensLocalFile).toBe(true);
    expect(engine.connection.connectionStringAccepted).toBe(false);
    const connectionString = `file:${randomUUID()}.db`;
    const context = contextIn(catalog, "acmeocnorowstring", { host: "db.local", database: "app", connectionString });

    expect(context.admittedFile).toBe(path.resolve("app"));
    expect(context.connection.connectionString).toBe(connectionString);
  });
});

describe("the state directory an engine declares, against a package's local file", () => {
  test("a package engine's local file in a declared state directory is refused before its open, naming no provider", async () => {
    const granted = admittedFor("acme-ocstated", admittedManifest("acmeocstated", opensLocalFile));
    const composed = composeServerCatalog(
      [granted],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(granted, "acmeocstated", { opensLocalFile: true })]),
    );
    const declared = Object.freeze({ name: "acme-state", environment: "ACME_STATE_ROOT" });
    const catalog = withEngineRecord(composed, "acmeocstated", (engine) => ({ ...engine, stateDirectory: declared }));
    const engine = catalog.engines.get("acmeocstated") as EngineRecord;
    const root = path.join(path.dirname(scratch.storageFile), declared.name);
    await withCatalog(catalog, () => {
      const error = refusalOf(() =>
        packageOpenContext({
          connection: connectionOf(engine, { database: path.join(root, "x.db") }),
          engine,
          execution: {},
          deadline: Date.now() + 1000,
          signal,
        }),
      );
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe(RESERVED_STATE_DIRECTORY_PATH);
      expect(error.provider).toBeUndefined();
      expect(errorOutcome(error)).toBe("not-sent");
    });
  });
});

describe("the fields a package's open is handed that only the operator's seed file sets", () => {
  test("a field declared with no dialog reaches the package's open, and a host path field reaches it only as admitted", () => {
    const declaring = (engine: EditableEngine) => withOperatorOnlyFields(["acmePolicy"])(engine);
    const pkg = admittedFor("acme-ocoperator", admittedManifest("acmeocoperator", declaring));
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(pkg, "acmeocoperator", { connectionFieldClasses: [{ field: "acmePolicy", class: "identity" }] }),
    ]);
    const engine = composeServerCatalog([pkg], [], register).engines.get("acmeocoperator") as EngineRecord;
    const contextOf = (record: EngineRecord, fields: Record<string, unknown>) =>
      packageOpenContext({
        connection: connectionOf(record, fields),
        engine: record,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    const policy = `policy-${randomUUID()}`;

    // Set on its seed, it is handed under its name, as a field of the dialog is.
    expect(engine.connection.operatorOnlyFields).toEqual(["acmePolicy"]);
    expect(contextOf(engine, { acmePolicy: policy }).connection).toEqual({ acmePolicy: policy });
    // Absent or null, nothing is handed for it.
    expect(contextOf(engine, {}).connection).toEqual({});
    expect(contextOf(engine, { acmePolicy: null }).connection).toEqual({});
    // An engine that does not declare the name is handed nothing for it.
    expect(contextOf(plain, { acmePolicy: policy }).connection).toEqual({});

    // An engine that declares a host path field beside it: the policy under its name, the path only as admitted.
    const hosting = (edited: EditableEngine) => {
      withOperatorOnlyFields(["acmePolicy", ...PLANTED_HOST_PATH_FIELDS])(edited);
      edited.connection.hostPathFields = [...PLANTED_HOST_PATH_FIELDS];
    };
    const hosted = admittedFor("acme-ocoperatorhost", admittedManifest("acmeocoperatorhost", hosting));
    const grants = hostPathGrants();
    const hostRegister = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(hosted, "acmeocoperatorhost", {
        ...grants,
        connectionFieldClasses: [{ field: "acmePolicy", class: "identity" }, ...grants.connectionFieldClasses],
      }),
    ]);
    const host = composeServerCatalog([hosted], [], hostRegister).engines.get("acmeocoperatorhost") as EngineRecord;
    const [certificate] = PLANTED_HOST_PATH_FIELDS;
    const file = path.join(scratch.directory, "acme-c.pem");
    const opened = contextOf(host, { acmePolicy: policy, [certificate]: file });
    expect(host.connection.operatorOnlyFields).toEqual(["acmePolicy", ...PLANTED_HOST_PATH_FIELDS]);
    expect(opened.connection).toEqual({ acmePolicy: policy });
    expect(opened.admittedHostPaths).toEqual({ [certificate]: file });
  });
});

describe("control 3.45: the host files a package's open is handed", () => {
  test("a record that offers host files is handed the files core admitted for its host path fields, and never their raw values", async () => {
    const hosted = admittedFor("acme-ochost", admittedManifest("acmeochost", withHostPathFields()));
    const register = STUDIO_GRANT_REGISTER.withPackageRows([packageRow(hosted, "acmeochost", hostPathGrants())]);
    const composed = composeServerCatalog([hosted], [], register);
    const engine = composed.engines.get("acmeochost") as EngineRecord;
    expect(engine.offers.hostFiles).toBe(true);
    const contextOf = (record: EngineRecord, fields: Record<string | symbol, unknown>) =>
      packageOpenContext({
        connection: connectionOf(record, fields as Record<string, unknown>),
        engine: record,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    const key = path.join(scratch.directory, "acme-k.pem");
    const [certificatePath, keyPath] = PLANTED_HOST_PATH_FIELDS;

    // A relative path is resolved against the working directory at the open, an absolute one handed as it is.
    const both = contextOf(engine, { [certificatePath]: "pki/c.pem", [keyPath]: key });
    expect(both.admittedHostPaths).toEqual({
      [certificatePath]: path.resolve("pki/c.pem"),
      [keyPath]: key,
    });
    expect(Object.isFrozen(both.admittedHostPaths)).toBe(true);
    // The raw values never reach the package's connection values.
    expect(Object.keys(both.connection).filter((field) => field.endsWith("Path"))).toEqual([]);

    // One field set, the other absent, null or empty: the one; none set: the empty frozen record.
    for (const empty of [undefined, null, ""]) {
      expect([empty, contextOf(engine, { [certificatePath]: key, [keyPath]: empty }).admittedHostPaths]).toEqual([
        empty,
        { [certificatePath]: key },
      ]);
    }
    const none = contextOf(engine, {});
    expect(none.admittedHostPaths).toEqual({});
    expect(Object.isFrozen(none.admittedHostPaths)).toBe(true);

    // A caller-set member is never what the context carries: core's admission alone sets it.
    const marked = contextOf(engine, {
      [certificatePath]: key,
      admittedHostPaths: { [certificatePath]: "/caller/chose.pem" },
    });
    expect(marked.admittedHostPaths).toEqual({ [certificatePath]: key });

    // A record that offers no host files is handed none.
    expect(Object.hasOwn(contextOf(plain, { [certificatePath]: key }), "admittedHostPaths")).toBe(false);

    // Each refusal is core's, not-sent, naming no provider.
    const reserved = refusalOf(() => contextOf(engine, { [keyPath]: scratch.storageFile }));
    expect(reserved).toBeInstanceOf(DatabaseConfigError);
    expect(reserved.message).toBe(`${keyPath}: ${RESERVED_STORAGE_PATH}`);
    expect(reserved.provider).toBeUndefined();
    expect(errorOutcome(reserved)).toBe("not-sent");

    // A record whose connection fields list a host path field still hands its raw value only as the admitted file.
    const listed = Object.freeze({
      ...engine,
      connection: Object.freeze({
        ...engine.connection,
        fields: Object.freeze([...engine.connection.fields, certificatePath]),
      }),
    }) as EngineRecord;
    const crafted = contextOf(listed, { [certificatePath]: key });
    expect(Object.hasOwn(crafted.connection, certificatePath)).toBe(false);
    expect(crafted.admittedHostPaths).toEqual({ [certificatePath]: key });

    // A path in a state directory a served record declares is admitted, as for a legacy engine: only a database file
    // may not name one.
    const declared = Object.freeze({ name: "acme-state", environment: "ACME_STATE_ROOT" });
    const stated = withEngineRecord(composed, "acmeochost", (record) => ({ ...record, stateDirectory: declared }));
    const inState = path.join(path.dirname(scratch.storageFile), declared.name, "client.pem");
    await withCatalog(stated, () => {
      const record = stated.engines.get("acmeochost") as EngineRecord;
      expect(contextOf(record, { [certificatePath]: inState }).admittedHostPaths).toEqual({
        [certificatePath]: inState,
      });
    });
  });
});

describe("the state directory a package's open is handed", () => {
  test("a package Studio ships is handed the root of the state directory its manifest states, resolved at each open", () => {
    const variable = `ACME_OC_STATE_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
    const stated = admittedManifest("acmeocstate", undefined, [], withStateDirectory("acme-state", variable));
    const engine = composeServerCatalog(
      [admittedFor("acme-ocstate", stated, { bundled: true })],
      [],
      STUDIO_GRANT_REGISTER,
    ).engines.get("acmeocstate") as EngineRecord;
    const contextOf = (record: EngineRecord) =>
      packageOpenContext({
        connection: connectionOf(record),
        engine: record,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
    const defaultRoot = path.join(path.dirname(scratch.storageFile), "acme-state");
    try {
      delete process.env[variable];
      expect(contextOf(engine).stateDirectory).toBe(defaultRoot);
      // The host creates nothing there.
      expect(existsSync(defaultRoot)).toBe(false);
      // The variable is read at each open.
      const elsewhere = path.join(scratch.directory, "acme-elsewhere");
      process.env[variable] = elsewhere;
      expect(contextOf(engine).stateDirectory).toBe(elsewhere);

      process.env[variable] = "relative/state";
      const refused = refusalOf(() => contextOf(engine));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect(refused.message).toBe(
        `${variable} is an absolute path, and this one is relative: relative/state. A relative path would resolve against whatever directory the server happened to start in.`,
      );
      expect(refused.provider).toBeUndefined();
      expect(errorOutcome(refused)).toBe("not-sent");
    } finally {
      delete process.env[variable];
    }
    // A package whose manifest states none is handed no key.
    expect(Object.hasOwn(contextOf(plain), "stateDirectory")).toBe(false);
  });
});

describe("the read roots a package's open is handed", () => {
  // `plain` has no register row, so its grant states readRootsRequired at the claim's restrictive value, true.
  const STATEMENTS = { readOnly: true, sendsStatements: true };
  const METADATA = { readOnly: true };
  const contextOf = (engine: EngineRecord, fields: Record<string, unknown>, execution: Record<string, unknown>) =>
    packageOpenContext({
      connection: connectionOf(engine, fields),
      engine,
      execution,
      deadline: Date.now() + 1000,
      signal,
    });
  /** The engine `acmeocnoroots`, whose register row states readRootsRequired false. */
  const unrooted = (): EngineRecord => {
    const pkg = admittedFor("acme-acmeocnoroots", admittedManifest("acmeocnoroots"));
    const register = parseGrantRegister([packageRow(pkg, "acmeocnoroots", { readRootsRequired: false })], []);
    return composeServerCatalog([pkg], [], register).engines.get("acmeocnoroots") as EngineRecord;
  };

  test("a record whose grant requires read roots is handed the connection's roots on each read-only session, frozen, and on no other session", () => {
    expect(plain.grants.readRootsRequired).toBe(true);
    const roots = [randomUUID(), randomUUID()];
    for (const execution of [STATEMENTS, METADATA]) {
      const handed = contextOf(plain, { agentReadRoots: roots }, execution).agentReadRoots;
      expect({ execution, handed }).toEqual({ execution, handed: roots });
      expect(handed).not.toBe(roots);
      expect(Object.isFrozen(handed)).toBe(true);
    }
    for (const execution of [{}, { sendsStatements: true }, { readOnly: false, sendsStatements: true }]) {
      expect({
        execution,
        has: Object.hasOwn(contextOf(plain, { agentReadRoots: roots }, execution), "agentReadRoots"),
      }).toEqual({ execution, has: false });
    }
  });

  test("a read-only statement session of such a record with no read roots is refused before the open, not-sent, and the metadata session's context is built without them", () => {
    let refusal: unknown;
    try {
      contextOf(plain, {}, STATEMENTS);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(StudioProfileRefusal);
    expect((refusal as StudioProfileRefusal).reasonCode).toBe("READ_ROOTS_REQUIRED");
    expect((refusal as StudioProfileRefusal).message).toBe(READ_ROOTS_REQUIRED_SENTENCE);
    expect(errorOutcome(refusal)).toBe("not-sent");
    const metadata = contextOf(plain, {}, METADATA);
    expect(Object.hasOwn(metadata, "agentReadRoots")).toBe(false);
    expect(metadata.policy.readOnly).toBe(true);
  });

  test("a record whose grant requires none is handed none, whatever the connection carries", () => {
    const engine = unrooted();
    expect(engine.grants.readRootsRequired).toBe(false);
    for (const agentReadRoots of [[randomUUID()], null, [], randomUUID(), undefined]) {
      for (const execution of [STATEMENTS, METADATA, {}]) {
        const context = contextOf(engine, { agentReadRoots }, execution);
        expect({ agentReadRoots, execution, has: Object.hasOwn(context, "agentReadRoots") }).toEqual({
          agentReadRoots,
          execution,
          has: false,
        });
      }
    }
  });

  test("roots that are not a well-formed list are refused by the field's name before the open", () => {
    const marker = randomUUID();
    for (const agentReadRoots of [null, marker, [], [marker, 1], [marker, " "]]) {
      for (const execution of [STATEMENTS, METADATA]) {
        const refused = refusalOf(() => contextOf(plain, { agentReadRoots }, execution));
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect(refused.message).toStartWith("The connection's agentReadRoots is refused: ");
        expect(refused.message).not.toContain(marker);
        expect(errorOutcome(refused)).toBe("not-sent");
      }
    }
    // The editor's session never reads them, so it is not refused on their account.
    expect(Object.hasOwn(contextOf(plain, { agentReadRoots: null }, {}), "agentReadRoots")).toBe(false);
  });
});

describe("the connection string a shipped package's open is handed", () => {
  test("every shipped package engine that lists a connection string and opens no local file is handed the connection's string", () => {
    // A package is handed only the fields its declaration names: an engine that opens no local file takes a connection
    // string by listing connectionString among its fields, and its provider is handed the string as that field. An
    // engine that opens a local file reads its string as `admittedFile` (the describe above), not as a field.
    const accepting = nonEmptySubjects(
      "the shipped package engines that list a connection string and open no local file",
      shippedEngines().filter(
        ({ declaration, grants }) =>
          declaration.connection.fields.includes("connectionString") && !grants.opensLocalFile,
      ),
    );
    const unhanded = accepting.flatMap(({ id, packageDirectory }) => {
      const manifest = JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, packageDirectory, "libredb-provider.json"), "utf8"),
      ) as ProviderManifest;
      const admitted = admittedFor(`acme-shipped-${id}`, manifest);
      const engine = composeServerCatalog([admitted], [], STUDIO_GRANT_REGISTER.withPackageRows([])).engines.get(
        id,
      ) as EngineRecord;
      const connectionString = randomUUID();
      const ctx = packageOpenContext({
        connection: connectionOf(engine, { host: "db.local", database: "app", connectionString }),
        engine,
        execution: {},
        deadline: Date.now() + 1000,
        signal,
      });
      return ctx.connection.connectionString === connectionString ? [] : [id];
    });

    expect(unhanded).toEqual([]);
    // Vacuity: more than one shipped package engine lists a connection string.
    expect(accepting.length).toBeGreaterThan(1);
  });
});

describe("the connection context a package confirmation reader is handed", () => {
  test("returns undefined for engines whose confirmation reader is not a package function, without validating declared values", () => {
    // Plain engine has no statementLanguageData; also test names-no-operation.
    expect(
      packageConfirmationConnection(connectionOf(plain, { host: "db.local", readOnly: true }), plain),
    ).toBeUndefined();

    const namesNone = engineOf("acmeocnamesnone", (engine) => {
      (engine as Record<string, unknown>).statementLanguageData = {
        name: "acmenone",
        confirmation: { operations: [], reader: "names-no-operation", maxTextBytes: null },
        agent: null,
      };
      withDeclaredFields([{ name: "writes", class: "public", cacheKey: true }])(engine);
    });
    // Even an invalid declared value is untouched because no confirmation context is built for non-package readers.
    expect(
      packageConfirmationConnection(connectionOf(namesNone, { writes: { invalid: true } }), namesNone),
    ).toBeUndefined();
  });

  test("builds a deep-frozen ConfirmationConnection from granted field classes only, withholding secrets, downgrades, and host paths", () => {
    const manifest = admittedManifest("acmeocconfirm", (engine) => {
      namingConfirmationReader(engine);
      withHostPathFields()(engine);
      const hostPathDeclared = [...(engine.connection.declaredFields as unknown[])];
      withDeclaredFields([
        { name: "writes", class: "public", cacheKey: true },
        { name: "region", class: "identity", cacheKey: false },
        { name: "scopes", class: "public", cacheKey: false },
        { name: "downgraded", class: "public", cacheKey: false },
        { name: "apiSecret", class: "secret", cacheKey: true },
        { name: "unsetPublic", class: "public", cacheKey: false },
        { name: "unsetSecret", class: "secret", cacheKey: true },
      ])(engine);
      engine.connection.declaredFields = [...(engine.connection.declaredFields as unknown[]), ...hostPathDeclared];
    });
    const [certificatePath, keyPath] = PLANTED_HOST_PATH_FIELDS;
    const admitted = admittedFor("acme-occonfirm", manifest);
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow(admitted, "acmeocconfirm", {
        ...hostPathGrants(),
        connectionFieldClasses: [
          { field: "writes", class: "public" },
          { field: "region", class: "identity" },
          { field: "scopes", class: "public" },
          { field: "unsetPublic", class: "public" },
          // `downgraded` is intentionally omitted here so the host downgrades it to secret.
          { field: certificatePath, class: "identity" },
          { field: keyPath, class: "identity" },
        ],
      }),
    ]);
    const engine = composeServerCatalog([admitted], [], register).engines.get("acmeocconfirm") as EngineRecord;
    const secret = randomUUID();
    const scopes = ["read", "list"];
    const regular = connectionOf(engine, {
      id: "conn-regular",
      name: "My Connection",
      host: "secret.internal",
      port: 9000,
      user: "admin",
      password: secret,
      privateKey: secret,
      privateKeyPassphrase: secret,
      connectionString: `acme://admin:${secret}@secret.internal`,
      allowInsecureAuth: true,
      database: "internal",
      warehouse: "wh",
      apiPath: "/api",
      schema: "priv",
      role: "owner",
      sshTunnel: { enabled: true, host: "bastion.internal", port: 22, username: "ops", password: secret },
      writes: "refuse",
      region: "eu-west-1",
      scopes,
      downgraded: "should-not-leak",
      apiSecret: secret,
      [certificatePath]: "/etc/ssl/client.pem",
      [keyPath]: "/etc/ssl/client.key",
      seedId: "forged-seed-id",
      readOnly: true,
    });

    const regularContext = packageConfirmationConnection(regular, engine);
    if (regularContext === undefined) throw new Error("expected confirmation connection");
    expect(regularContext).toStrictEqual({
      readOnly: true,
      fields: { writes: "refuse", region: "eu-west-1", scopes: ["read", "list"] },
      withheld: ["downgraded", "apiSecret", "unsetSecret", certificatePath, keyPath],
    });
    expect(Object.hasOwn(regularContext, "seedId")).toBe(false);
    expect([
      Object.isFrozen(regularContext),
      Object.isFrozen(regularContext.fields),
      Object.isFrozen(regularContext.fields.scopes),
      Object.isFrozen(regularContext.withheld),
    ]).toEqual([true, true, true, true]);
    expect(Object.isFrozen(scopes)).toBe(false);
    const serialized = JSON.stringify(regularContext);
    for (const forbidden of [
      secret,
      "secret.internal",
      "bastion.internal",
      "admin",
      "conn-regular",
      "My Connection",
      "forged-seed-id",
      "should-not-leak",
      "/etc/ssl/client.pem",
      "/etc/ssl/client.key",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Operator seed includes seedId and strictly converts readOnly via `=== true`.
    const seeded = connectionOf(engine, {
      id: "seed:prod-1",
      seedId: "prod-1",
      writes: "allow",
      readOnly: false,
    });
    const seededContext = packageConfirmationConnection(seeded, engine);
    expect(seededContext).toStrictEqual({
      readOnly: false,
      seedId: "prod-1",
      fields: { writes: "allow" },
      withheld: ["downgraded", "apiSecret", "unsetSecret", certificatePath, keyPath],
    });

    // Absent or non-boolean readOnly reads as false (never undefined or truthy string).
    const unflagged = packageConfirmationConnection(connectionOf(engine, { writes: "allow" }), engine);
    expect(unflagged?.readOnly).toBe(false);
    expect(Object.hasOwn(unflagged ?? {}, "seedId")).toBe(false);
    expect(
      packageConfirmationConnection(connectionOf(engine, { readOnly: "true", writes: "allow" }), engine)?.readOnly,
    ).toBe(false);
  });
});
