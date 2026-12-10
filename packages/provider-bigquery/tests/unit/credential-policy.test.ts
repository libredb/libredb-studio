/**
 * BigQuery's credential policy over the package's Google sign-in: its pins (the kinds it accepts, its opt-in, its three
 * sentences, its project id rule, its token deps and their production transport factory), the credential a connection
 * resolves to, read through a fake IO, the real IO it reads, and the environment of one open, read only through the
 * call's declared reader.
 *
 * Studio's legacy tests (tests/unit/db/bigquery/credential-policy.test.ts at 99045ca7a), their titles kept but where the
 * port differs: a refusal and the rules carry no provider label, the open's policy flags stand for Studio's record and
 * its literal-mode marker, the token deps take the call's egress lookup and the SDK's createTextTransport, the real IO
 * reads the open's environment snapshot in place of process.env, and the package has no logger, so "nothing is logged"
 * reads the console. Every key body, secret and token is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { envReader, UndeclaredEnvironmentError } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import { createTextTransport, type LookupSource } from "@libredb/provider-sdk/net";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  BIGQUERY_CREDENTIAL_RULES,
  BIGQUERY_CREDENTIAL_SENTENCES as S,
  BIGQUERY_ENV_NAMES,
  BIGQUERY_SCOPE,
  bigQueryCredentialIo,
  bigQueryEnvironment,
  bigQueryTokenSourceDeps,
  projectIdRefusal,
  resolveBigQueryCredential,
} from "../../src/credential-policy";
import { DatabaseConfigError } from "../../src/errors";
import { GOOGLE_EXTERNAL_ACCOUNT_SENTENCES as X, GOOGLE_STS_URL } from "../../src/external-account";
import { acceptedKindSentences, GOOGLE_CREDENTIAL_SENTENCES as G } from "../../src/google-credentials";
import { type FakeIoOptions, fakeIo } from "../helpers/auth-fakes";

/** The environment names the manifest declares in runtime.env, as Studio's host builds the call's reader over them. */
const DECLARED = (manifestJson as unknown as ProviderManifest).runtime.env;

const OPT_IN = { BIGQUERY_SERVER_CREDENTIALS: "true" };
const K = acceptedKindSentences(["service_account", "authorized_user", "access_token"]);
/** A key's PEM shape around a body generated at run time: the parser reads the markers, never the body. */
const PEM = `-----BEGIN PRIVATE KEY-----\n${randomBytes(24).toString("base64")}\n-----END PRIVATE KEY-----\n`;
const key = { type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM };
const KEY = JSON.stringify(key);
const CLIENT_SECRET = crypto.randomUUID();
const REFRESH_TOKEN = `1//${crypto.randomUUID()}`;
const user = { type: "authorized_user", client_id: "id", client_secret: CLIENT_SECRET, refresh_token: REFRESH_TOKEN };
const TOKEN = `ya29.${crypto.randomUUID()}`;
const WELL_KNOWN = "/home/studio/.config/gcloud/application_default_credentials.json";

/** What a connection resolves to, its IO faked. */
const resolve = (password: string | undefined, managed: boolean, io: FakeIoOptions = {}) =>
  resolveBigQueryCredential({ password, managed, literalSeedFile: false }, fakeIo(io));
/** The server's own identity: an empty password on a managed connection, the opt-in set. */
const server = (io: FakeIoOptions = {}) => resolve("", true, { ...io, env: { ...OPT_IN, ...io.env } });

function refusal(run: () => unknown): DatabaseConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseConfigError) return error;
    throw error;
  }
  throw new Error("expected a DatabaseConfigError");
}

