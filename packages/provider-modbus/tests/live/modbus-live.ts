/**
 * Live check of a built Studio serving this package, against the pinned third-party device
 * (`tests/fixtures/docker/compose-service.yml`): does every editor surface answer over Studio's routes what the
 * device's four tables hold, refuse what it refuses before anything is dialled, and leave the device able to answer
 * somebody else?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record against fake devices written in this package, so
 * they say what the package answers to a device the same hands wrote. Only the fixture, `oitc/modbus-server` wrapping
 * pymodbus, can say that the reads are right against a server somebody else wrote, and only a running Studio says what
 * the routes answer today.
 *
 * WHAT IT CHECKS, the legacy live check's items in HTTP form: the four tables read as ranges (`7000 + 11 x N`, the
 * descending input run, the coil and discrete input patterns); a read starting part way in; named points through a
 * register map; past the end of a table answered zero; the three refusals before anything is dialled (a table the
 * protocol does not have, a count past the protocol's limit, a request that is not a JSON object); the device still
 * answering another client afterwards and the four tables unchanged. Beside them: Test Connection with a map and with
 * none (the empty register map caution), the tree of units and points, health, the served engine against the manifest,
 * a port with nothing on it answered as a connection failure, and the device's digest against the manifest's
 * compatibility. The package builds four read function codes and the identification request and nothing else, so
 * nothing is written and nothing is left to restore; the last item reads the four tables again to show it.
 *
 * NOT CARRIED: the agent boundary's raw write probes and the single-client lockout, which need the frozen kit's
 * fixtures (`tests/fixtures/2.3.0/agent-boundary/`) and an agent run; docs/modbus.md says so.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the fixture up (`docker compose -f tests/fixtures/docker/compose-service.yml up -d`, or CI's pinned device),
 * reachable at LIBREDB_LIVE_MODBUS_HOST and LIBREDB_LIVE_MODBUS_PORT from Studio and from the machine this check runs
 * on, which asks the device directly as a plant's own HMI would; then a built Studio with local auth and custom
 * connections allowed for the admin.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    the admin's password
 *   LIBREDB_LIVE_MODBUS_HOST       the device's host
 *   LIBREDB_LIVE_MODBUS_PORT       the device's port
 * and, optionally, MODBUS_LIVE_DIGEST, the digest the device was started from: unset, the digest item is not measured
 * and says so; with `--strict`, as CI runs it, an item that is not measured fails the run.
 *
 * RUN, from packages/provider-modbus:
 *   bun run live:modbus
 *   bun run live:modbus -- --strict
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { connect, type Socket } from "node:net";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const STRICT = process.argv.slice(2).includes("--strict");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MODBUS_HOST",
  "LIBREDB_LIVE_MODBUS_PORT",
]);

const ENGINE = manifest.engines[0];
const HOST = env.LIBREDB_LIVE_MODBUS_HOST;
const PORT = Number(env.LIBREDB_LIVE_MODBUS_PORT);
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
}

/**
 * The fixture's four tables, as formulas rather than as a table of numbers. `tests/fixtures/docker/README.md` carries
 * the same four and says why they look like this: an off-by-one against `1000 + N` moves a value by one and reads like
 * a plausible reading, where `7000 + 11 x N` moves it by eleven and a descending run makes a reversed range visible.
 */
const holding = (address: number): number => 7000 + 11 * address;
const inputRegister = (address: number): number => 8500 - 7 * address;
const coil = (address: number): boolean => address % 3 === 0;
const discreteInput = (address: number): boolean => [2, 3, 5, 7].includes(address);

/** Where each table stops answering its pattern and starts answering zero. */
const DEFINED = { holding_register: 10, input_register: 8, coil: 10, discrete_input: 8 } as const;

/** One point per table, so the named-point path is exercised beside the range path. */
const MAP = JSON.stringify([
  { name: "volts", unitId: 1, table: "holding_register", address: 0, type: "uint16", unit: "V" },
  { name: "amps", unitId: 1, table: "holding_register", address: 1, type: "uint16", unit: "A" },
  { name: "inlet", unitId: 1, table: "input_register", address: 0, type: "uint16", unit: "kPa" },
  { name: "pump", unitId: 1, table: "coil", address: 0, type: "bool" },
  { name: "lid", unitId: 1, table: "discrete_input", address: 2, type: "bool" },
]);

/** An inline connection to the fixture's device, as the connection form sends one, with the register map field. */
function connection(registerMap: string, extra: object = {}): Record<string, unknown> {
  return {
    id: `live-modbus-${RUN}-${registerMap === "" ? "no-map" : "map"}`,
    name: "modbus live check",
    type: "modbus",
    host: HOST,
    port: PORT,
    registerMap,
    ...extra,
  };
}

function same(got: unknown, want: unknown, what: string): void {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  must(a === b, `${what}: expected ${b}, read ${a}`);
}

