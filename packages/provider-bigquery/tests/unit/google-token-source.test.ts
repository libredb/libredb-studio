/**
 * Google OAuth2 access tokens with no Google SDK: the grants, the metadata server, the cache and its one shared
 * refresh, the refusal reasons and the lanes, over neutral fakes. Studio's own tests
 * (tests/unit/db/auth/google/token-source.test.ts at 99045ca7a), their titles kept but where the package's port differs:
 * the assertion is signed and verified with node:crypto in place of jose, a lane takes the call's egress lookup in
 * place of Studio's egress decision, and a refusal carries no provider label. Every key, key id, secret and token is
 * generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { createTextTransport, type LookupSource } from "@libredb/provider-sdk/net";
import { AuthenticationError } from "../../src/errors";
import { GOOGLE_STS_URL, type GoogleExternalAccount } from "../../src/external-account";
import {
  type GoogleCredentials,
  googleCredentialSecrets,
  parseGoogleCredentialText,
} from "../../src/google-credentials";
import {
  createGoogleTokenSource,
  GOOGLE_TOKEN_SOURCE_SENTENCES as S,
  GOOGLE_TOKEN_URL,
  type GoogleAuthLane,
  type GoogleTokenSourceDeps,
} from "../../src/google-token-source";
import { secretForms } from "../../src/server-text";
import { BIGQUERY_FAILURES, BigQueryTransportFailure } from "../../src/transport-failures";
import {
  type FakeAnswer,
  FIXED_NOW,
  fakeClock,
  fakeTransports,
  held,
  jsonAnswer,
  tokenAnswer,
} from "../helpers/auth-fakes";

const PEM_PAIR = {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
} as const;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, ...PEM_PAIR });

const SCOPE = "https://www.googleapis.com/auth/datastore";
const TOKEN_RESPONSE_BYTES = 64 * 1024;
const KEY_ID = randomUUID();
const CLIENT_SECRET = randomUUID();
const REFRESH_TOKEN = `1//${randomUUID()}`;
const PASTED_TOKEN = `ya29.${randomUUID()}`;
const signal = new AbortController().signal;
const serviceAccount: GoogleCredentials = {
  type: "service_account",
  clientEmail: "reader@demo-p.iam.gserviceaccount.com",
  privateKey,
  privateKeyId: KEY_ID,
};
const user: GoogleCredentials = {
  type: "authorized_user",
  clientId: "cid.apps.googleusercontent.com",
  clientSecret: CLIENT_SECRET,
  refreshToken: REFRESH_TOKEN,
};
const metadata: GoogleCredentials = { type: "metadata", host: "meta.internal:8080" };
const METADATA_URL =
  "http://meta.internal:8080/computeMetadata/v1/instance/service-accounts/default/token?scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdatastore";
/** A lookup source that answers the runtime's own resolver; the fakes dial nothing, so it is never used. */
const ANY_LOOKUP: LookupSource = () => null;

/** The clock, its deadlines and the recorded lanes of one source. */
function fakeSeams(answer: FakeAnswer<GoogleAuthLane>) {
  return { ...fakeClock(), ...fakeTransports(answer) };
}
type FakeSeams = ReturnType<typeof fakeSeams>;

/** The deps of one source, over the given lookup source, which the metadata lane is handed as well. */
function depsOf(seams: FakeSeams, lookup = ANY_LOOKUP): GoogleTokenSourceDeps {
  return {
    scope: SCOPE,
    maxResponseBytes: TOKEN_RESPONSE_BYTES,
    now: () => seams.now(),
    timeoutSignal: (ms) => seams.timeoutSignal(ms),
    createTransport: seams.createTransport,
    lookup,
    metadataLookup: lookup,
  };
}

function sourceOf(credentials: GoogleCredentials, answer: FakeAnswer<GoogleAuthLane>, lookup = ANY_LOOKUP) {
  const seams = fakeSeams(answer);
  return { seams, source: createGoogleTokenSource(credentials, depsOf(seams, lookup)) };
}

/** Lets queued microtasks run, so a refresh that awaits key import or a grant reaches its transport. */
async function settle(): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- each turn must drain before the next is queued.
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

/** One base64url segment of a compact JWS, read as JSON. */
function segmentJson(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

/** The header and claims of an RS256 compact JWS, after its signature is verified with the test's public key. */
function verifiedAssertion(assertion: string): { readonly header: unknown; readonly payload: unknown } {
  const [header, payload, signature] = assertion.split(".");
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    createPublicKey(publicKey),
    Buffer.from(signature, "base64url"),
  );
  expect(signed).toBe(true);
  return { header: segmentJson(header), payload: segmentJson(payload) };
}

