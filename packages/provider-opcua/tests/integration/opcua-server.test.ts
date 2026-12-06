/**
 * The OPC UA bridge against a REAL server, in this process (#1677 O-S1, O-S2, O-S7).
 *
 * WHY A SERVER AND NOT A FAKE. Everything between this provider and the wire is the library's:
 * GetEndpoints, the secure channel, CreateSession, ActivateSession, the encoder, the status codes.
 * A stand-in for it would agree with whatever the bridge happened to do, so the bridge's own module
 * is driven against `node-opcua-server` 2.187.26 started here on a loopback port, the same library
 * family the client speaks, which is the point: the two halves of OPC 10000-6 meet in this file.
 *
 * It needs no container and no plant: the server starts in `beforeAll`, serves a two-node address
 * space of its own, and is shut down in `afterAll`. The pinned OPC PLC container is what the
 * package's captures were taken from; this file is the other half, where the library really runs.
 *
 * EVERY DIAL GOES THROUGH THE CALL'S EGRESS SERVICE, as the package's transport opens every socket the library opens
 * (transport.ts): each session here is handed a recording service, and the last block proves that the server accepts no
 * socket the service was not asked for, and that a refusal of the service reaches the caller as itself.
 *
 * WHAT THE SERVER'S OWN ANSWERS ADD, each measured here rather than described:
 *  - It publishes `MaxBrowseContinuationPoints` and `MaxHistoryContinuationPoints` as **0**, the
 *    third stack to break Part 5 6.3.11's "shall have a non zero value", so `statedLimit` reads
 *    them as no limit stated, and a test below asserts exactly that.
 *  - Its advertised endpoint URL carries this host's name, not the loopback address the test typed,
 *    which is O-S7 reproduced without a container: the library logs "Cannot find suitable endpoints"
 *    and the connect still succeeds, because `endpointMustExist` is false.
 *  - It holds no historized node, so a history read answers `BadHistoryOperationUnsupported`, the
 *    code OPC PLC gives too.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The guard before the library, as the driver chunk's entry (wire.ts) installs it, since this file imports the
// library's packages and the bridge directly.
import "../../src/hostname-guard";
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import { ClientSecureChannelLayer, DataType, type EndpointDescription, OPCUAClient, Variant } from "node-opcua-client";
import { OPCUAServer } from "node-opcua-server";
import type { OpcuaNodeId, OpcuaReadOnlyClient, OpcuaReference } from "../../src/client";
import { OPCUA_FORCED_ENDPOINT_DISCOVERY, type OpcuaSessionOptions } from "../../src/connection-options";
import { OPCUA_OBJECTS_FOLDER } from "../../src/constants";
import { OPCUA_NO_EGRESS_SERVICE } from "../../src/egress";
import { OpcuaConfigError, OpcuaUnansweredError, statusSentence } from "../../src/errors";
import { readHistory } from "../../src/history";
import { OPCUA_LIBRARY_BRIDGE, openLibrarySession } from "../../src/library";
import {
  browseLevel,
  childBearingNodes,
  levelCursorAfter,
  levelPage,
  levelSlice,
  resolvePath,
} from "../../src/key-scan";
import { statedLimit } from "../../src/limits";
import { openReadOnlySession } from "../../src/session";
import { OpcuaSessionPool } from "../../src/session-pool";
import {
  handingEgress,
  loopbackEgress,
  passThroughEgress,
  type RecordingEgress,
  throwingEgress,
} from "../helpers/egress";
import { AGENT_STATEMENTS, servedProvider } from "../helpers/served";
import { howItFailed } from "../helpers/spawn-outcome";

/**
 * THE PORT IS THE SERVER'S OWN CHOICE, READ BACK AFTER IT STARTS, not a number written here. A
 * number written here is a promise about the whole host: this file held 54931 with a comment saying
 * no parallel test file would contend for it, which says nothing about anything else on the
 * machine, and anything else holding it makes all 17 tests vanish in `beforeAll` with EADDRINUSE
 * rather than fail one by one. `port: 0` is what the twelve sibling integration suites do.
 */
let PORT = 0;
const PATH_SEGMENT = "/libredb-test";
let ENDPOINT = "";

const SCRATCH: string[] = [];
let server: OPCUAServer;

/** A PKI root per client, so no test inherits another's trust list. */
function pkiRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "opcua-client-pki-"));
  SCRATCH.push(root);
  return root;
}

function options(over: Partial<OpcuaSessionOptions> = {}): OpcuaSessionOptions {
  return {
    endpointUrl: ENDPOINT,
    host: "127.0.0.1",
    port: PORT,
    mode: "None",
    identity: "anonymous",
    pkiRoot: pkiRoot(),
    tunnelled: false,
    egress: passThroughEgress(),
    ...over,
  };
}

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "opcua-server-pki-"));
  SCRATCH.push(root);
  server = new OPCUAServer({
    // 0 asks the operating system for a free port; the one it chose is read back after `start`.
    port: 0,
    resourcePath: PATH_SEGMENT,
    // The server accepts this test's client certificate without a prompt; the CLIENT's trust is
    // what this provider makes strict, and that is asserted by the pin tests below.
    serverCertificateManager: new OPCUACertificateManager({
      rootFolder: root,
      automaticallyAcceptUnknownCertificate: true,
    }),
    buildInfo: {
      productName: "libredb-test-server",
      buildNumber: "1",
      buildDate: new Date(0),
    },
    // Anonymous only: the username path is covered by the connection reader's own tests, and a
    // server-side user manager would test the library's, not ours.
  });
  await server.initialize();
  const namespace = server.engine.addressSpace?.getOwnNamespace();
  if (namespace === undefined) throw new Error("the server started with no own namespace");
  const plant = namespace.addFolder("ObjectsFolder", { browseName: "Plant" });
  namespace.addVariable({
    componentOf: plant,
    browseName: "Temperature",
    description: "the one variable this server holds",
    dataType: "Double",
    value: {
      get: () => new Variant({ dataType: DataType.Double, value: 21.5 }),
    },
  });
  namespace.addVariable({
    componentOf: plant,
    browseName: "Readings",
    dataType: "Int32",
    valueRank: 1,
    arrayDimensions: [3],
    value: {
      get: () =>
        new Variant({
          dataType: DataType.Int32,
          arrayType: 1,
          value: [1, 2, 3],
        }),
    },
  });
  await server.start();
  const listening = server.endpoints[0]?.port;
  if (listening === undefined || listening === 0) throw new Error("the server started on no port");
  PORT = listening;
  ENDPOINT = `opc.tcp://127.0.0.1:${PORT}${PATH_SEGMENT}`;
}, 60_000);

afterAll(async () => {
  await server.shutdown(0);
  for (const root of SCRATCH) rmSync(root, { recursive: true, force: true });
});

