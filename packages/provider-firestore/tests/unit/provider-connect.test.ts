/**
 * The Firestore record's open and the calls that answer with no request (spec 3.3, 3.4, 4.3, 4.4): validation, the
 * database-resource probe and its Datastore-mode, disabled-access and unreadable refusals, the emulator's one id page
 * with Bearer owner and its cautions, a pasted token's caution, the open's statement timeout handed to the transport,
 * the credential's forms on every context, the close, and the calls that send nothing. Ported from Studio's
 * tests/unit/db/firestore/provider-connect.test.ts: the record is reached as Studio's host reaches it, served through
 * the SDK's `serve` (tests/helpers/served.ts), and the real transport runs over the fake seams.
 *
 * What left with the move, each held elsewhere: the capabilities and the labels are the manifest's
 * (tests/unit/manifest.test.ts), Explain is not served (plan D4), `prepareQuery` and statement parameters are the
 * host's (the manifest honours no page and no `params`, and Studio's host refuses either before the record is called,
 * held below over `serve`), and maintenance, the performance, slow query, session, table, index and storage panels are
 * not offered, so the host answers them.
 */
import { describe, expect, test } from "bun:test";
import { CallRefusalError } from "@libredb/provider-sdk/calls";
import { validateFirestoreConnection } from "../../src/connection-options";
import { ENV } from "../../src/constants";
import { ERROR_SENTENCES } from "../../src/errors";
import { DatabaseConfigError } from "../../src/kinds";
import { buildRequest } from "../../src/requests";
import { FIRESTORE_PROVIDER_SENTENCES as S, sessionBase } from "../../src/provider";
import { secretForms } from "../../src/server-text";
import { type FakeFirestoreSeams, fakeSeams, jsonAnswer } from "../helpers/firestore-seams";
import {
  DATABASE,
  firestoreConnection,
  googleServer,
  isProbe,
  PASTED_TOKEN,
  PROVIDER_DOCS,
  PROVIDER_TARGET,
  requestsOf,
  type WireHandler,
  wire,
} from "../helpers/firestore-provider";
import { jsonAnswer as replayedJsonAnswer, scriptedTransport, UNRECORDED_ANSWER } from "../helpers/firestore-replay";
import { type ServedProvider, servedProvider } from "../helpers/served";