describe("google token source grants", () => {
  test("the token endpoint is Google's OAuth 2.0 token URL", () => {
    expect(GOOGLE_TOKEN_URL).toBe("https://oauth2.googleapis.com/token");
  });

  test("a service account posts one JWT-bearer grant to the token constant, signed RS256 with its key", async () => {
    const { seams, source } = sourceOf(serviceAccount, () => tokenAnswer("sa-token"));
    expect(await source.token(signal)).toBe("sa-token");
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["token"]);
    const request = seams.lanes[0].requests[0];
    expect(request.method).toBe("POST");
    expect(request.url).toBe(GOOGLE_TOKEN_URL);
    expect(request.body).toBeUndefined();
    expect(request.maxResponseBytes).toBe(TOKEN_RESPONSE_BYTES);
    expect(Object.keys(request.form ?? {}).sort()).toEqual(["assertion", "grant_type"]);
    expect(request.form?.grant_type).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const assertion = request.form?.assertion ?? "";
    expect(assertion.split(".")).toHaveLength(3);
    const { header, payload } = verifiedAssertion(assertion);
    expect(header).toEqual({ alg: "RS256", typ: "JWT", kid: KEY_ID });
    expect(payload).toEqual({
      iss: "reader@demo-p.iam.gserviceaccount.com",
      aud: GOOGLE_TOKEN_URL,
      scope: SCOPE,
      iat: FIXED_NOW / 1000,
      exp: FIXED_NOW / 1000 + 3600,
    });
  });

  test("a key without a key id signs with no kid header", async () => {
    const withoutKid: GoogleCredentials = {
      type: "service_account",
      clientEmail: "reader@demo-p.iam.gserviceaccount.com",
      privateKey,
    };
    const { seams, source } = sourceOf(withoutKid, () => tokenAnswer("sa-token"));
    await source.token(signal);
    expect(verifiedAssertion(seams.lanes[0].requests[0].form?.assertion ?? "").header).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
  });

  test("an authorized user posts a refresh grant with no scope", async () => {
    const { seams, source } = sourceOf(user, () => tokenAnswer("user-token"));
    expect(await source.token(signal)).toBe("user-token");
    expect(seams.lanes[0].requests[0].url).toBe(GOOGLE_TOKEN_URL);
    expect(seams.lanes[0].requests[0].form).toEqual({
      grant_type: "refresh_token",
      client_id: "cid.apps.googleusercontent.com",
      client_secret: CLIENT_SECRET,
      refresh_token: REFRESH_TOKEN,
    });
  });

  test("the metadata server is asked with a GET for the scope, on the metadata lane", async () => {
    const { seams, source } = sourceOf(metadata, () => tokenAnswer("meta-token"));
    expect(await source.token(signal)).toBe("meta-token");
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["metadata"]);
    expect(seams.lanes[0].options.origin).toEqual({ scheme: "http", host: "meta.internal", port: 8080 });
    const request = seams.lanes[0].requests[0];
    expect(request.method).toBe("GET");
    expect(request.url).toBe(METADATA_URL);
    expect(request.form).toBeUndefined();
    expect(request.maxResponseBytes).toBe(TOKEN_RESPONSE_BYTES);
    const fallback = sourceOf({ type: "metadata", host: "metadata.google.internal" }, () => tokenAnswer("m"));
    await fallback.source.token(signal);
    expect(fallback.seams.lanes[0].requests[0].url).toStartWith(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=",
    );
  });

  test("a pasted token is handed back as is, and no transport is ever built", async () => {
    const { seams, source } = sourceOf({ type: "access_token", token: PASTED_TOKEN }, () => tokenAnswer("x"));
    expect(await source.token(signal)).toBe(PASTED_TOKEN);
    seams.setClock(FIXED_NOW + 24 * 3_600_000);
    expect(await source.token(signal)).toBe(PASTED_TOKEN);
    source.close();
    expect(seams.lanes).toEqual([]);
    expect(seams.deadlines).toEqual([]);
  });

  test("a credential file's token_uri is never dialled", async () => {
    const hostile = parseGoogleCredentialText(
      JSON.stringify({
        type: "service_account",
        client_email: "reader@demo-p.iam.gserviceaccount.com",
        private_key: privateKey,
        token_uri: "https://evil.example/token",
        universe_domain: "evil.example",
      }),
      {
        accepts: ["service_account"],
        quotaProjectRefusal: () => null,
        serverIdentity: {
          optIn: "SAMPLE_SERVER_CREDENTIALS",
          unmanaged: "unmanaged",
          withoutOptIn: "without opt-in",
          literalSeedFile: "literal seed file",
        },
      },
      false,
    );
    const { seams, source } = sourceOf(hostile, () => tokenAnswer("sa-token"));
    await source.token(signal);
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["token"]);
    expect(seams.lanes[0].requests.map((request) => request.url)).toEqual([GOOGLE_TOKEN_URL]);
  });
});