/** The references one Browse of `nodeId` answers: the walk down the key scan makes, taken one level by hand here. */
async function childrenOf(client: OpcuaReadOnlyClient, nodeId: OpcuaNodeId): Promise<readonly OpcuaReference[]> {
  const [level] = await client.browse([nodeId]);
  return level?.references ?? [];
}

/** The node one level under `parent` whose browse name is `name`, refused when the level holds none. */
async function childOf(client: OpcuaReadOnlyClient, parent: OpcuaNodeId, name: string): Promise<OpcuaNodeId> {
  const found = (await childrenOf(client, parent)).find((reference) => reference.browseName === name);
  if (found === undefined) throw new Error(`no node named ${name} under ${parent}`);
  return found.nodeId;
}

/** One session, closed by the caller: every test that opens one closes it. */
async function session(over: Partial<OpcuaSessionOptions> = {}): Promise<OpcuaReadOnlyClient> {
  return openReadOnlySession(OPCUA_LIBRARY_BRIDGE, options(over));
}

describe("GetEndpoints, before any session exists", () => {
  test("the server's endpoints arrive in this provider's shape, with a SHA-256 thumbprint", async () => {
    const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints(options());
    expect(endpoints.length).toBeGreaterThan(0);
    for (const endpoint of endpoints) {
      expect(["None", "Sign", "SignAndEncrypt"]).toContain(endpoint.securityMode);
      expect(endpoint.securityPolicyUri).toContain("http://opcfoundation.org/UA/SecurityPolicy#");
      if (endpoint.serverCertificateThumbprint !== undefined) {
        expect(endpoint.serverCertificateThumbprint).toMatch(/^[0-9a-f]{64}$/);
      }
      // Each token's own policy, or null meaning the channel's (Part 4 7.41).
      for (const token of endpoint.userIdentityTokens) {
        expect(["Anonymous", "UserName", "Certificate", "IssuedToken"]).toContain(token.tokenType);
      }
    }
  });

  /**
   * An endpoint may arrive with no certificate. It is shaped with neither the bytes nor a
   * thumbprint, so a pin is compared against nothing rather than against an empty certificate.
   */
  test("an endpoint that carries no certificate is shaped with no certificate and no thumbprint", async () => {
    const create = OPCUAClient.create.bind(OPCUAClient);
    const spy = spyOn(OPCUAClient, "create").mockImplementation((settings) => {
      const client = create(settings);
      // Taken before it is replaced. The library's promise form calls its own callback form through
      // the same name, so a call carrying a callback is passed straight through.
      const real = client.getEndpoints.bind(client) as unknown as (...args: unknown[]) => unknown;
      Object.assign(client, {
        getEndpoints: (...args: unknown[]) =>
          typeof args[args.length - 1] === "function"
            ? real(...args)
            : (real(...args) as Promise<EndpointDescription[]>).then((endpoints) =>
                endpoints.map((endpoint) => Object.assign(endpoint, { serverCertificate: null })),
              ),
      });
      return client;
    });
    try {
      const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints(options());
      expect(endpoints.length).toBeGreaterThan(0);
      for (const endpoint of endpoints) {
        expect(endpoint.serverCertificate).toBeUndefined();
        expect(endpoint.serverCertificateThumbprint).toBeUndefined();
        expect(endpoint.securityPolicyUri).toContain("http://opcfoundation.org/UA/SecurityPolicy#");
      }
    } finally {
      spy.mockRestore();
    }
  });

  /** O-S7 without a container: the server advertises its own host name, and we never dial it. */
  test("the advertised URL is the server's, not the one this test typed", async () => {
    const [endpoint] = await OPCUA_LIBRARY_BRIDGE.readEndpoints(options());
    expect(endpoint?.advertisedUrl).toContain(`:${PORT}`);
    expect(endpoint?.advertisedUrl).not.toBe(ENDPOINT);
  });
});