const EMULATOR = { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" };
const TIME = "2026-10-12T00:00:00.000000Z";

function seamsOf(handler: WireHandler, env: Record<string, string> = {}): FakeFirestoreSeams {
  return fakeSeams({ env, answer: wire(handler) });
}

function provider(seams: FakeFirestoreSeams, overrides: Record<string, string> = {}): ServedProvider {
  return servedProvider({ connection: firestoreConnection(overrides), queryTimeout: 1000 }, seams);
}

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("the open's checks", () => {
  test("an emulator host of any other shape is refused at the open, before any transport exists", async () => {
    const seams = seamsOf(googleServer(), { FIRESTORE_EMULATOR_HOST: "http://127.0.0.1:8080" });
    await expect(provider(seams).connect()).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(seams.lanes).toHaveLength(0);
  });

  test("validation refuses the connection's field rules before any transport exists", async () => {
    const seams = seamsOf(googleServer());
    const refused = provider(seams, { database: "" });
    await expect(refused.connect()).rejects.toBeInstanceOf(DatabaseConfigError);
    await expect(refused.connect()).rejects.toThrow(validateFirestoreConnection({ database: "" })[0]);
    expect(seams.lanes).toHaveLength(0);
  });
});

describe("connect against Google", () => {
  test("one database-resource probe, no token lane for a pasted token, and the token's caution", async () => {
    const seams = seamsOf(googleServer());
    const firestore = provider(seams);
    await firestore.connect();
    expect(firestore.isConnected()).toBe(true);
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["api"]);
    const requests = requestsOf(seams);
    expect(requests).toHaveLength(1);
    expect(isProbe(requests[0])).toBe(true);
    expect(requests[0].authorization).toBe(`Bearer ${PASTED_TOKEN}`);
    expect(await firestore.connectWarnings()).toEqual([{ message: S.pastedToken }]);
    expect(seams.fileReads).toEqual([]);
    // The check sends nothing.
    expect(requestsOf(seams)).toHaveLength(1);
  });

  test("the open's statement timeout reaches the transport's deadline (spec 8.2)", async () => {
    const seams = seamsOf(googleServer());
    await provider(seams).connect();
    expect(seams.deadlines.map((deadline) => deadline.ms)).toContain(1000 + 5000);
  });

  test("a Datastore-mode database is refused with its own sentence and the transport closed", async () => {
    const seams = seamsOf(googleServer({ ...DATABASE, type: "DATASTORE_MODE" }));
    const firestore = provider(seams);
    await expect(firestore.connect()).rejects.toThrow(`${ERROR_SENTENCES.datastoreMode}.`);
    expect(firestore.isConnected()).toBe(false);
    expect(seams.lanesOf("api").map((lane) => lane.closed)).toEqual([1]);
  });

  test("a database with Firestore API access off is refused with its own sentence", async () => {
    const seams = seamsOf(googleServer({ ...DATABASE, firestoreDataAccessMode: "DATA_ACCESS_MODE_DISABLED" }));
    const connecting = provider(seams).connect();
    await expect(connecting).rejects.toBeInstanceOf(DatabaseConfigError);
    await expect(connecting).rejects.toThrow(`${ERROR_SENTENCES.dataAccessDisabled}.`);
  });

  test("a probe answer it cannot read is refused", async () => {
    await expect(provider(seamsOf(googleServer([1]))).connect()).rejects.toThrow(`${ERROR_SENTENCES.probeUnreadable}.`);
  });

  test("the overview names the edition and sends no request", async () => {
    const seams = seamsOf(googleServer());
    const firestore = provider(seams);
    await firestore.connect();
    expect((await firestore.getOverview()).version).toBe("Cloud Firestore, Standard edition");
    const plain = provider(seamsOf(googleServer({ ...DATABASE, databaseEdition: undefined })));
    await plain.connect();
    expect((await plain.getOverview()).version).toBe("Cloud Firestore");
    expect(requestsOf(seams)).toHaveLength(1);
  });
});

describe("connect against the emulator", () => {
  const env = { ...EMULATOR, FIRESTORE_SERVER_CREDENTIALS: "true", GOOGLE_APPLICATION_CREDENTIALS: "/keys/sa.json" };

  test("one id page with Bearer owner, no credential read, and the emulator's cautions", async () => {
    const seams = seamsOf(() => jsonAnswer({}), env);
    const firestore = provider(seams, { password: "" });
    await firestore.connect();
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["emulator"]);
    expect(seams.fileReads).toEqual([]);
    const requests = requestsOf(seams);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", body: { pageSize: 1 } });
    expect(
      requests[0].path.endsWith(
        buildRequest(PROVIDER_TARGET, { kind: "listCollectionIds", parent: [], pageSize: 1 }).path,
      ),
    ).toBe(true);
    for (const request of requests) expect(request.authorization).toBe("Bearer owner");
    expect(await firestore.connectWarnings()).toEqual([
      { message: S.emulator("127.0.0.1:8080") },
      { message: S.emptyEmulator },
    ]);
    expect(S.emulator("127.0.0.1:8080")).toBe(
      "Connected to the Firestore emulator at 127.0.0.1:8080, not to Google; FIRESTORE_EMULATOR_HOST is set on this server",
    );
    expect((await firestore.getOverview()).version).toBe("Firestore emulator at 127.0.0.1:8080");
  });

  test("an emulator that lists a collection gets no empty-project hint", async () => {
    const firestore = provider(
      seamsOf(() => jsonAnswer({ collectionIds: ["users"] }), env),
      { password: "" },
    );
    await firestore.connect();
    expect(await firestore.connectWarnings()).toEqual([{ message: S.emulator("127.0.0.1:8080") }]);
  });

  test("the check names each caution by an id in a declared caution id's form", async () => {
    const firestore = provider(
      seamsOf(() => jsonAnswer({}), env),
      { password: "" },
    );
    await firestore.connect();
    const ids = (await firestore.cautions()).map((caution) => caution.id);
    expect(ids).toEqual(["emulator", "empty-emulator"]);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
  });

  test("a credential in the connection is refused before any transport exists", async () => {
    const seams = seamsOf(() => jsonAnswer({}), env);
    await expect(provider(seams).connect()).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(seams.lanes).toHaveLength(0);
  });

  test("an emulator answer it cannot read is refused", async () => {
    await expect(
      provider(
        seamsOf(() => jsonAnswer([]), env),
        { password: "" },
      ).connect(),
    ).rejects.toThrow(`${ERROR_SENTENCES.probeUnreadable}.`);
  });
});