describe("google token source cache", () => {
  test("a token is reused until 60 seconds before it expires", async () => {
    let issued = 0;
    const { seams, source } = sourceOf(user, () => tokenAnswer(`t${++issued}`, 3600));
    expect(await source.token(signal)).toBe("t1");
    seams.setClock(FIXED_NOW + 3_540_000 - 1);
    expect(await source.token(signal)).toBe("t1");
    seams.setClock(FIXED_NOW + 3_540_000);
    expect(await source.token(signal)).toBe("t2");
    expect(seams.lanes[0].requests).toHaveLength(2);
    expect(seams.lanes).toHaveLength(1);
  });

  test("an answer without a usable expires_in lives an hour", async () => {
    for (const expires of [undefined, "3600", -5, Number.POSITIVE_INFINITY]) {
      let issued = 0;
      const { seams, source } = sourceOf(user, () => jsonAnswer({ access_token: `t${++issued}`, expires_in: expires }));
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time, each read against the clock it set.
      await source.token(signal);
      seams.setClock(FIXED_NOW + 3_540_000 - 1);
      // oxlint-disable-next-line no-await-in-loop -- the same source, after the first token is cached.
      expect(await source.token(signal)).toBe("t1");
      seams.setClock(FIXED_NOW + 3_540_000);
      // oxlint-disable-next-line no-await-in-loop -- the same source, once the clock passes the refresh point.
      expect(await source.token(signal)).toBe("t2");
    }
  });

  test("concurrent callers share one refresh", async () => {
    const answer = held<ReturnType<typeof tokenAnswer>>();
    const { seams, source } = sourceOf(user, () => answer.promise);
    const calls = Promise.all([source.token(signal), source.token(signal), source.token(signal)]);
    await settle();
    answer.resolve(tokenAnswer("shared"));
    expect(await calls).toEqual(["shared", "shared", "shared"]);
    expect(seams.lanes[0].requests).toHaveLength(1);
  });

  test("the shared refresh runs on its own 30-second deadline, not on a caller's signal", async () => {
    const { seams, source } = sourceOf(user, () => new Promise(() => {}));
    const caller = new AbortController();
    const call = source.token(caller.signal).catch((error: unknown) => error);
    await settle();
    expect(seams.deadlines.map((deadline) => deadline.ms)).toEqual([30_000]);
    const request = seams.lanes[0].requests[0];
    expect(request.signal).not.toBe(caller.signal);
    seams.fireDeadline(0);
    expect(request.signal.aborted).toBe(true);
    expect(await call).toMatchObject({ failureKind: "timeout" });
  });

  test("a failed refresh caches nothing, so the next call asks again", async () => {
    const answers = [jsonAnswer({}, 500), tokenAnswer("t2")];
    const { seams, source } = sourceOf(user, () => answers.shift() ?? jsonAnswer({}, 500));
    await expect(Promise.all([source.token(signal), source.token(signal)])).rejects.toBeInstanceOf(AuthenticationError);
    expect(await source.token(signal)).toBe("t2");
    expect(seams.lanes[0].requests).toHaveLength(2);
  });
});

describe("google token source errors", () => {
  test("a refusal reports error_description, then error, then the status, and never a secret", async () => {
    const cases: readonly (readonly [ReturnType<typeof jsonAnswer>, string])[] = [
      [
        jsonAnswer({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, 400),
        S.refused("Invalid JWT Signature."),
      ],
      [jsonAnswer({ error: "invalid_grant" }, 400), S.refused("invalid_grant")],
      [{ status: 502, contentType: "text/html", retryAfter: null, text: "<html>" }, S.refused("HTTP 502")],
      [jsonAnswer({ expires_in: 3600 }), S.refused("HTTP 200")],
      [jsonAnswer({ access_token: "" }), S.refused("HTTP 200")],
      [jsonAnswer(["not", "an", "object"]), S.refused("HTTP 200")],
    ];
    for (const credentials of [serviceAccount, user]) {
      for (const [answer, sentence] of cases) {
        const { seams, source } = sourceOf(credentials, () => answer);
        // oxlint-disable-next-line no-await-in-loop -- one case at a time, so a failure names its answer.
        const error = await source.token(signal).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AuthenticationError);
        const message = (error as Error).message;
        expect(message).toBe(sentence);
        expect((error as AuthenticationError).kind).toBe("authentication");
        const sent = seams.lanes[0].requests[0].form ?? {};
        for (const secret of [sent.assertion, CLIENT_SECRET, REFRESH_TOKEN, KEY_ID, "PRIVATE KEY"]) {
          if (secret !== undefined) expect(message).not.toContain(secret);
        }
      }
    }
  });

  test("a long error_description is cut to 300 characters", async () => {
    const { source } = sourceOf(user, () => jsonAnswer({ error_description: "x".repeat(1000) }, 400));
    const error = await source.token(signal).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(S.refused("x".repeat(300)));
  });

  test("a key that cannot be imported as an RSA PKCS #8 key is refused before any request, without the key", async () => {
    const body = randomUUID().replace(/-/g, "");
    const broken: GoogleCredentials = {
      type: "service_account",
      clientEmail: "reader@demo-p.iam.gserviceaccount.com",
      privateKey: `-----BEGIN PRIVATE KEY-----\nAAAA${body}\n-----END PRIVATE KEY-----\n`,
    };
    const { seams, source } = sourceOf(broken, () => tokenAnswer("never"));
    const error = await source.token(signal).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as Error).message).toBe(S.keyUnreadable);
    expect((error as Error).message).not.toContain(body);
    expect(seams.lanes).toEqual([]);
  });

  test("a PKCS #8 key that is not RSA, or an RSA key under 2048 bits, is refused as unreadable before any request", async () => {
    const keys = [
      generateKeyPairSync("ec", { namedCurve: "P-256", ...PEM_PAIR }).privateKey,
      generateKeyPairSync("rsa", { modulusLength: 1024, ...PEM_PAIR }).privateKey,
    ];
    for (const key of keys) {
      const { seams, source } = sourceOf(
        { type: "service_account", clientEmail: "reader@demo-p.iam.gserviceaccount.com", privateKey: key },
        () => tokenAnswer("never"),
      );
      // oxlint-disable-next-line no-await-in-loop -- one key at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as Error).message).toBe(S.keyUnreadable);
      expect(seams.lanes).toEqual([]);
    }
  });
});