describe("a session over the real library", () => {
  test("the Objects folder answers its own children", async () => {
    const client = await session();
    try {
      const [level] = await client.browse([OPCUA_OBJECTS_FOLDER]);
      const names = level?.references.map((reference) => reference.browseName) ?? [];
      expect(names).toContain("Server");
      expect(names).toContain("Plant");
      // Derived from the node class, because no server publishes a "has children" flag.
      const plant = level?.references.find((reference) => reference.browseName === "Plant");
      expect(plant?.nodeClass).toBe("Object");
      expect(plant?.mayHaveChildren).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("a read answers the value and the attributes beside it, in one request", async () => {
    const client = await session();
    try {
      const plant = await childOf(client, OPCUA_OBJECTS_FOLDER, "Plant");
      const [temperature] = await client
        .browse([plant])
        .then(([level]) => (level?.references ?? []).filter((reference) => reference.browseName === "Temperature"));
      expect(temperature).toBeDefined();
      const [value] = await client.read([temperature?.nodeId ?? ""]);
      expect(value?.statusCode).toBe("Good");
      expect(value?.value).toBe(21.5);
      expect(value?.nodeClass).toBe("Variable");
      expect(value?.valueRank).toBe(-1);
      expect(value?.description).toBe("the one variable this server holds");
      expect(value?.displayName).toBe("Temperature");
      expect(value?.sourceTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      // AccessLevel as the server answered it, which a caller decodes into words.
      expect(typeof value?.accessLevel).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("an array node answers an array, with the dimensions the server published", async () => {
    const client = await session();
    try {
      const plant = await childOf(client, OPCUA_OBJECTS_FOLDER, "Plant");
      const level = await childrenOf(client, plant);
      const readings = level.find((reference) => reference.browseName === "Readings");
      const [value] = await client.read([readings?.nodeId ?? ""]);
      expect(value?.statusCode).toBe("Good");
      expect(Array.from(value?.value as ArrayLike<number>)).toEqual([1, 2, 3]);
      expect(value?.arrayDimensions).toEqual([3]);
      expect(value?.valueRank).toBe(1);
    } finally {
      await client.close();
    }
  });

  test("a node the server does not hold is a row with the server's own code", async () => {
    const client = await session();
    try {
      const [value] = await client.read(["ns=1;s=NoSuchNode"]);
      expect(value?.statusCode).toMatch(/^Bad/);
      expect(value?.value).toBeNull();
    } finally {
      await client.close();
    }
  });

  /**
   * THE THIRD STACK TO PUBLISH A ZERO. Part 5 6.3.11 says a provided limit "shall have a non zero
   * value"; this server publishes 0 for both continuation-point counts, so `statedLimit` reads them
   * as no limit stated rather than as a limit of zero.
   */
  test("the published limits are read, and a zero is read as nothing stated", async () => {
    const client = await session();
    try {
      const limits = await client.limits();
      expect(limits.maxNodesPerRead).toBeGreaterThan(0);
      expect(limits.maxBrowseContinuationPoints).toBe(0);
      expect(statedLimit(limits.maxBrowseContinuationPoints)).toBeUndefined();
      // Read once and cached for the session: the second call answers the same object.
      expect(await client.limits()).toBe(limits);
    } finally {
      await client.close();
    }
  });

  test("a history read of a node that keeps none answers the server's refusal", async () => {
    const client = await session();
    try {
      const plant = await childOf(client, OPCUA_OBJECTS_FOLDER, "Plant");
      const level = await childrenOf(client, plant);
      const temperature = level.find((reference) => reference.browseName === "Temperature");
      const result = await readHistory(client, {
        nodeId: temperature?.nodeId ?? "",
        limit: 10,
      });
      expect(result.values).toEqual([]);
      // REFUSED, NOT EXHAUSTED: the server said so, and the two are different facts. An empty
      // window and a node that keeps no history look the same in the rows and nowhere else.
      expect(result.end).toBe("refused");
      expect(result.statusCode).toMatch(/^Bad/);
    } finally {
      await client.close();
    }
  });

  test("a level page is one Browse, by path, with its rows named as the panel names them", async () => {
    const client = await session();
    try {
      const plant = await resolvePath(client, ["Plant"]);
      const references = await browseLevel(client, plant);
      /*
       * THE PAGE IS CHOSEN FIRST AND MEASURED SECOND, which is the order the provider uses: the
       * folder flag costs one Browse per row, so only the rows this page holds are asked about.
       * `Temperature` holds nothing, so it is a leaf and says so.
       */
      const slice = levelSlice("Plant/", references, {
        cursor: "0",
        count: 200,
      });
      const folders = await childBearingNodes(client, slice.rows, await client.limits());
      const page = levelPage(slice, folders);
      expect(page.keys).toContain("Plant/Temperature");
      expect(page.types["Plant/Temperature"]).toBe("variable");
      expect(page.prefixes).toEqual([]);
      expect(folders.has(references.find((row) => row.browseName === "Temperature")?.nodeId ?? "")).toBe(false);
      expect(page.total).toBe(0);
      // The level ends in this page, in the one spelling the panel reads as the end.
      expect(page.cursor).toBe("0");

      // One level up, the same two steps, where the measurement answers the other way: `Plant`
      // really does hold children, so it is drawn as a folder the reader can open. Without the
      // measurement no row is a folder at all, which is the choice this round of Browses buys.
      const roots = await browseLevel(client, OPCUA_OBJECTS_FOLDER);
      const rootSlice = levelSlice("", roots, { cursor: "0", count: 200 });
      const rootFolders = await childBearingNodes(client, rootSlice.rows, await client.limits());
      expect(levelPage(rootSlice, rootFolders).prefixes).toContain("Plant/");
      expect(levelPage(rootSlice).keys).toContain("Plant");
    } finally {
      await client.close();
    }
  });

  test("a path that names nothing is refused by the walk down, not answered empty", async () => {
    const client = await session();
    try {
      await expect(resolvePath(client, ["NoSuchFolder"])).rejects.toThrow(/No node named NoSuchFolder/);
    } finally {
      await client.close();
    }
  });

  /*
   * A SEGMENT THAT DIFFERS ONLY IN CASE IS THE READER'S OWN SPELLING, and the refusal says so rather
   * than guessing that the server changed: measured in a browser, `telemetry` typed into the prefix
   * box where the server named `Telemetry` answered a paragraph about the address space having
   * changed since the folder was opened. Against a real server here, because a browse name is
   * compared as the SERVER answered it.
   */
  test("a segment that differs only in case names the node the server really holds", async () => {
    const client = await session();
    try {
      await expect(resolvePath(client, ["plant"])).rejects.toThrow(
        /No node named plant under Objects\. This level holds Plant, which differs from it only in case or spacing/,
      );
    } finally {
      await client.close();
    }
  });

  /*
   * A CONTINUATION POINT TRAVELS AS BYTES, and only a real server can say so: the bridge puts the
   * point into the `HistoryReadValueId` itself, and every other suite drives the bridge through a
   * fake that never sees it. This one hands a point the server never issued, which is the cheapest
   * way to prove the field is on the wire: the server reads it, finds it invalid, and says so. A
   * server that ignored the field would answer Good with the whole history again.
   */
  /*
   * A RELEASE IS ON THE WIRE, read where the server reads it: the server's documented `request` event hands each request
   * it received, so the HistoryRead the release sends is seen with its release flag and its point. A release sent
   * without the flag would be a read that holds the server's slot until the session closes.
   */
  test("a history continuation point is released on the wire with the release flag the server reads", async () => {
    const client = await session();
    const seen: { release: unknown; points: number[][] }[] = [];
    const record = (request: unknown) => {
      const { releaseContinuationPoints, nodesToRead } = request as {
        releaseContinuationPoints?: unknown;
        nodesToRead?: { continuationPoint?: Uint8Array | null }[];
      };
      if (nodesToRead === undefined) return;
      seen.push({
        release: releaseContinuationPoints,
        points: nodesToRead.map((node) => Array.from(node.continuationPoint ?? [])),
      });
    };
    server.on("request", record);
    try {
      await client.releaseHistoryContinuationPoint({
        nodeId: "ns=1;s=Temperature",
        continuationPoint: new Uint8Array([5, 6, 7, 8]),
        valuesPerPage: 10,
      });
    } finally {
      server.removeListener("request", record);
      await client.close();
    }
    expect(seen).toEqual([{ release: true, points: [[5, 6, 7, 8]] }]);
  });

  test("a history continuation point reaches the server, which refuses one it never issued", async () => {
    const client = await session();
    try {
      const page = await client.historyReadNext({
        nodeId: "ns=1;s=Temperature",
        continuationPoint: new Uint8Array([1, 2, 3, 4]),
        valuesPerPage: 10,
      });
      expect(page.statusCode).toMatch(/^Bad/);
      expect(page.values).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe("what this provider refuses against a real server", () => {
  /** O-S2: the pin is checked against the certificate GetEndpoints answered, before CreateSession. */
  test("a wrong certificate pin refuses, and the session is never created", async () => {
    await expect(session({ pinnedThumbprint: "0".repeat(64) })).rejects.toThrow(/pins the server certificate/);
  });

  test("the right thumbprint connects, which is the control for the refusal above", async () => {
    const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints(options());
    const presented = endpoints.find((endpoint) => endpoint.securityMode === "None")?.serverCertificateThumbprint;
    expect(presented).toMatch(/^[0-9a-f]{64}$/);
    const client = await session({ pinnedThumbprint: presented ?? "" });
    try {
      const [level] = await client.browse([OPCUA_OBJECTS_FOLDER]);
      expect(level?.references.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  test("a mode the server does not offer is refused, and the refusal lists what it does offer", async () => {
    const offered = (await OPCUA_LIBRARY_BRIDGE.readEndpoints(options())).map((endpoint) => endpoint.securityMode);
    const missing = (["SignAndEncrypt", "Sign", "None"] as const).find((mode) => !offered.includes(mode));
    if (missing === undefined) {
      // The server offers all three: then the control is that each one connects, which the two
      // tests above already show for None. Nothing to refuse, and saying so beats skipping.
      expect([...new Set(offered)].sort()).toEqual(["None", "Sign", "SignAndEncrypt"]);
      return;
    }
    await expect(session({ mode: missing })).rejects.toThrow(new RegExp(`offers no ${missing} endpoint`));
  });
});

/**
 * THE WAY THE PACKAGE OPENS A SESSION, end to end against the running server: the record reaches `openLibrarySession`
 * through the wire when a session is opened rather than when the package is loaded (the hostname lookup at the
 * library's import is why).
 */
describe("the factory's own arm, against the running server", () => {
  /**
   * The record as Studio's host reaches it, with no seam: its open loads the wire by its own `import("./wire")` and
   * dials through the call's egress service, the state directory the host resolved is the client's PKI root, and the
   * read and the close run on the session the open holds.
   */
  test("a connection built by the factory connects, reads and closes", async () => {
    const egress = passThroughEgress();
    const provider = servedProvider({
      connection: { host: ENDPOINT, securityMode: "None" },
      stateDirectory: pkiRoot(),
      socketEgress: egress,
    });
    await provider.connect();
    try {
      // Asked for the way Studio's route asks: `cursor: "0"` and no pattern at the root.
      const page = await provider.scanKeysPage({ cursor: "0", count: 50, level: true });
      // A row is a folder only where the server answered children, measured in the same call, and a folder is a
      // PREFIX: that is what makes its row expandable in the panel.
      expect(page.prefixes).toContain("Plant/");
      expect(page.keys).not.toContain("Plant");
      // And the level says it is finished in the one word the panel reads as finished.
      expect(page.cursor).toBe("0");
      // The folder's own level, asked for as the panel asks for it: the prefix, separator and all.
      const inside = await provider.scanKeysPage({ cursor: "0", count: 50, pattern: "Plant/", level: true });
      expect(inside.keys).toContain("Plant/Temperature");
      expect(inside.cursor).toBe("0");
      // One page of one, so the cursor is really followed rather than being the end every time.
      const first = await provider.scanKeysPage({ cursor: "0", count: 1, pattern: "Plant/", level: true });
      expect(first.cursor).toBe(levelCursorAfter("Plant/Readings"));
      const second = await provider.scanKeysPage({ cursor: first.cursor, count: 1, pattern: "Plant/", level: true });
      expect(second.keys).toEqual(["Plant/Temperature"]);
      expect(second.cursor).toBe("0");
      const result = await provider.query('{ "read": ["i=2258"] }');
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]?.statusCode).toBe("Good");
    } finally {
      await provider.disconnect();
    }
    expect(egress.asked).toEqual(["127.0.0.1", "127.0.0.1"]);
  }, 60_000);

  /** And `openLibrarySession` by its own name, which is what the wire hands the record. */
  test("openLibrarySession opens the same session the bridge does", async () => {
    const client = await openLibrarySession(options());
    try {
      const [level] = await client.browse([OPCUA_OBJECTS_FOLDER]);
      expect(level?.references.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  /**
   * A SESSION THAT CANNOT BE CREATED MUST NOT LEAVE THE CHANNEL OPEN. The server accepts anonymous
   * only, so a username token is refused at ActivateSession - after `connect` and before a session
   * exists, which is the one path where a client is open with no session on it.
   */
  test("a refused identity closes the channel it opened", async () => {
    await expect(
      openLibrarySession(options({ identity: "username", user: "nobody", password: randomUUID() })),
    ).rejects.toThrow();
  });
});

/** A fabricated credential for a server that takes no username, so the session dial is refused after its channel opened. */
const CANARY_SIGN_IN = randomUUID();

/**
 * How many certificate managers the library still counts as live, read from its own registry.
 *
 * `checkAllDisposed` throws while any manager it built has not been disposed, and its message opens with how many;
 * a manager leaves the registry only at the end of the dispose that closes its folder watchers, so this count is
 * also the count of dials whose watchers are still open. It is read here rather than the watchers themselves
 * because neither runtime offers a portable count: chokidar binds `fs.watch` from the ESM module, which Bun does
 * not let a test observe, and Linux shares one inotify watch between every watcher of a folder. The in-process
 * server's own manager is live for the whole file, so every test reads a difference, never an absolute.
 */
function liveCertificateStores(): number {
  try {
    OPCUACertificateManager.checkAllDisposed();
    return 0;
  } catch (error) {
    const live = /^(\d+) CertificateManager/.exec(error instanceof Error ? error.message : String(error));
    if (live === null) throw error;
    return Number(live[1]);
  }
}

/** The registry before a dial, and a check that the dial left no store of its own in it. */
function holdings(): () => void {
  const stores = liveCertificateStores();
  return () => expect(liveCertificateStores() - stores).toBe(0);
}

/** A loopback port nothing listens on: the operating system's choice, released before it is dialled. */
async function closedPort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
  return port;
}

/**
 * EACH DIAL RELEASES ITS CERTIFICATE STORE. The package builds one certificate manager per dial (`library.ts`), and the
 * client it is handed to counts itself as a holder: its disconnect gives that count back and nothing more, and a
 * dial that failed to connect does not reach even that. So the store is disposed by the package, after its client is
 * disconnected, on every path out of a dial.
 */
describe("each dial releases its certificate store", () => {
  test("a connect, a read and a disconnect leave no certificate store open", async () => {
    // The session the record holds: one pooled session over the library, read from and closed.
    const released = holdings();
    const pool = new OpcuaSessionPool(() => openLibrarySession(options()));
    try {
      const [value] = await pool.withSession((client) => client.read(["i=2258"]));
      expect(value?.statusCode).toBe("Good");
    } finally {
      await pool.close();
    }
    released();
  }, 60_000);

  test("a dial to a port nothing listens on releases its store", async () => {
    const port = await closedPort();
    const released = holdings();
    await expect(
      openLibrarySession(options({ endpointUrl: `opc.tcp://127.0.0.1:${port}${PATH_SEGMENT}`, port })),
    ).rejects.toThrow(/could not be opened/);
    released();
  });

  test("a session dial whose connect fails releases its store", async () => {
    const port = await closedPort();
    const released = holdings();
    await expect(
      OPCUA_LIBRARY_BRIDGE.openSession(options({ endpointUrl: `opc.tcp://127.0.0.1:${port}${PATH_SEGMENT}`, port })),
    ).rejects.toThrow();
    released();
  });

  test("a session the server refuses after its channel opened releases its store", async () => {
    const released = holdings();
    // Straight to the bridge, past the provider's own refusal of a username this server does not take, so the
    // library opens the channel and only then fails to build the session.
    await expect(
      OPCUA_LIBRARY_BRIDGE.openSession(options({ identity: "username", user: "nobody", password: CANARY_SIGN_IN })),
    ).rejects.toThrow();
    released();
  });

  test("a client the library refuses to build releases the store built for it", async () => {
    const refused = spyOn(OPCUAClient, "create").mockImplementation(() => {
      throw new Error("the client could not be built");
    });
    const released = holdings();
    try {
      await expect(OPCUA_LIBRARY_BRIDGE.readEndpoints(options())).rejects.toThrow("the client could not be built");
    } finally {
      refused.mockRestore();
    }
    released();
  });
});

/** A proxy in front of the in-process server that rewrites the sequence header of one answer when armed. */
interface CorruptingProxy {
  readonly endpoint: string;
  readonly port: number;
  /** Rewrite the next server-to-client MSG chunk's sequence number and request id. */
  arm(): void;
  close(): Promise<void>;
}

/**
 * A proxy that, when armed, writes a fixed pattern over bytes 16 to 23 (sequence number and request id) of one MSG
 * chunk from the server, so the channel breaks the same way on every run.
 */
async function corruptingProxy(target: number): Promise<CorruptingProxy> {
  let armed = false;
  const sockets = new Set<Socket>();
  const proxy = createServer((downstream) => {
    const upstream = connect(target, "127.0.0.1");
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    }
    // Either side failing ends the pair: the test reads what the client reports, never the proxy's own errors.
    downstream.on("error", () => upstream.destroy());
    upstream.on("error", () => downstream.destroy());
    downstream.on("close", () => upstream.destroy());
    upstream.on("close", () => downstream.destroy());
    downstream.pipe(upstream);
    let pending = Buffer.alloc(0);
    upstream.on("data", (data: Buffer) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 8) {
        const size = pending.readUInt32LE(4);
        // A size below the header's own cannot come from this server; the proxy stops forwarding rather than spin.
        if (size < 8 || pending.length < size) break;
        const chunk = Buffer.from(pending.subarray(0, size));
        pending = pending.subarray(size);
        if (armed && chunk.toString("ascii", 0, 3) === "MSG" && size >= 24) {
          armed = false;
          chunk.fill(0xee, 16, 24);
        }
        downstream.write(chunk);
      }
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  return {
    endpoint: `opc.tcp://127.0.0.1:${port}${PATH_SEGMENT}`,
    port,
    arm: () => {
      armed = true;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => proxy.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

/**
 * A SESSION WHOSE CHANNEL BROKE IS REPLACED, against the real library and a real server. The library's transaction
 * timeout is 15 s; it is a static of the library's channel class, lowered here for this suite only so that a request
 * that would wait it out costs two seconds, and restored after.
 */
describe("a session whose channel broke", () => {
  const TRANSACTION_TIMEOUT_MS = 2_000;
  const library = {
    least: ClientSecureChannelLayer.minTransactionTimeout,
    fallback: ClientSecureChannelLayer.defaultTransactionTimeout,
  };
  let proxy: CorruptingProxy;

  beforeAll(async () => {
    ClientSecureChannelLayer.minTransactionTimeout = TRANSACTION_TIMEOUT_MS;
    ClientSecureChannelLayer.defaultTransactionTimeout = TRANSACTION_TIMEOUT_MS;
    proxy = await corruptingProxy(PORT);
  });

  afterAll(async () => {
    ClientSecureChannelLayer.minTransactionTimeout = library.least;
    ClientSecureChannelLayer.defaultTransactionTimeout = library.fallback;
    await proxy.close();
  });

  test("is replaced: the unanswered read is reported by name, the next read is answered, and disconnect does not wait", async () => {
    // The session the record holds, through the proxy: one pooled session over the library.
    const pool = new OpcuaSessionPool(() =>
      openLibrarySession(options({ endpointUrl: proxy.endpoint, port: proxy.port })),
    );
    try {
      expect((await pool.withSession((client) => client.read(["i=2258"])))[0]?.statusCode).toBe("Good");
      proxy.arm();
      const failure = await pool
        .withSession((client) => client.read(["i=2258"]))
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(OpcuaUnansweredError);
      expect(String((failure as Error).message)).toMatch(
        /^A read got no answer from the server: Transaction has timed out/,
      );
      expect(pool.isOpen()).toBe(true);
      // Answered at once on the session that replaced the broken one, not after another transaction timeout.
      const started = Date.now();
      const next = await pool.withSession((client) => client.read(["i=2258"]));
      expect(next[0]?.statusCode).toBe("Good");
      expect(Date.now() - started).toBeLessThan(TRANSACTION_TIMEOUT_MS / 2);
      const closing = Date.now();
      await pool.close();
      expect(Date.now() - closing).toBeLessThan(TRANSACTION_TIMEOUT_MS / 2);
    } finally {
      await pool.close();
    }
  }, 60_000);

  test("a session whose request went unanswered closes without waiting for the server, and releases its store", async () => {
    const sessions = server.currentSessionCount;
    const client = await openLibrarySession(options({ endpointUrl: proxy.endpoint, port: proxy.port }));
    const [level] = await client.browse([OPCUA_OBJECTS_FOLDER]);
    expect(level?.references.length).toBeGreaterThan(0);
    proxy.arm();
    const failure = await client.read(["i=2258"]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(OpcuaUnansweredError);
    const stores = liveCertificateStores();
    // The server's own signal that it ended the session, or a marker once the wait is over: the outcome is read with
    // a plain await, never asserted on a promise a timer settles.
    let waited: ReturnType<typeof setTimeout> | undefined;
    const ended = Promise.race([
      new Promise<string>((resolve) => server.once("session_closed", () => resolve("closed by the client"))),
      new Promise<string>((resolve) => {
        waited = setTimeout(() => resolve("still open on the server"), TRANSACTION_TIMEOUT_MS);
      }),
    ]);
    const started = Date.now();
    const closed = await client.close().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(closed).toBeUndefined();
    // The CloseSession is sent and its answer is not waited for: the channel is closed at once.
    expect(Date.now() - started).toBeLessThan(TRANSACTION_TIMEOUT_MS / 2);
    // And the server ends the session then, rather than keeping it until its own session timeout.
    const outcome = await ended;
    clearTimeout(waited);
    expect(outcome).toBe("closed by the client");
    expect(server.currentSessionCount).toBe(sessions);
    // And the session's store goes with it: one fewer live in the registry.
    expect(liveCertificateStores()).toBe(stores - 1);
  }, 60_000);
});

/** A TCP relay in front of the in-process server that counts the sockets it accepts. */
interface CountingRelay {
  readonly port: number;
  accepted(): number;
  close(): Promise<void>;
}

async function countingRelay(target: number): Promise<CountingRelay> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  const relay = createServer((downstream) => {
    accepted += 1;
    const upstream = connect(target, "127.0.0.1");
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    }
    downstream.on("error", () => upstream.destroy());
    upstream.on("error", () => downstream.destroy());
    downstream.on("close", () => upstream.destroy());
    upstream.on("close", () => downstream.destroy());
    downstream.pipe(upstream);
    upstream.pipe(downstream);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const { port } = relay.address() as AddressInfo;
  return {
    port,
    accepted: () => accepted,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => relay.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

/**
 * EVERY SOCKET THE LIBRARY OPENS IS THE PACKAGE'S, AND IT DIALS THROUGH THE CALL'S EGRESS SERVICE. The client dials a
 * name, `localhost`, through a relay that counts the sockets the server side accepts, and the recording service answers
 * 127.0.0.1 for it: a socket the library opened some other way would be accepted without the service's lookup.
 */
describe("the call's egress service", () => {
  let relay: CountingRelay;

  beforeAll(async () => {
    relay = await countingRelay(PORT);
  });

  afterAll(async () => {
    await relay.close();
  });

  /** The options of a dial to the relay by name, through `egress`. */
  function relayed(egress: RecordingEgress, over: Partial<OpcuaSessionOptions> = {}): OpcuaSessionOptions {
    return options({
      endpointUrl: `opc.tcp://localhost:${relay.port}${PATH_SEGMENT}`,
      host: "localhost",
      port: relay.port,
      egress,
      ...over,
    });
  }

  test("every socket the server accepts was opened through the call's egress service", async () => {
    const egress = loopbackEgress();
    const before = relay.accepted();
    const client = await openLibrarySession(relayed(egress));
    try {
      const [value] = await client.read(["i=2258"]);
      expect(value?.statusCode).toBe("Good");
    } finally {
      await client.close();
    }
    const accepted = relay.accepted() - before;
    // The GetEndpoints dial and the session's dial, each one socket, each resolved through the service's lookup.
    expect(accepted).toBe(2);
    expect(egress.asked).toEqual(["localhost", "localhost"]);
    expect(egress.resolved).toEqual(["localhost", "localhost"]);
  }, 60_000);

  test("an endpoint the egress service refuses is refused before any socket, as the service's own refusal", async () => {
    // A literal the service refuses: thrown before any socket exists.
    const thrown = new Error(`egress refusal ${randomUUID()}`);
    const before = relay.accepted();
    const refused = await openLibrarySession(relayed(throwingEgress(thrown))).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBe(thrown);
    // A resolved address the answered lookup refuses: handed to the socket, which the library wraps in a new Error of
    // its own; the caller is handed the service's object, never the wrapper.
    const handed = new Error(`egress refusal ${randomUUID()}`);
    const egress = handingEgress(handed);
    const passed = await openLibrarySession(relayed(egress)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(passed).toBe(handed);
    expect(String((passed as Error).message)).not.toContain("may have been rejected by server");
    expect(egress.resolved).toEqual(["localhost"]);
    expect(relay.accepted() - before).toBe(0);
  }, 60_000);

  /**
   * An IPv6 literal endpoint dials the address it names. The in-process server listens on every address, which Node and
   * Bun bind to `::`, so the IPv6 loopback reaches it; the three CI runners have that address, and a runner without it
   * fails this test by name. The egress service is asked about the address without the brackets the URL writes.
   */
  test("a session opens to an IPv6 literal endpoint through the egress service", async () => {
    const egress = passThroughEgress();
    const client = await openLibrarySession(
      options({ endpointUrl: `opc.tcp://[::1]:${PORT}${PATH_SEGMENT}`, host: "[::1]", egress }),
    );
    try {
      const [value] = await client.read(["i=2255"]);
      expect(value?.statusCode).toBe("Good");
    } finally {
      await client.close();
    }
    expect([...new Set(egress.asked)]).toEqual(["::1"]);
  }, 60_000);

  test("an open without the egress service is refused by name before any client is built", async () => {
    const root = join(mkdtempSync(join(tmpdir(), "opcua-no-egress-")), "pki");
    SCRATCH.push(root);
    // The options a dial to the relay states, with every member but the egress service.
    const bare = {
      endpointUrl: `opc.tcp://localhost:${relay.port}${PATH_SEGMENT}`,
      host: "localhost",
      port: relay.port,
      mode: "None" as const,
      identity: "anonymous" as const,
      pkiRoot: root,
      tunnelled: false,
    };
    const before = relay.accepted();
    const refused = await openLibrarySession(bare).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OpcuaConfigError);
    expect((refused as Error).message).toBe(OPCUA_NO_EGRESS_SERVICE);
    // No certificate store was built: the PKI root was never created, and nothing was dialled.
    expect(existsSync(root)).toBe(false);
    expect(relay.accepted() - before).toBe(0);
  });

  /*
   * THE LIBRARY'S ENVIRONMENT CAN FORCE ENDPOINT DISCOVERY on every connect, None included: node-opcua-client reads
   * NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY once, when it is loaded, and a client that holds no server certificate then
   * fetches one through a temporary client of its own, which takes no transport factory, before it dials. The package's
   * GetEndpoints dial holds none, since it is the dial that reads one, so the open is refused by name before any client
   * is built. The open is made in a child process started with the variable set, so the library loads with it, against
   * this file's server through the counting relay: the server accepts no socket at all.
   */
  test("a dial the library's environment forces to discover endpoints opens no socket outside the call's egress service", async () => {
    const directory = mkdtempSync(join(tmpdir(), "opcua-forced-discovery-"));
    SCRATCH.push(directory);
    const script = join(directory, "child.ts");
    const source = (path: string): string => JSON.stringify(join(import.meta.dir, path));
    writeFileSync(
      script,
      [
        `import ${source("../../src/hostname-guard.ts")};`,
        `import { readConnection } from ${source("../../src/connection-options.ts")};`,
        `import { openLibrarySession } from ${source("../../src/library.ts")};`,
        `import { loopbackEgress } from ${source("../helpers/egress.ts")};`,
        `import { declaredEnvironment } from ${source("../helpers/environment.ts")};`,
        "const egress = loopbackEgress();",
        "let refused;",
        "try {",
        "  const options = readConnection({",
        '    connection: { host: process.env.OPCUA_CHILD_ENDPOINT, securityMode: "None" },',
        "    env: declaredEnvironment(process.env),",
        "    stateDirectory: process.env.OPCUA_CHILD_PKI,",
        "    socketEgress: egress,",
        "  });",
        "  const client = await openLibrarySession(options);",
        "  await client.close();",
        "} catch (error) {",
        "  refused = { name: error?.name, message: error?.message };",
        "}",
        "console.log(JSON.stringify({ refused, asked: egress.asked }));",
        "process.exit(0);",
        "",
      ].join("\n"),
    );
    const before = relay.accepted();
    // Spawned without blocking: the server the child dials runs in this process.
    const child = Bun.spawn([process.execPath, script], {
      env: {
        ...process.env,
        NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY: "1",
        OPCUA_CHILD_ENDPOINT: `opc.tcp://localhost:${relay.port}${PATH_SEGMENT}`,
        OPCUA_CHILD_PKI: pkiRoot(),
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const exitCode = await child.exited;
    if (exitCode !== 0) throw new Error(`the child ${howItFailed(child)}: ${stderr}`);
    // The child prints its answer on its last line; a Windows child ends it with CRLF, which trim drops.
    const answer = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as {
      refused?: { name?: string; message?: string };
      asked?: string[];
    };
    expect(answer.refused).toEqual({ name: "OpcuaConfigError", message: OPCUA_FORCED_ENDPOINT_DISCOVERY });
    expect(answer.asked).toEqual([]);
    // The library's own fetch would be a socket the service was never asked about.
    expect(relay.accepted() - before).toBe(0);
  }, 90_000);

  test.each(["Sign", "SignAndEncrypt"] as const)(
    "Sign and SignAndEncrypt dial both their channels through the service: %s",
    async (mode) => {
      // The client trusts no server it was not told to: the first dial is refused and leaves the server's certificate
      // in the PKI root's rejected folder, which the reader is told to move into trusted/certs, and that is done here.
      const root = pkiRoot();
      const refused = await openLibrarySession(relayed(loopbackEgress(), { mode, pkiRoot: root })).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(String((refused as Error).message)).toContain("BadCertificateUntrusted");
      mkdirSync(join(root, "trusted", "certs"), { recursive: true });
      for (const file of readdirSync(join(root, "rejected"))) {
        renameSync(join(root, "rejected", file), join(root, "trusted", "certs", file));
      }
      const egress = loopbackEgress();
      const before = relay.accepted();
      const client = await openLibrarySession(relayed(egress, { mode, pkiRoot: root }));
      try {
        const [value] = await client.read(["i=2258"]);
        expect(value?.statusCode).toBe("Good");
      } finally {
        await client.close();
      }
      // Two sockets, both through the service: the GetEndpoints dial and the session's. A secured client left to fetch
      // the server's certificate itself opens a third through a client of its own that takes no transport factory,
      // which the dial is handed the certificate to avoid (library.ts, `requireTrusted`).
      expect(relay.accepted() - before).toBe(2);
      expect(egress.resolved).toEqual(["localhost", "localhost"]);
      expect(egress.asked).toEqual(["localhost", "localhost"]);
    },
    60_000,
  );

  /**
   * A PKI root that trusts the server: a first secured dial is refused and leaves the server's certificate in the
   * root's rejected folder, which the reader is told to move into trusted/certs, and that is done here.
   */
  async function trustingRoot(mode: "Sign" | "SignAndEncrypt"): Promise<string> {
    const root = pkiRoot();
    await openLibrarySession(relayed(loopbackEgress(), { mode, pkiRoot: root })).then(
      () => undefined,
      () => undefined,
    );
    mkdirSync(join(root, "trusted", "certs"), { recursive: true });
    for (const file of readdirSync(join(root, "rejected"))) {
      renameSync(join(root, "rejected", file), join(root, "trusted", "certs", file));
    }
    return root;
  }

  /** Every client the package builds while `run` runs, with the settings it was built with. */
  async function clientsBuiltDuring(
    run: () => Promise<unknown>,
  ): Promise<{ readonly settings: { readonly serverCertificate?: Buffer }; readonly client: OPCUAClient }[]> {
    const create = OPCUAClient.create.bind(OPCUAClient);
    const built: { settings: { serverCertificate?: Buffer }; client: OPCUAClient }[] = [];
    const spy = spyOn(OPCUAClient, "create").mockImplementation((settings) => {
      const client = create(settings);
      built.push({ settings: settings as { serverCertificate?: Buffer }, client });
      return client;
    });
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
    return built;
  }

  /*
   * THE SESSION'S DIAL IS HANDED THE CERTIFICATE ITS ENDPOINT PRESENTED, in every mode, so the library never fetches one
   * through a client of its own (`fetchServerCertificate` in node-opcua-client, whose temporary client takes no
   * transport factory). The certificate is the one the package's own GetEndpoints dial read, through the service.
   */
  test.each(["None", "Sign", "SignAndEncrypt"] as const)(
    "the certificate each session dial is handed is the one its endpoint presented on the package's own GetEndpoints dial: %s",
    async (mode) => {
      const root = mode === "None" ? pkiRoot() : await trustingRoot(mode);
      const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints(relayed(loopbackEgress(), { pkiRoot: root }));
      const built = await clientsBuiltDuring(async () => {
        const client = await openLibrarySession(relayed(loopbackEgress(), { mode, pkiRoot: root }));
        await client.close();
      });
      // The GetEndpoints dial, handed nothing, and the session's dial.
      expect(built.length).toBe(2);
      expect(built[0]?.settings.serverCertificate).toBeUndefined();
      const handed = built[1]?.settings.serverCertificate;
      const policy = built[1]?.client.securityPolicy;
      const chosen = endpoints.find(
        (endpoint) => endpoint.securityMode === mode && (mode === "None" || endpoint.securityPolicyUri === policy),
      );
      expect(chosen?.serverCertificate).toBeDefined();
      expect(handed).toBeDefined();
      // Byte for byte, the DER the GetEndpoints dial read.
      expect(Buffer.from(handed ?? []).equals(Buffer.from(chosen?.serverCertificate ?? []))).toBe(true);
    },
    60_000,
  );

  /*
   * THE TRUST LIST STILL DECIDES, in the package's check of the certificate it hands the dial (`requireTrusted` in
   * library.ts, the certificate manager's public `checkCertificate`), with the library's own sentence, before the
   * session's dial opens a socket.
   */
  test.each(["Sign", "SignAndEncrypt"] as const)(
    "an untrusted server certificate is refused on %s in the library's own words, before the session's dial opens a socket",
    async (mode) => {
      const root = pkiRoot();
      const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints(relayed(loopbackEgress(), { pkiRoot: root }));
      const chosen = endpoints.find((endpoint) => endpoint.securityMode === mode);
      expect(chosen?.serverCertificate).toBeDefined();
      // At the bridge: the library's own sentence for the trust list's answer, and no socket for the session's dial.
      const before = relay.accepted();
      const thrown = await OPCUA_LIBRARY_BRIDGE.openSession({
        ...relayed(loopbackEgress(), { mode, pkiRoot: root }),
        ...(chosen === undefined ? {} : { policyUri: chosen.securityPolicyUri }),
        ...(chosen?.serverCertificate === undefined ? {} : { serverCertificate: chosen.serverCertificate }),
      }).then(
        (session) => session,
        (error: unknown) => error,
      );
      expect(String((thrown as Error).message)).toContain(
        "server Certificate verification failed with err BadCertificateUntrusted",
      );
      expect(relay.accepted() - before).toBe(0);
      // Through the session: the error table's sentence for that status, naming the root the reader acts in.
      const refused = await openLibrarySession(relayed(loopbackEgress(), { mode, pkiRoot: root })).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(OpcuaConfigError);
      expect((refused as Error).message).toBe(statusSentence("BadCertificateUntrusted", root));
    },
    60_000,
  );

  /*
   * WITH NO POLICY NAMED, THE SESSION DIALS THE STRONGEST POLICY THE SERVER OFFERS, by the provider's own order and not
   * the server's listing: the in-process server lists Basic256Sha256 first and offers Aes256_Sha256_RsaPss as well.
   */
  test.each(["Sign", "SignAndEncrypt"] as const)(
    "with no policy named, a secured session dials the strongest policy the in-process server offers: %s",
    async (mode) => {
      const root = await trustingRoot(mode);
      const open = OPCUA_LIBRARY_BRIDGE.openSession.bind(OPCUA_LIBRARY_BRIDGE);
      const dialled: (string | undefined)[] = [];
      const spy = spyOn(OPCUA_LIBRARY_BRIDGE, "openSession").mockImplementation(async (options) => {
        dialled.push(options.policyUri);
        return open(options);
      });
      try {
        const client = await openLibrarySession(relayed(loopbackEgress(), { mode, pkiRoot: root }));
        try {
          const [value] = await client.read(["i=2255"]);
          expect(value?.statusCode).toBe("Good");
        } finally {
          await client.close();
        }
      } finally {
        spy.mockRestore();
      }
      expect(dialled).toEqual(["http://opcfoundation.org/UA/SecurityPolicy#Aes256_Sha256_RsaPss"]);
    },
    60_000,
  );

  test.each(["Sign", "SignAndEncrypt"] as const)(
    "a pinned thumbprint that does not match is refused on %s before the session's dial",
    async (mode) => {
      const root = await trustingRoot(mode);
      const before = relay.accepted();
      const refused = await openLibrarySession(
        relayed(loopbackEgress(), { mode, pkiRoot: root, pinnedThumbprint: "0".repeat(64) }),
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(OpcuaConfigError);
      expect((refused as Error).message).toMatch(/pins the server certificate/);
      expect(relay.accepted() - before).toBe(1);
    },
    60_000,
  );

  /*
   * THE CHANNEL STILL MAKES THE SERVER PROVE IT HOLDS THE KEY OF THE CERTIFICATE THE DIAL WAS HANDED. A secured channel's
   * OpenSecureChannel request is encrypted with the public key of that certificate and names its thumbprint as the
   * receiver's (node-opcua-secure-channel, `ClientSecureChannelLayer`'s `create` and its asymmetric security header),
   * so a server that does not hold its key can open no channel. Driven at the bridge, which is handed a certificate
   * the trust list accepts and whose key the server does not hold: the client's own, written into the same root by the
   * dial that trusted the server.
   */
  test.each(["Sign", "SignAndEncrypt"] as const)(
    "a certificate whose key the server does not hold opens no channel on %s, so the server proves its key",
    async (mode) => {
      const root = await trustingRoot(mode);
      const own = readFileSync(join(root, "own", "certs", "client_certificate.pem"), "utf8");
      const der = Buffer.from(own.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""), "base64");
      writeFileSync(join(root, "trusted", "certs", "client_certificate.der"), der);
      const sessions = server.currentSessionCount;
      const refused = await OPCUA_LIBRARY_BRIDGE.openSession({
        ...relayed(loopbackEgress(), { mode, pkiRoot: root }),
        policyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
        serverCertificate: new Uint8Array(der),
      }).then(
        (session) => session,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(Error);
      expect((refused as Error).message).not.toContain("verification failed");
      expect(server.currentSessionCount).toBe(sessions);
    },
    60_000,
  );

  /*
   * NO CLIENT THE PACKAGE BUILDS RECONNECTS ON FAILURE. The library's repair of a broken channel fetches the server's
   * certificate again through a temporary client of its own (`_recreate_secure_channel`, reached only from
   * `_repairConnection`, which a channel's close starts only while `reconnectOnFailure` is true): with no retry, that
   * path is never taken, and a broken session is replaced by the package's own pool through a new dial instead.
   */
  test("no client the package builds reconnects on failure, so the library's repair path never runs", async () => {
    const built = await clientsBuiltDuring(async () => {
      const client = await openLibrarySession(relayed(loopbackEgress()));
      await client.close();
    });
    expect(built.length).toBe(2);
    for (const { client } of built) expect(client.reconnectOnFailure).toBe(false);
  }, 60_000);
});

/**
 * A SERVER'S OWN POLICY TEXT IS NOT QUOTED. A second in-process server, started for this block, whose secured endpoint
 * descriptions carry policy URIs that end in a run-time marker: node-opcua-server 2.187.26 offers no option for a policy
 * URI it does not know, so the URIs are rewritten on the description objects its `endpointDescriptions()` returns, which
 * its GetEndpoints answers from (a fixture choice, asserted below to have taken, so a server bump fails here by name).
 * An open that asks for a policy no endpoint offers is refused, and neither an editor's nor an agent-mode refusal holds
 * the marker.
 */
describe("a server's own policy text", () => {
  const marker = randomUUID();
  let planted: OPCUAServer;
  let plantedEndpoint = "";

  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "opcua-planted-server-pki-"));
    SCRATCH.push(root);
    planted = new OPCUAServer({
      port: 0,
      resourcePath: PATH_SEGMENT,
      serverCertificateManager: new OPCUACertificateManager({
        rootFolder: root,
        automaticallyAcceptUnknownCertificate: true,
      }),
    });
    await planted.initialize();
    await planted.start();
    for (const endpoint of planted.endpoints) {
      for (const description of endpoint.endpointDescriptions()) {
        if (!description.securityPolicyUri?.endsWith("#None")) {
          description.securityPolicyUri = `${description.securityPolicyUri}-${marker}`;
        }
      }
    }
    plantedEndpoint = `opc.tcp://127.0.0.1:${planted.endpoints[0]?.port}${PATH_SEGMENT}`;
  }, 60_000);

  afterAll(async () => {
    await planted.shutdown(0);
  });

  test("a server's own policy text reaches neither an editor's nor an agent-mode open's refusal", async () => {
    // The rewrite took: the server's own GetEndpoints answer carries the marker.
    const offered = await OPCUA_LIBRARY_BRIDGE.readEndpoints(options({ endpointUrl: plantedEndpoint }));
    expect(offered.some((endpoint) => endpoint.securityPolicyUri.endsWith(marker))).toBe(true);
    const connection = {
      host: plantedEndpoint,
      securityMode: "Sign",
      securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Basic128Rsa15",
    };
    for (const opening of [
      { connection, stateDirectory: pkiRoot() },
      { connection, stateDirectory: pkiRoot(), policy: AGENT_STATEMENTS, agentReadRoots: ["i=85"] },
    ]) {
      const refused = await servedProvider(opening)
        .connect()
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(Error);
      expect((refused as Error).message).not.toContain(marker);
    }
  }, 60_000);
});