describe("lifecycle and the calls that send no request", () => {
  test("the close closes the transport and a second open replaces the session", async () => {
    const seams = seamsOf(googleServer());
    const firestore = provider(seams);
    await firestore.connect();
    await firestore.connect();
    expect(seams.lanesOf("api").map((lane) => lane.closed)).toEqual([1, 0]);
    await firestore.disconnect();
    expect(seams.lanesOf("api").map((lane) => lane.closed)).toEqual([1, 1]);
    expect(firestore.isConnected()).toBe(false);
    expect(await firestore.connectWarnings()).toEqual([]);
  });

  test("health, the overview and containers answer with no request", async () => {
    const seams = seamsOf(googleServer());
    const firestore = provider(seams);
    await firestore.connect();
    expect(await firestore.getHealth()).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
    expect((await firestore.getOverview()).tableCount).toBe(0);
    expect(await firestore.listContainers()).toEqual([]);
    expect(requestsOf(seams)).toHaveLength(1);
  });

  test("a panel the manifest does not offer is refused by the host and by the record alike", async () => {
    const firestore = provider(seamsOf(googleServer()));
    await firestore.connect();
    const served = await rejected(firestore.panel({ panel: "storage" }));
    expect(served).toBeInstanceOf(CallRefusalError);
    expect((served as CallRefusalError).refusals.map((refusal) => refusal.rule)).toEqual(["request-panel-not-offered"]);
  });

  test("statements take no parameters: the host refuses them before the record is called", async () => {
    const seams = seamsOf(googleServer());
    const firestore = provider(seams);
    await firestore.connect();
    const refused = await rejected(
      firestore.record.console.execute(
        firestore.handle(),
        { statement: 'db.collection("users")', params: [1], page: { unlimited: true } },
        firestore.context(),
      ),
    );
    expect(refused).toBeInstanceOf(CallRefusalError);
    // The probe alone: the statement was never sent.
    expect(requestsOf(seams)).toHaveLength(1);
  });
});

describe("the surfaces are wired to their modules", () => {
  const ids: WireHandler = (request) =>
    request.path.endsWith(":listCollectionIds")
      ? jsonAnswer({ collectionIds: ["users", "orders"] })
      : request.path.endsWith(":runQuery")
        ? jsonAnswer([
            {
              document: {
                name: `${PROVIDER_DOCS}/users/alice`,
                fields: { age: { integerValue: "3" } },
                createTime: TIME,
              },
              readTime: TIME,
            },
            { readTime: TIME, done: true },
          ])
        : jsonAnswer({ name: `${PROVIDER_DOCS}/users/alice`, fields: {}, createTime: TIME, updateTime: TIME });

  test("tree, Keys panel, Source tab and console each reach Firestore through the session", async () => {
    const seams = seamsOf(googleServer(DATABASE, ids));
    const firestore = provider(seams);
    await firestore.connect();
    expect(await firestore.countObjects([])).toEqual({ collection: { count: 2 } });
    expect((await firestore.listObjects([], "collection")).map((object) => object.name)).toEqual(["orders", "users"]);
    expect((await firestore.describeObject(["users"], "collection")).columns.map((column) => column.name)).toEqual([
      "__name__",
      "age",
    ]);
    expect((await firestore.describeObjects([], "collection", 1)).details).toHaveLength(1);
    expect((await firestore.scanKeysPage({ cursor: "0", count: 10, level: true })).prefixes).toEqual([
      "orders/",
      "users/",
    ]);
    expect((await firestore.readObjectSource(["users/alice"], "document")).parts).toHaveLength(3);
    expect((await firestore.query('db.collection("users").limit(1)')).rowCount).toBe(1);
    expect(requestsOf(seams).every((request) => request.lane === "api")).toBe(true);
  });
});