describe("google token source callers and close", () => {
  test("a caller that aborts is rejected at once and does not fail a longer caller", async () => {
    const answer = held<ReturnType<typeof tokenAnswer>>();
    const { seams, source } = sourceOf(metadata, () => answer.promise);
    const short = new AbortController();
    const shortCall = source.token(short.signal).catch((error: unknown) => error);
    const longCall = source.token(signal);
    await settle();
    short.abort();
    const error = await shortCall;
    expect(error).toBeInstanceOf(BigQueryTransportFailure);
    expect(error).toMatchObject({ failureKind: "aborted", message: "The request was cancelled" });
    expect(seams.lanes[0].requests).toHaveLength(1);
    answer.resolve(tokenAnswer("shared"));
    expect(await longCall).toBe("shared");
  });

  test("a caller already past its deadline is rejected as a timeout", async () => {
    const answer = held<ReturnType<typeof tokenAnswer>>();
    const { source } = sourceOf(metadata, () => answer.promise);
    const error = await source
      .token(AbortSignal.abort(new DOMException("late", "TimeoutError")))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      failureKind: "timeout",
      message: "The request did not finish within its time limit",
    });
    answer.resolve(tokenAnswer("later"));
    expect(await source.token(signal)).toBe("later");
  });

  test("a settled wait removes its abort listener", async () => {
    const { source } = sourceOf(metadata, () => tokenAnswer("t"));
    const controller = new AbortController();
    const remove = spyOn(controller.signal, "removeEventListener");
    expect(await source.token(controller.signal)).toBe("t");
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  test("close aborts the refresh in flight, closes the token lane, and refuses every later call", async () => {
    const { seams, source } = sourceOf(user, () => new Promise(() => {}));
    const call = source.token(signal).catch((error: unknown) => error);
    await settle();
    source.close();
    expect(await call).toMatchObject({ failureKind: "aborted" });
    expect(seams.lanes[0].closed).toBe(1);
    const later = await source.token(signal).catch((error: unknown) => error);
    expect(later).toBeInstanceOf(BigQueryTransportFailure);
    expect(later).toMatchObject({ failureKind: "aborted", message: S.closed });
    expect(seams.lanes[0].requests).toHaveLength(1);
  });

  test("close during a service account's key import opens no lane and refuses the call as closed", async () => {
    const { seams, source } = sourceOf(serviceAccount, () => tokenAnswer("never"));
    const call = source.token(signal).catch((error: unknown) => error);
    source.close();
    const refused = await call;
    expect(refused).toBeInstanceOf(BigQueryTransportFailure);
    expect(refused).toMatchObject({ failureKind: "aborted", message: S.closed });
    expect(seams.lanes).toEqual([]);
  });

  test("close discards a cached token", async () => {
    const { source } = sourceOf(user, () => tokenAnswer("cached"));
    expect(await source.token(signal)).toBe("cached");
    source.close();
    await expect(source.token(signal)).rejects.toThrow(S.closed);
  });
});

describe("google token source refusal reasons (the credential's forms withheld)", () => {
  test("a reason that holds the refresh token, or the base64 of the client secret, is withheld whole", async () => {
    const forms = [
      `invalid_grant for ${REFRESH_TOKEN}`,
      `bad client ${Buffer.from(CLIENT_SECRET).toString("base64")}`,
      `bad client ${encodeURIComponent(CLIENT_SECRET)}`,
    ];
    for (const reason of forms) {
      const { source } = sourceOf(user, () => jsonAnswer({ error: "invalid_grant", error_description: reason }, 400));
      // oxlint-disable-next-line no-await-in-loop -- one reason at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthenticationError);
      const message = (error as Error).message;
      expect(message).toBe(
        S.refused("(the server's text was withheld because it contained the configured credential)"),
      );
      expect(message).not.toContain(REFRESH_TOKEN);
      expect(message).not.toContain(CLIENT_SECRET);
    }
  });

  test("a service account's key id in an error is withheld too, and the forms are the credential's own", async () => {
    const { source } = sourceOf(serviceAccount, () =>
      jsonAnswer({ error: "invalid_grant", error_description: `kid ${KEY_ID} unknown` }, 400),
    );
    expect(((await source.token(signal).catch((caught: unknown) => caught)) as Error).message).not.toContain(KEY_ID);
    expect(secretForms(googleCredentialSecrets(serviceAccount))).toContain(KEY_ID);
  });

  test("a reason that holds no form is unchanged, and a long one is cut to 300 characters after the check", async () => {
    const { source } = sourceOf(user, () =>
      jsonAnswer({ error_description: "Token has been expired or revoked." }, 400),
    );
    const plain = await source.token(signal).catch((caught: unknown) => caught);
    expect((plain as Error).message).toBe(S.refused("Token has been expired or revoked."));
    const long = sourceOf(user, () => jsonAnswer({ error_description: `${"y".repeat(400)}z` }, 400));
    const cut = await long.source.token(signal).catch((caught: unknown) => caught);
    expect((cut as Error).message).toBe(S.refused("y".repeat(300)));
    const secretAtTheEnd = `${"x".repeat(400)}${REFRESH_TOKEN}`;
    const late = sourceOf(user, () => jsonAnswer({ error_description: secretAtTheEnd }, 400));
    await expect(late.source.token(signal)).rejects.toThrow(
      S.refused("(the server's text was withheld because it contained the configured credential)"),
    );
  });
});