/**
 * A raw client that is not this package's code, standing in for the plant's own HMI: it builds one Read Holding
 * Registers frame for address 0 by hand, because what is asked here is whether the DEVICE is still able to answer
 * somebody, and an answer read through the thing under test would not settle it.
 */
function hmiRead(budgetMs: number): Promise<number | "unanswered"> {
  return new Promise((resolve) => {
    const socket: Socket = connect(PORT, HOST, () => {
      const pdu = Buffer.from([3, 0, 0, 0, 1]);
      const head = Buffer.alloc(7);
      head.writeUInt16BE(0x4242, 0);
      head.writeUInt16BE(pdu.length + 1, 4);
      head[6] = 1;
      socket.write(Buffer.concat([head, pdu]));
    });
    const give = (outcome: number | "unanswered") => {
      socket.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => give("unanswered"), budgetMs);
    socket.on("error", () => {
      clearTimeout(timer);
      give("unanswered");
    });
    socket.on("data", (adu: Buffer) => {
      clearTimeout(timer);
      give(adu.length >= 11 ? adu.readUInt16BE(9) : -1);
    });
  });
}

async function main(): Promise<void> {
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console read of `statement` on the connection with the map. */
  const read = async (statement: string): Promise<Row[]> =>
    answered<Page>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: connection(MAP), sql: statement }),
    ).rows;

  const values = async (statement: string): Promise<unknown[]> => (await read(statement)).map((row) => row.value);

  /** The kind and sentence a refused console read carries. */
  const refusal = async (statement: string): Promise<{ readonly kind?: string; readonly error: string }> =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: connection(MAP), sql: statement }));

  /** All four tables, read as one list, so "nothing changed" is one comparison. */
  const fingerprint = async (): Promise<unknown[]> => {
    const all: unknown[] = [];
    for (const [table, count] of Object.entries(DEFINED)) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, as a reader would
      all.push(...(await values(`{"unit":1,"table":"${table}","address":0,"count":${count}}`)));
    }
    return all;
  };

  // The opening read is a check and not a bare statement: a run against a port with no device behind it must print a
  // FAIL line and a summary, not crash before the first check. Its count is asserted too, because two empty
  // fingerprints compare equal and "nothing changed" would pass on a device that answered nothing at all.
  let before: unknown[] | undefined;
  const expectedValues = Object.values(DEFINED).reduce((sum, count) => sum + count, 0);

  try {
    await check(
      "1. the device answers all four tables, which is what the rest of this run compares against",
      async () => {
        const taken = await fingerprint();
        same(taken.length, expectedValues, "the values the four tables answered");
        before = taken;
        return `${taken.length} values`;
      },
    );

    await check("2. Test Connection with a map answers success and no caution", async () => {
      const tested = answered<{ success: boolean; warnings?: readonly { message: string }[] }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: connection(MAP) }),
      );
      must(tested.success, "the connection was not reported a success");
      must(tested.warnings === undefined, `cautions on a connection with a map: ${JSON.stringify(tested.warnings)}`);
      // The dial holds nothing, so the device is free for another client straight after it.
      must((await hmiRead(1000)) !== "unanswered", "the device did not answer a second client after the test");
      return "success, and the device answers a second client";
    });

    await check("3. Test Connection with no map answers success with the empty register map caution", async () => {
      const tested = answered<{ success: boolean; warnings?: readonly { message: string }[] }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: connection("") }),
      );
      must(tested.success, "the connection was not reported a success");
      same(
        tested.warnings?.map((warning) => warning.message),
        ENGINE.cautions.map((caution) => caution.sentence),
        "the cautions",
      );
      return "the manifest's caution";
    });

    await check("4. every holding register answers 7000 + 11 x N, read as one range", async () => {
      same(
        await values('{"unit":1,"table":"holding_register","address":0,"count":10}'),
        Array.from({ length: 10 }, (_, address) => holding(address)),
        "the holding registers",
      );
      return "ten registers";
    });

    await check("5. the input registers answer a descending run, in the order they were asked for", async () => {
      same(
        await values('{"unit":1,"table":"input_register","address":0,"count":8}'),
        Array.from({ length: 8 }, (_, address) => inputRegister(address)),
        "the input registers",
      );
      return "eight registers";
    });

    await check("6. the bit tables answer their own patterns", async () => {
      same(
        await values('{"unit":1,"table":"coil","address":0,"count":10}'),
        Array.from({ length: 10 }, (_, address) => coil(address)),
        "the coils",
      );
      same(
        await values('{"unit":1,"table":"discrete_input","address":0,"count":8}'),
        Array.from({ length: 8 }, (_, address) => discreteInput(address)),
        "the discrete inputs",
      );
      return "ten coils and eight discrete inputs";
    });

    await check("7. a read starting part way in carries the address it asked for", async () => {
      const rows = await read('{"unit":1,"table":"holding_register","address":3,"count":2}');
      same(
        rows.map((row) => row.address),
        [3, 4],
        "the address column",
      );
      same(
        rows.map((row) => row.value),
        [holding(3), holding(4)],
        "the values beside it",
      );
      return "addresses 3 and 4";
    });

    await check("8. named points are read through the map", async () => {
      const rows = await read('{"read":["volts","amps","inlet","pump","lid"]}');
      const byName = new Map(rows.map((row) => [row.point, row.value]));
      same(byName.get("volts"), holding(0), "volts");
      same(byName.get("amps"), holding(1), "amps");
      same(byName.get("inlet"), inputRegister(0), "inlet");
      same(byName.get("pump"), coil(0), "pump");
      same(byName.get("lid"), discreteInput(2), "lid");
      return "five points";
    });

    await check("9. past the end of a table the device answers zero rather than an exception", async () => {
      // `initializeUndefinedRegisters` is true in tests/fixtures/docker/modbus_server.json, so this is the fixture's
      // shape. It is checked because a provider that silently dropped the tail of a block would otherwise look the
      // same as one that read it.
      same(
        await values(`{"unit":1,"table":"holding_register","address":${DEFINED.holding_register},"count":3}`),
        [0, 0, 0],
        "the registers past the end of the holding table",
      );
      return "three zeros";
    });

    await check(
      "10. the three refusals before anything is dialled, each a request fault naming what is wrong",
      async () => {
        const table = await refusal('{"unit":1,"table":"flux_capacitor","address":0,"count":1}');
        same(table.kind, "query", "the kind of an unknown table's refusal");
        must(table.error.includes('"table" must be one of'), `the refusal does not name the tables: ${table.error}`);
        const count = await refusal('{"unit":1,"table":"holding_register","address":0,"count":5000}');
        same(count.kind, "query", "the kind of a count past the limit");
        must(count.error.includes("125"), `the refusal does not name the bound: ${count.error}`);
        const text = await refusal("{not json");
        same(text.kind, "query", "the kind of a request that is not JSON");
        must(text.error.length > 0, "the refusal of a request that is not JSON said nothing");
        return "three refusals of kind query";
      },
    );

    await check("11. the tree shows the map's units and its points", async () => {
      const units = answered<{ name: string }[]>(
        "POST /api/db/objects/containers",
        await studio.post("/api/db/objects/containers", { connection: connection(MAP) }),
      );
      same(
        units.map((unit) => unit.name),
        ["1"],
        "the units",
      );
      const points = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", {
          connection: connection(MAP),
          container: ["1"],
          kind: "holding_register",
        }),
      );
      same(
        points.map((point) => point.name),
        ["volts", "amps"],
        "the holding register points of unit 1",
      );
      return "unit 1 with volts and amps";
    });

    await check("12. health answers", async () => {
      const health = answered<Record<string, unknown>>(
        "POST /api/db/health",
        await studio.post("/api/db/health", { connection: connection(MAP) }),
      );
      return `health ${Object.keys(health).join(", ")}`;
    });

    await check("13. the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("14. the device this ran against is the one the manifest's compatibility pins", () => {
      // CI exports the digest it started the device from; this item holds it equal to the tested image the manifest
      // names. Unset means a hand run, and the item says it was not measured rather than passing.
      const declared = process.env.MODBUS_LIVE_DIGEST;
      if (declared === undefined || declared === "") {
        must(!STRICT, "MODBUS_LIVE_DIGEST is not set, and --strict refuses a run that measured less than it claims");
        return "not measured: MODBUS_LIVE_DIGEST is not set";
      }
      const pinned = manifest.compatibility[0]?.tested[0]?.image.digest;
      must(pinned !== undefined, "the manifest's compatibility names no tested image");
      same(declared, pinned, "the digest the device was started from");
      return pinned;
    });

    await check("15. a port with nothing on it is a connection failure, not an empty read", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", {
          connection: connection(MAP, { id: `live-modbus-${RUN}-silent`, host: "127.0.0.1", port: 1 }),
        }),
      );
      same(failure.kind, "connection", "the kind of the failure");
      return `${failure.status} ${failure.kind ?? ""}`;
    });

    await check("16. after all of that the device still answers somebody else, and nothing changed", async () => {
      // The whole point of holding no connection: a plant's own HMI must not be locked out by Studio having read
      // something.
      same(await hmiRead(1000), holding(0), "what the second client read");
      // Never a comparison against `undefined`: if the opening read failed there is nothing to compare with.
      must(before !== undefined, "the opening read of the four tables did not happen, so nothing can be compared");
      same(await fingerprint(), before, "the fingerprint of all four tables");
      return "the device answers, and the four tables read as at the start";
    });
  } finally {
    for (const registerMap of [MAP, ""]) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      const closed = await studio.post("/api/db/disconnect", { connection: connection(registerMap) });
      answered("POST /api/db/disconnect", closed);
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