describe("the credential's forms reach every context (S7)", () => {
  test("sessionBase names the credential kind and the forms of its secrets", () => {
    const emulator = { host: "127.0.0.1", port: 8080, origin: "http://127.0.0.1:8080", display: "127.0.0.1:8080" };
    expect(sessionBase({ mode: "emulator", emulator })).toEqual({ credential: "emulator", secretForms: [] });
    expect(sessionBase({ mode: "google", credentials: { type: "access_token", token: PASTED_TOKEN } })).toEqual({
      credential: "access_token",
      secretForms: secretForms([PASTED_TOKEN]),
    });
    const keyText = `-----BEGIN KEY-----${crypto.randomUUID()}`;
    const key = { type: "service_account", clientEmail: "a@p.iam.gserviceaccount.com", privateKey: keyText } as const;
    expect(sessionBase({ mode: "google", credentials: key })).toEqual({
      credential: "service_account",
      secretForms: secretForms([key.privateKey]),
    });
    const keyId = crypto.randomUUID();
    expect(sessionBase({ mode: "google", credentials: { ...key, privateKeyId: keyId } }).secretForms).toEqual(
      secretForms([key.privateKey, keyId]),
    );
    const clientSecret = crypto.randomUUID();
    const refreshToken = crypto.randomUUID();
    const user = { type: "authorized_user", clientId: "c", clientSecret, refreshToken } as const;
    expect(sessionBase({ mode: "google", credentials: user })).toEqual({
      credential: "authorized_user",
      secretForms: secretForms([clientSecret, refreshToken]),
    });
    expect(
      sessionBase({ mode: "google", credentials: { type: "metadata", host: "metadata.google.internal" } }),
    ).toEqual({
      credential: "metadata",
      secretForms: [],
    });
  });

  test("a Google message quoting the pasted token is withheld on a Keys page", async () => {
    const denied: WireHandler = () =>
      jsonAnswer(
        { error: { code: 403, status: "PERMISSION_DENIED", message: `token ${PASTED_TOKEN} is not allowed` } },
        403,
      );
    const firestore = provider(seamsOf(googleServer(DATABASE, denied)));
    await firestore.connect();
    const failure = (await rejected(firestore.scanKeysPage({ cursor: "0", count: 10, level: true }))) as Error;
    expect(failure.message).not.toContain(PASTED_TOKEN);
    expect(failure.message).toContain(ERROR_SENTENCES.withheld);
  });
});

const EMULATOR_ADDRESS = "127.0.0.1:8080";
async function emulatorProvider(): Promise<ServedProvider> {
  const script = scriptedTransport((_lane, request) =>
    request.url.endsWith(":listCollectionIds") ? replayedJsonAnswer({}) : UNRECORDED_ANSWER,
  );
  const env = fakeSeams({ env: { [ENV.emulatorHost]: EMULATOR_ADDRESS } }).env;
  const firestore = servedProvider(
    { connection: { database: "demo-libredb" }, queryTimeout: 30_000 },
    { createTransport: script.createTransport, env },
  );
  await firestore.connect();
  return firestore;
}

describe("the emulator cautions over a replayed transport", () => {
  test("an emulator connect cautions that it is the emulator and that the project is empty", async () => {
    const firestore = await emulatorProvider();
    const messages = (await firestore.connectWarnings()).map((warning) => warning.message);
    expect(messages).toEqual([S.emulator(EMULATOR_ADDRESS), S.emptyEmulator]);
    await firestore.disconnect();
  });
});