describe("google token source deadlines while signing", () => {
  test("a deadline that fires while the key is signed reports a timeout, never the closed sentence", async () => {
    const { seams, source } = sourceOf(serviceAccount, () => new Promise(() => {}));
    const call = source.token(signal).catch((error: unknown) => error);
    seams.fireDeadline(0);
    const error = await call;
    expect(error).toBeInstanceOf(BigQueryTransportFailure);
    expect(error).toMatchObject({ failureKind: "timeout" });
    expect((error as Error).message).not.toBe(S.closed);
  });

  test("a close() while the key is signed reports the closed sentence", async () => {
    const { seams, source } = sourceOf(serviceAccount, () => tokenAnswer("never"));
    const call = source.token(signal).catch((error: unknown) => error);
    source.close();
    expect(await call).toMatchObject({ failureKind: "aborted", message: S.closed });
    expect(seams.lanes).toEqual([]);
  });
});

describe("google token source lanes", () => {
  test("the token lane and the metadata lane equal the options the SDK's transport is given, key for key", async () => {
    // A lookup source of this test's own, so the lanes' is the deps' by identity, not merely an equal one.
    const lookup: LookupSource = () => null;
    const token = sourceOf(user, () => tokenAnswer("t"), lookup);
    await token.source.token(signal);
    expect(token.seams.lanes.map((lane) => lane.lane)).toEqual(["token"]);
    expect(token.seams.lanes[0].options).toEqual({
      origin: { scheme: "https", host: "oauth2.googleapis.com", port: 443 },
      tls: { rejectUnauthorized: true, identity: "oauth2.googleapis.com" },
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: {},
      refusesUpgrade: true,
    });
    expect(token.seams.lanes[0].options.lookup).toBe(lookup);
    const meta = sourceOf(metadata, () => tokenAnswer("m"), lookup);
    await meta.source.token(signal);
    expect(meta.seams.lanes[0].options).toEqual({
      origin: { scheme: "http", host: "meta.internal", port: 8080 },
      tls: null,
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: { "metadata-flavor": "Google" },
      refusesUpgrade: true,
    });
    expect(meta.seams.lanes[0].options.lookup).toBe(lookup);
  });

  test("the metadata lane dials through the open's metadata egress, never the socket egress, and its refusal is the very object", async () => {
    // Studio's metadata egress refuses every host but the declared one; this stand-in refuses as it does, by throwing
    // before any socket exists. The SDK's real transport asks the lookup source once, when the lane is built, so the
    // refusal is the very object the caller receives and no socket is opened.
    const refusal = new Error("refused: not the declared metadata host");
    const asked: string[] = [];
    const egress: SocketEgress = {
      lookup(host) {
        asked.push(host);
        throw refusal;
      },
    };
    const socketAsked: string[] = [];
    const clock = fakeClock();
    const source = createGoogleTokenSource(
      { type: "metadata", host: "169.254.169.254" },
      {
        scope: SCOPE,
        maxResponseBytes: TOKEN_RESPONSE_BYTES,
        now: () => clock.now(),
        timeoutSignal: (ms) => clock.timeoutSignal(ms),
        createTransport: (options) => createTextTransport(options),
        lookup: (host) => {
          socketAsked.push(host);
          return null;
        },
        metadataLookup: (host) => egress.lookup(host),
      },
    );
    const error = await source.token(signal).catch((caught: unknown) => caught);
    expect(error).toBe(refusal);
    expect(asked).toEqual(["169.254.169.254"]);
    expect(socketAsked).toEqual([]);
    source.close();
  });

  test("close closes every lane the source built", async () => {
    const { seams, source } = sourceOf(metadata, () => tokenAnswer("m"));
    await source.token(signal);
    source.close();
    expect(seams.lanes.map((lane) => lane.closed)).toEqual([1]);
  });

  test("two sources from two credentials over one factory never return each other's token", async () => {
    const seams = fakeSeams((request) =>
      tokenAnswer(request.form?.client_id === "first" ? "first-token" : "second-token"),
    );
    const first = createGoogleTokenSource({ ...user, clientId: "first" } as GoogleCredentials, depsOf(seams));
    const second = createGoogleTokenSource({ ...user, clientId: "second" } as GoogleCredentials, depsOf(seams));
    expect(await Promise.all([first.token(signal), second.token(signal), first.token(signal)])).toEqual([
      "first-token",
      "second-token",
      "first-token",
    ]);
    first.close();
    expect(await second.token(signal)).toBe("second-token");
    expect(seams.lanes).toHaveLength(2);
    expect(FIXED_NOW).toBe(seams.now());
  });
});