describe("bigquery credential policy pins", () => {
  test("the three server-identity sentences, byte for byte", () => {
    expect(S.browserEmpty).toBe(
      "BigQuery needs a service-account key or an access token in the password field: the server's own credentials are used only for operator-seeded connections",
    );
    expect(S.seedWithoutOptIn).toBe(
      "BigQuery needs a service-account key in the password field. To use the server's own credentials (ADC or Workload Identity) instead, set BIGQUERY_SERVER_CREDENTIALS=true on the server.",
    );
    expect(S.literalSeedFile).toBe(
      "BigQuery needs a service-account key or an access token in the password field: the server's own credentials are not used for a connection read from a seed file in literal mode (SEED_LITERAL_VALUES)",
    );
  });

  test("the rules accept exactly the four kinds and gate the server's identity on BigQuery's opt-in", () => {
    expect(BIGQUERY_CREDENTIAL_RULES.accepts).toEqual([
      "service_account",
      "authorized_user",
      "external_account",
      "access_token",
    ]);
    expect(BIGQUERY_CREDENTIAL_RULES.quotaProjectRefusal).toBe(projectIdRefusal);
    expect(BIGQUERY_CREDENTIAL_RULES.serverIdentity).toEqual({
      optIn: "BIGQUERY_SERVER_CREDENTIALS",
      unmanaged: S.browserEmpty,
      withoutOptIn: S.seedWithoutOptIn,
      literalSeedFile: S.literalSeedFile,
    });
  });

  test("the token deps carry BigQuery's scope and the call's egress lookup, and createTextTransport itself in production", async () => {
    const lookup: LookupSource = () => null;
    const metadataLookup: LookupSource = () => null;
    const deps = bigQueryTokenSourceDeps(lookup, metadataLookup);
    expect(deps.lookup).toBe(lookup);
    expect(deps.metadataLookup).toBe(metadataLookup);
    expect(BIGQUERY_SCOPE).toBe("https://www.googleapis.com/auth/bigquery");
    expect(deps.scope).toBe(BIGQUERY_SCOPE);
    expect(deps.maxResponseBytes).toBe(64 * 1024);
    expect(deps.createTransport).toBe(createTextTransport);
    const before = Date.now();
    expect(deps.now()).toBeGreaterThanOrEqual(before);
    const signal = deps.timeoutSignal(60_000);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    // The shared refresh's deadline: a signal that never fires would leave a hung refresh joined until close().
    const short = deps.timeoutSignal(1);
    await new Promise((resolve) => short.addEventListener("abort", resolve, { once: true }));
    expect(short.reason).toBeInstanceOf(DOMException);
    expect((short.reason as DOMException).name).toBe("TimeoutError");
  });

  test("the project id rule: a letter first, then letters, digits, colons, dots or hyphens", () => {
    for (const id of ["my-proj-123", "example.com:my-proj", "a"]) expect(projectIdRefusal(id)).toBeNull();
    for (const id of ["..", ".", "a/b", "", "1abc", "a b", "a?b", `a${"b".repeat(201)}`]) {
      expect(projectIdRefusal(id)).toBe("a letter, then at most 200 letters, digits, colons, dots or hyphens");
    }
  });
});