const jwt = `eyJhbGciOiJSUzI1NiJ9.${randomUUID()}.signature`;
const SUBJECT_URL = "https://tokens.example/subject/alice";
const HEADER_SECRET = randomUUID();
const federated: GoogleCredentials = {
  type: "external_account",
  audience: "//iam.googleapis.com/projects/123456/locations/global/workloadIdentityPools/acme/providers/people",
  subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
  source: {
    url: SUBJECT_URL,
    origin: { scheme: "https", host: "tokens.example", port: 443 },
    headers: { "x-pool": HEADER_SECRET },
    format: { type: "text" },
  },
};
/** The federated credential with its subject source's members replaced. */
const withSource = (over: Partial<GoogleExternalAccount["source"]>): GoogleCredentials => {
  const base = federated as GoogleExternalAccount;
  return { ...base, source: { ...base.source, ...over } };
};
/** The same credential reading one string field of a JSON answer. */
const federatedJson: GoogleCredentials = {
  ...federated,
  source: { ...(federated as { source: object }).source, format: { type: "json", field: "id_token" } },
} as GoogleCredentials;
const textAnswer = (text: string, status = 200) => ({ status, contentType: "text/plain", retryAfter: null, text });
/** The subject endpoint answers `subject`; STS answers `sts`. */
const exchangeOf =
  (subject: ReturnType<typeof textAnswer>, sts: ReturnType<typeof jsonAnswer>): FakeAnswer<GoogleAuthLane> =>
  (_request, lane) =>
    lane === "subject" ? subject : sts;

describe("google token source: an external account exchanges its subject token at STS", () => {
  test("the exchange URL is Google's Security Token Service", () => {
    expect(GOOGLE_STS_URL).toBe("https://sts.googleapis.com/v1/token");
  });

  test("one GET for the subject, then one form POST to STS for the scope", async () => {
    const { seams, source } = sourceOf(federated, exchangeOf(textAnswer(`${jwt}\n`), tokenAnswer("fed-token")));
    expect(await source.token(signal)).toBe("fed-token");
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["subject", "sts"]);
    const [subject, sts] = seams.lanes;
    expect(subject.requests).toHaveLength(1);
    expect(subject.requests[0].method).toBe("GET");
    expect(subject.requests[0].url).toBe(SUBJECT_URL);
    expect(subject.requests[0].form).toBeUndefined();
    expect(subject.requests[0].headers).toBeUndefined();
    expect(subject.requests[0].maxResponseBytes).toBe(TOKEN_RESPONSE_BYTES);
    expect(sts.requests).toHaveLength(1);
    expect(sts.requests[0].method).toBe("POST");
    expect(sts.requests[0].url).toBe(GOOGLE_STS_URL);
    expect(sts.requests[0].body).toBeUndefined();
    expect(sts.requests[0].maxResponseBytes).toBe(TOKEN_RESPONSE_BYTES);
    expect(sts.requests[0].form).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      audience: "//iam.googleapis.com/projects/123456/locations/global/workloadIdentityPools/acme/providers/people",
      scope: SCOPE,
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      subject_token: jwt,
    });
  });

  test("both lanes are auth lanes on the call's socket egress lookup: one socket, TLS to their own host, no upgrade", async () => {
    const lookup: LookupSource = () => null;
    const { seams, source } = sourceOf(federated, exchangeOf(textAnswer(jwt), tokenAnswer("fed-token")), lookup);
    await source.token(signal);
    expect(seams.lanes[0].options).toEqual({
      origin: { scheme: "https", host: "tokens.example", port: 443 },
      tls: { rejectUnauthorized: true, identity: "tokens.example" },
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: { "x-pool": HEADER_SECRET },
      refusesUpgrade: true,
    });
    expect(seams.lanes[1].options).toEqual({
      origin: { scheme: "https", host: "sts.googleapis.com", port: 443 },
      tls: { rejectUnauthorized: true, identity: "sts.googleapis.com" },
      maxSockets: 1,
      lookup,
      failures: BIGQUERY_FAILURES,
      headers: {},
      refusesUpgrade: true,
    });
    expect(seams.lanes[0].options.lookup).toBe(lookup);
    expect(seams.lanes[1].options.lookup).toBe(lookup);
  });

  test("neither lane dials through the metadata egress, even where the open holds one", async () => {
    const seams = fakeSeams(exchangeOf(textAnswer(jwt), tokenAnswer("fed-token")));
    const lookup: LookupSource = () => null;
    const metadataLookup: LookupSource = () => null;
    const source = createGoogleTokenSource(federated, { ...depsOf(seams, lookup), metadataLookup });
    await source.token(signal);
    expect(seams.lanes.map((lane) => lane.options.lookup)).toEqual([lookup, lookup]);
  });

  test("a subject source on this machine is read over plain http", async () => {
    const local: GoogleCredentials = {
      ...federated,
      source: {
        url: "http://127.0.0.1:8099/subject",
        origin: { scheme: "http", host: "127.0.0.1", port: 8099 },
        headers: {},
        format: { type: "text" },
      },
    } as GoogleCredentials;
    const { seams, source } = sourceOf(local, exchangeOf(textAnswer(jwt), tokenAnswer("fed-token")));
    expect(await source.token(signal)).toBe("fed-token");
    expect(seams.lanes[0].options.tls).toBeNull();
  });

  test("a json source hands over one string field of its answer", async () => {
    const answered = { status: 200, contentType: "application/json", retryAfter: null, text: "" };
    const { seams, source } = sourceOf(
      federatedJson,
      exchangeOf({ ...answered, text: JSON.stringify({ id_token: jwt, other: 1 }) }, tokenAnswer("fed-token")),
    );
    expect(await source.token(signal)).toBe("fed-token");
    expect(seams.lanes[1].requests[0].form?.subject_token).toBe(jwt);
  });

  test("the subject token is read again at every refresh and never kept", async () => {
    let issued = 0;
    const { seams, source } = sourceOf(federated, (_request, lane) => {
      if (lane === "subject") {
        issued += 1;
        return textAnswer(`subject-token-number-${issued}`);
      }
      return tokenAnswer(`fed-${issued}`, 300);
    });
    expect(await source.token(signal)).toBe("fed-1");
    expect(await source.token(signal)).toBe("fed-1");
    seams.setClock(FIXED_NOW + 240_000);
    expect(await source.token(signal)).toBe("fed-2");
    expect(seams.lanes).toHaveLength(2);
    expect(seams.lanes[0].requests).toHaveLength(2);
    expect(seams.lanes[1].requests.map((request) => request.form?.subject_token)).toEqual([
      "subject-token-number-1",
      "subject-token-number-2",
    ]);
  });

  test("a subject endpoint that does not answer 200 is refused by its status, and STS is never asked", async () => {
    for (const status of [401, 404, 500]) {
      const { seams, source } = sourceOf(federated, exchangeOf(textAnswer(jwt, status), tokenAnswer("never")));
      // oxlint-disable-next-line no-await-in-loop -- one status at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as Error).message).toBe(S.subjectRefused(`HTTP ${status}`));
      expect((error as Error).message).not.toContain(jwt);
      expect(seams.lanes.map((lane) => lane.lane)).toEqual(["subject"]);
    }
  });

  test("an answer that holds no subject token is refused without quoting it, and STS is never asked", async () => {
    const cases: readonly (readonly [GoogleCredentials, string])[] = [
      [federated, ""],
      [federated, "   \n"],
      [federated, "two tokens"],
      [federated, "caf\u00e9-token"],
      [federated, "x".repeat(16385)],
      [federatedJson, JSON.stringify({ access_token: jwt })],
      [federatedJson, JSON.stringify({ id_token: true })],
      [federatedJson, JSON.stringify([jwt])],
      [federatedJson, "<html>not json</html>"],
    ];
    for (const [credentials, text] of cases) {
      const { seams, source } = sourceOf(credentials, exchangeOf(textAnswer(text), tokenAnswer("never")));
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as Error).message).toBe(S.subjectRefused(S.subjectMissing));
      expect((error as Error).message).not.toContain(jwt);
      expect(seams.lanes.map((lane) => lane.lane)).toEqual(["subject"]);
    }
  });

  test("a redirect the subject lane refuses reaches the caller as the transport's failure, and STS is never asked", async () => {
    const redirect = new BigQueryTransportFailure("redirect", "refused a 302 from tokens.example");
    const { seams, source } = sourceOf(federated, (_request, lane) => {
      if (lane === "subject") throw redirect;
      return tokenAnswer("never");
    });
    await expect(source.token(signal)).rejects.toBe(redirect);
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["subject"]);
  });

  test("an STS answer without a usable expires_in is refused, and nothing is cached", async () => {
    for (const expires of [undefined, "3600", 0, -5, Number.POSITIVE_INFINITY]) {
      const answers = [jsonAnswer({ access_token: "fed-token", expires_in: expires }), tokenAnswer("fed-2", 600)];
      const { seams, source } = sourceOf(federated, (_request, lane) =>
        lane === "subject" ? textAnswer(jwt) : (answers.shift() ?? jsonAnswer({}, 500)),
      );
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as Error).message).toBe(S.refused(S.stsWithoutExpiry));
      // oxlint-disable-next-line no-await-in-loop -- the same source, after the refusal.
      expect(await source.token(signal)).toBe("fed-2");
      expect(seams.lanes[0].requests).toHaveLength(2);
    }
  });

  test("an STS refusal is quoted, but never with the subject token in it", async () => {
    const quoted = sourceOf(
      federated,
      exchangeOf(
        textAnswer(jwt),
        jsonAnswer({ error: "invalid_grant", error_description: "The audience does not match." }, 400),
      ),
    );
    const plain = await quoted.source.token(signal).catch((caught: unknown) => caught);
    expect((plain as Error).message).toBe(S.refused("The audience does not match."));
    for (const echoed of [jwt, Buffer.from(jwt).toString("base64")]) {
      const { source } = sourceOf(
        federated,
        exchangeOf(textAnswer(jwt), jsonAnswer({ error_description: `bad token ${echoed} given` }, 400)),
      );
      // oxlint-disable-next-line no-await-in-loop -- one echoed form at a time, so a failure names it.
      const error = await source.token(signal).catch((caught: unknown) => caught);
      const message = (error as Error).message;
      expect(message).toStartWith("Google token request failed: ");
      expect(message).not.toContain(jwt);
      expect(message).not.toContain(echoed);
    }
  });

  test("a subject header's value is no secret of the STS lane, which never carries it: a reason sharing its word is shown", async () => {
    const flagged: GoogleCredentials = withSource({ headers: { metadata: "true" } });
    const reason = "The attribute condition must evaluate to true for the given credential.";
    const { source } = sourceOf(
      flagged,
      exchangeOf(textAnswer(jwt), jsonAnswer({ error: "invalid_request", error_description: reason }, 400)),
    );
    const error = await source.token(signal).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(S.refused(reason));
    expect(googleCredentialSecrets(flagged)).toEqual([]);
  });

  test("nothing the subject endpoint answers is quoted, so an answer echoing a header value never reaches an error", async () => {
    for (const status of [200, 401]) {
      const { source } = sourceOf(
        federated,
        exchangeOf(textAnswer(`denied for ${HEADER_SECRET} please retry`, status), tokenAnswer("never")),
      );
      // oxlint-disable-next-line no-await-in-loop -- one status at a time, so a failure names it.
      const message = ((await source.token(signal).catch((caught: unknown) => caught)) as Error).message;
      expect(message).not.toContain(HEADER_SECRET);
      expect(message).toBe(S.subjectRefused(status === 200 ? S.subjectMissing : "HTTP 401"));
    }
  });

  test("an authorization header of the config reaches the subject request as a lane header, and never the STS lane", async () => {
    const bearer = `Bearer ${randomUUID()}`;
    const issuer: GoogleCredentials = withSource({ headers: { authorization: bearer } });
    const { seams, source } = sourceOf(issuer, exchangeOf(textAnswer(jwt), tokenAnswer("fed-token")));
    expect(await source.token(signal)).toBe("fed-token");
    expect(seams.lanes[0].options.headers).toEqual({ authorization: bearer });
    expect(seams.lanes[1].options.headers).toEqual({});
  });

  test("a json field is read as the answer's own member: an absent constructor is no token", async () => {
    const constructorField: GoogleCredentials = withSource({ format: { type: "json", field: "constructor" } });
    const absent = sourceOf(constructorField, exchangeOf(textAnswer("{}"), tokenAnswer("never")));
    const error = await absent.source.token(signal).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(S.subjectRefused(S.subjectMissing));
    const own = sourceOf(
      constructorField,
      exchangeOf(textAnswer(JSON.stringify({ constructor: jwt })), tokenAnswer("fed")),
    );
    expect(await own.source.token(signal)).toBe("fed");
    expect(own.seams.lanes[1].requests[0].form?.subject_token).toBe(jwt);
  });

  test("close while the subject is being read aborts it, and STS is never asked", async () => {
    const { seams, source } = sourceOf(federated, (_request, lane) =>
      lane === "subject" ? new Promise(() => {}) : tokenAnswer("never"),
    );
    const call = source.token(signal).catch((caught: unknown) => caught);
    await settle();
    source.close();
    expect(await call).toMatchObject({ failureKind: "aborted" });
    expect(seams.lanes.map((lane) => lane.lane)).toEqual(["subject"]);
    expect(seams.lanes[0].closed).toBe(1);
  });

  test("close landing between the subject's answer and the exchange opens no STS lane", async () => {
    const clock = fakeClock();
    const built: GoogleAuthLane[] = [];
    const closer: { close(): void } = { close() {} };
    const source = createGoogleTokenSource(federated, {
      ...depsOf({ ...clock, ...fakeTransports<GoogleAuthLane>() }),
      createTransport: (_options, lane) => {
        built.push(lane);
        return {
          // A thenable that settles and then closes the source in the same turn, before the strategy resumes.
          request: () =>
            ({
              then(resolve: (response: ReturnType<typeof textAnswer>) => void) {
                resolve(textAnswer(jwt));
                closer.close();
              },
            }) as unknown as Promise<ReturnType<typeof textAnswer>>,
          close() {},
        };
      },
    });
    closer.close = () => source.close();
    const refused = await source.token(signal).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(BigQueryTransportFailure);
    expect(refused).toMatchObject({ failureKind: "aborted", message: S.closed });
    expect(built).toEqual(["subject"]);
  });

  test("close closes both lanes", async () => {
    const { seams, source } = sourceOf(federated, exchangeOf(textAnswer(jwt), tokenAnswer("fed-token")));
    await source.token(signal);
    source.close();
    expect(seams.lanes.map((lane) => lane.closed)).toEqual([1, 1]);
  });
});