describe("bigquery resolveBigQueryCredential", () => {
  test("a pasted key wins and needs no opt-in, on a browser-sent connection too", () => {
    expect(resolve(KEY, false)).toEqual({ type: "service_account", clientEmail: key.client_email, privateKey: PEM });
  });

  test("a pasted access token is taken as is, with or without a Bearer prefix, and needs no opt-in", () => {
    expect(resolve(TOKEN, false)).toEqual({ type: "access_token", token: TOKEN });
    expect(resolve(`Bearer ${TOKEN}`, false)).toEqual({ type: "access_token", token: TOKEN });
    expect(resolve(`  ${TOKEN}\n`, false)).toEqual({ type: "access_token", token: TOKEN });
  });

  test("an empty password on a connection that is not operator-seeded is refused, the opt-in notwithstanding", () => {
    const error = refusal(() => resolve(" ", false, { env: OPT_IN }));
    expect(error.message).toBe(S.browserEmpty);
  });

  test("an empty password on an operator seed without the opt-in is refused, and no file is read", () => {
    const io = fakeIo({ env: { BIGQUERY_SERVER_CREDENTIALS: "1" } });
    const error = refusal(() =>
      resolveBigQueryCredential({ password: undefined, managed: true, literalSeedFile: false }, io),
    );
    expect(error.message).toBe(S.seedWithoutOptIn);
    expect(io.fileReads).toEqual([]);
  });

  test("an empty password on a seed-file row read in literal mode is refused with its own sentence, the opt-in notwithstanding, and no file is read", () => {
    const io = fakeIo({ env: OPT_IN, files: { [WELL_KNOWN]: KEY } });
    const error = refusal(() => resolveBigQueryCredential({ password: "", managed: true, literalSeedFile: true }, io));
    expect(error.message).toBe(S.literalSeedFile);
    expect(io.envReads).toEqual([]);
    expect(io.fileReads).toEqual([]);
  });

  test("a pasted key on a seed-file row read in literal mode is used as written", () => {
    expect(resolveBigQueryCredential({ password: KEY, managed: true, literalSeedFile: true }, fakeIo())).toEqual({
      type: "service_account",
      clientEmail: key.client_email,
      privateKey: PEM,
    });
  });

  test("GOOGLE_APPLICATION_CREDENTIALS is read when opted in", () => {
    const io = { env: { GOOGLE_APPLICATION_CREDENTIALS: "/etc/sa.json" }, files: { "/etc/sa.json": KEY } };
    expect(server(io).type).toBe("service_account");
  });

  test("a named file that cannot be read is an error that names no path, and nothing is logged", () => {
    const spies = (["log", "info", "warn", "error"] as const).map((method) => spyOn(console, method));
    try {
      const error = refusal(() => server({ env: { GOOGLE_APPLICATION_CREDENTIALS: "/nope/sa.json" } }));
      expect(error.message).toBe(G.namedFileUnreadable);
      expect(error.message).not.toContain("/nope");
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("no file at all falls back to the metadata server", () => {
    expect(server({ env: { GCE_METADATA_HOST: "169.254.169.254:8080" } })).toEqual({
      type: "metadata",
      host: "169.254.169.254:8080",
    });
    expect(server()).toEqual({ type: "metadata", host: "metadata.google.internal" });
  });
});

describe("bigquery credentials: the changes of the move to the shared Google auth", () => {
  test("1: parse refusals use the shared sentences", () => {
    expect(refusal(() => resolve("{nope", false)).message).toBe(K.notJson);
    expect(refusal(() => resolve("not a token", false)).message).toBe(K.notACredential);
    expect(refusal(() => resolve("short", false)).message).toBe(K.notACredential);
    expect(refusal(() => resolve(JSON.stringify({ type: "aws_credentials" }), false)).message).toBe(
      K.unsupportedType("aws_credentials"),
    );
    expect(refusal(() => resolve(JSON.stringify({ client_email: "x" }), false)).message).toBe(K.noType);
  });

  test("2: empty fields are refused", () => {
    expect(refusal(() => resolve(JSON.stringify({ ...key, client_email: "" }), false)).message).toBe(
      G.serviceAccountFields,
    );
    expect(refusal(() => resolve(JSON.stringify({ ...user, refresh_token: "" }), false)).message).toBe(
      G.authorizedUserFields,
    );
  });

  test("3: a PKCS #1 key is refused at parse", () => {
    const pkcs1 = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\n";
    expect(refusal(() => resolve(JSON.stringify({ ...key, private_key: pkcs1 }), false)).message).toBe(
      G.privateKeyShape,
    );
  });

  test("4: private_key_id is kept for the assertion's kid", () => {
    expect(resolve(JSON.stringify({ ...key, private_key_id: "kid-1" }), false)).toMatchObject({
      privateKeyId: "kid-1",
    });
  });

  test("5: quota_project_id is checked with BigQuery's project rule and kept", () => {
    expect(resolve(JSON.stringify({ ...user, quota_project_id: "example.com:quota-1" }), false)).toEqual({
      type: "authorized_user",
      clientId: "id",
      clientSecret: CLIENT_SECRET,
      refreshToken: REFRESH_TOKEN,
      quotaProjectId: "example.com:quota-1",
    });
    expect(refusal(() => resolve(JSON.stringify({ ...user, quota_project_id: "1 bad" }), false)).message).toBe(
      G.quotaProject("a letter, then at most 200 letters, digits, colons, dots or hyphens"),
    );
  });

  test("6: a raw line feed inside a JSON string, as in a terminal-wrapped key, is removed before parsing", () => {
    const wrapped = KEY.replace("sa@p.iam", "sa@p\n.iam").replace("MIIEvQIB", "MIIE\r\nvQIB");
    expect(resolve(wrapped, false)).toMatchObject({ type: "service_account", clientEmail: key.client_email });
  });

  test("7: an ADC file holding a bare token is refused, and leading whitespace is trimmed", () => {
    const named = (text: string) =>
      server({ env: { GOOGLE_APPLICATION_CREDENTIALS: "/etc/adc" }, files: { "/etc/adc": text } });
    expect(refusal(() => named(TOKEN)).message).toBe(G.fileNotJson);
    expect(named(`\n  ${KEY}\n`).type).toBe("service_account");
  });

  test("8: a blank GOOGLE_APPLICATION_CREDENTIALS and a blank HOME count as unset", () => {
    expect(
      server({ env: { GOOGLE_APPLICATION_CREDENTIALS: "  ", HOME: " " }, files: { [WELL_KNOWN]: KEY } }).type,
    ).toBe("service_account");
  });

  test("9: a well-known file that exists and cannot be read is refused, while an absent one moves on", () => {
    expect(refusal(() => server({ fileErrors: { [WELL_KNOWN]: "EACCES" } })).message).toBe(G.wellKnownUnreadable);
    expect(server({ fileErrors: { [WELL_KNOWN]: "ENOENT" } }).type).toBe("metadata");
  });

  test("10: on Windows the well-known file is read under %APPDATA%", () => {
    const io = fakeIo({
      env: { ...OPT_IN, APPDATA: "C:\\Users\\s\\AppData\\Roaming" },
      platform: "win32",
      files: { "C:\\Users\\s\\AppData\\Roaming\\gcloud\\application_default_credentials.json": KEY },
    });
    expect(resolveBigQueryCredential({ password: "", managed: true, literalSeedFile: false }, io).type).toBe(
      "service_account",
    );
  });

  test("11: GCE_METADATA_HOST is validated: [::1]:8080 is kept, a scheme is refused", () => {
    expect(server({ env: { GCE_METADATA_HOST: "[::1]:8080" } })).toEqual({ type: "metadata", host: "[::1]:8080" });
    expect(refusal(() => server({ env: { GCE_METADATA_HOST: "http://x" } })).message).toBe(G.metadataHost);
  });

  test("13: a long or markup type is not echoed", () => {
    for (const type of ["<script>alert(1)</script>", `a${"b".repeat(80)}`]) {
      const error = refusal(() => resolve(JSON.stringify({ type }), false));
      expect(error.message).toBe(K.unknownType);
      expect(error.message).not.toContain(type);
    }
  });
});

describe("bigquery external-account credentials (workload identity federation)", () => {
  const AUDIENCE = "//iam.googleapis.com/projects/123456/locations/global/workloadIdentityPools/acme/providers/people";
  const config = JSON.stringify({
    type: "external_account",
    audience: AUDIENCE,
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: GOOGLE_STS_URL,
    credential_source: { url: "https://tokens.example/subject/alice" },
  });

  test("the paste sentences still name the three pasted kinds only", () => {
    const sentences = acceptedKindSentences(BIGQUERY_CREDENTIAL_RULES.accepts);
    expect({ ...sentences, unsupportedType: sentences.unsupportedType("x") }).toEqual({
      ...K,
      unsupportedType: K.unsupportedType("x"),
    });
  });

  test("a server-written connection resolves to it with no opt-in, and nothing of the server is read", () => {
    const io = fakeIo({ env: {} });
    expect(resolveBigQueryCredential({ password: config, managed: true, literalSeedFile: false }, io)).toEqual({
      type: "external_account",
      audience: AUDIENCE,
      subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      source: {
        url: "https://tokens.example/subject/alice",
        origin: { scheme: "https", host: "tokens.example", port: 443 },
        headers: {},
        format: { type: "text" },
      },
    });
    expect(io.envReads).toEqual([]);
    expect(io.fileReads).toEqual([]);
  });

  test("a connection a browser sent and a seed-file row read in literal mode are refused, opt-in or not", () => {
    for (const env of [{}, OPT_IN]) {
      const io = fakeIo({ env });
      for (const policy of [
        { managed: false, literalSeedFile: false },
        { managed: true, literalSeedFile: true },
      ]) {
        const error = refusal(() => resolveBigQueryCredential({ password: config, ...policy }, io));
        expect(error.message).toBe(X.serverWrittenOnly);
        expect(error.kind).toBe("config");
      }
      expect(io.envReads).toEqual([]);
      expect(io.fileReads).toEqual([]);
    }
  });

  test("a field that would change what is sent is refused, not ignored", () => {
    const impersonating = JSON.stringify({
      ...JSON.parse(config),
      service_account_impersonation_url:
        "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/x:generateAccessToken",
    });
    expect(refusal(() => resolve(impersonating, true)).message).toBe(
      X.unreadField("service_account_impersonation_url"),
    );
  });
});

describe("bigquery real credential IO", () => {
  test("reads the open's environment snapshot, UTF-8 files, the home directory and the platform", () => {
    const env = Object.freeze({ HOME: "/home/studio" });
    const io = bigQueryCredentialIo(env);
    expect(io.env).toBe(env);
    expect(io.homeDir()).toBe(homedir());
    expect(io.platform).toBe(process.platform);
    const file = join(mkdtempSync(join(tmpdir(), "bq-")), "sa.json");
    writeFileSync(file, KEY);
    expect(io.readFile(file)).toBe(KEY);
    expect(() => io.readFile(join(file, "missing"))).toThrow();
  });

  test("is the IO of one open, its environment read at each open", () => {
    let emulator = "127.0.0.1:9050";
    const reader = envReader(DECLARED, (name) => (name === "BIGQUERY_EMULATOR_HOST" ? emulator : undefined));
    expect(bigQueryEnvironment(reader)).toEqual({ BIGQUERY_EMULATOR_HOST: "127.0.0.1:9050" });
    emulator = "127.0.0.1:9060";
    expect(bigQueryEnvironment(reader)).toEqual({ BIGQUERY_EMULATOR_HOST: "127.0.0.1:9060" });
    expect(
      resolveBigQueryCredential(
        { password: TOKEN, managed: false, literalSeedFile: false },
        bigQueryCredentialIo(bigQueryEnvironment(reader)),
      ),
    ).toEqual({ type: "access_token", token: TOKEN });
  });
});

describe("bigquery environment", () => {
  test("the names it reads are exactly the six the manifest declares in runtime.env", () => {
    expect([...BIGQUERY_ENV_NAMES].sort()).toEqual((DECLARED ?? []).map((declared) => declared.name).sort());
  });

  test("the policy reads the environment only through the call's declared reader", () => {
    const read: string[] = [];
    const reader = envReader(DECLARED, (name) => {
      read.push(name);
      return name === "BIGQUERY_SERVER_CREDENTIALS" ? "true" : undefined;
    });
    const snapshot = bigQueryEnvironment(reader);
    expect(snapshot).toEqual({ BIGQUERY_SERVER_CREDENTIALS: "true" });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(read.sort()).toEqual([...BIGQUERY_ENV_NAMES].sort());

    // A reader whose manifest does not declare one of the names refuses it by name, and the host's function is never
    // called for it.
    const undeclared: string[] = [];
    const short = envReader(
      (DECLARED ?? []).filter((declared) => declared.name !== "GCE_METADATA_HOST"),
      (name) => {
        undeclared.push(name);
        return undefined;
      },
    );
    let thrown: unknown;
    try {
      bigQueryEnvironment(short);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UndeclaredEnvironmentError);
    expect((thrown as UndeclaredEnvironmentError).variable).toBe("GCE_METADATA_HOST");
    expect(undeclared).not.toContain("GCE_METADATA_HOST");
  });
});
