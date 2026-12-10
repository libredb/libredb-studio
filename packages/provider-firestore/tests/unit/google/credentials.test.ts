/**
 * Google credentials with no Google SDK, as Firestore takes them: the pasted text and its sentences, the
 * server-identity gate and the ADC chain behind it, the secrets each kind holds and the quota-project header. Neutral
 * gate sentences and quota rule: Firestore's own are its credential policy's.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  GOOGLE_ADC_ENV_NAMES,
  GOOGLE_CREDENTIAL_SENTENCES as S,
  GOOGLE_KIND_SENTENCES as K,
  type GoogleCredentialRules,
  type GoogleCredentials,
  googleCredentialSecrets,
  parseGoogleCredentialText,
  parseMetadataHost,
  quotaProjectHeaders,
  resolveGoogleCredential,
} from "../../../src/google/credentials";
import { DatabaseConfigError } from "../../../src/kinds";
import manifest from "../../../libredb-provider.json" with { type: "json" };
import { accessToken, type FakeIo, type FakeIoOptions, fakeIo, rsaKeyPair } from "../../helpers/google-fakes";

const QUOTA_RULE = "6 to 30 lowercase letters, digits or hyphens";
const OPT_IN = "SAMPLE_SERVER_CREDENTIALS";
const rules: GoogleCredentialRules = {
  quotaProjectRefusal: (id) => (/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id) ? null : QUOTA_RULE),
  serverIdentity: {
    optIn: OPT_IN,
    unmanaged: "Paste a credential: the server's own identity is for managed connections",
    withoutOptIn: `Set ${OPT_IN}=true to let this connection use the server's own identity`,
    literalSeedFile: "Paste a credential: the server's own identity is not used for a seed file read in literal mode",
  },
};

/** The text a user pastes, under the neutral rules. */
const parseCredentialText = (text: string, given: GoogleCredentialRules) => parseGoogleCredentialText(text, given);

/** The open policy of an operator seed the server side wrote. */
const SERVER_WRITTEN = Object.freeze({ managed: true, literalSeedFile: false });

/** An IO whose environment carries the opt-in, so an empty credential on a managed connection reaches ADC. */
function fakeSeams(options: FakeIoOptions = {}): FakeIo {
  return fakeIo({ ...options, env: { [OPT_IN]: "true", ...options.env } });
}

/** The server's own identity, the one way there is to it: an empty text on a server-written connection. */
const readServerIdentity = (io: FakeIo, given: GoogleCredentialRules) =>
  resolveGoogleCredential("", SERVER_WRITTEN, given, io);

const PEM = rsaKeyPair().privateKey;
/** The key's first base64 line, which no refusal may repeat. */
const PEM_BODY = PEM.split("\n")[1];
const KEY_ID = randomUUID();
const CLIENT_SECRET = randomUUID();
const REFRESH_TOKEN = `1//${randomUUID()}`;
const SECRETS = [PEM_BODY, KEY_ID, CLIENT_SECRET, REFRESH_TOKEN];

const serviceAccount = {
  type: "service_account",
  project_id: "demo-p",
  private_key_id: KEY_ID,
  private_key: PEM,
  client_email: "reader@demo-p.iam.gserviceaccount.com",
  client_id: "100000000000000000001",
  auth_uri: "https://evil.example/auth",
  token_uri: "https://evil.example/token",
  auth_provider_x509_cert_url: "https://evil.example/certs",
  client_x509_cert_url: "https://evil.example/x509",
  universe_domain: "evil.example",
};
const expectedServiceAccount = {
  type: "service_account",
  clientEmail: "reader@demo-p.iam.gserviceaccount.com",
  privateKey: PEM,
  privateKeyId: KEY_ID,
} as const;
const authorizedUser = {
  type: "authorized_user",
  client_id: "cid.apps.googleusercontent.com",
  client_secret: CLIENT_SECRET,
  refresh_token: REFRESH_TOKEN,
  account: "",
  universe_domain: "googleapis.com",
};
const expectedAuthorizedUser = {
  type: "authorized_user",
  clientId: "cid.apps.googleusercontent.com",
  clientSecret: CLIENT_SECRET,
  refreshToken: REFRESH_TOKEN,
} as const;
const externalAccount = {
  type: "external_account",
  audience: "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/q",
  subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
  token_url: "https://evil.example/sts",
  credential_source: { url: "http://evil.example/token", headers: { Metadata: "True" } },
};
const TOKEN = accessToken();
const WELL_KNOWN = "/home/studio/.config/gcloud/application_default_credentials.json";

function refusal(run: () => unknown): DatabaseConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseConfigError) return error;
    throw error;
  }
  throw new Error("expected a DatabaseConfigError");
}

/** The text cut into lines of `width` characters, as a terminal wraps a long paste. */
function wrap(text: string, width: number): string {
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += width) lines.push(text.slice(at, at + width));
  return lines.join("\n");
}

describe("parseGoogleCredentialText accepts", () => {
  test("a service-account key, keeping only what it signs with and dropping every URL field", () => {
    const parsed = parseCredentialText(JSON.stringify(serviceAccount), rules);
    expect(parsed).toEqual(expectedServiceAccount);
    expect(JSON.stringify(parsed)).not.toContain("evil.example");
  });

  test("the key pretty-printed, with CRLF line ends, terminal-wrapped, stripped of line feeds, or padded", () => {
    const pretty = JSON.stringify(serviceAccount, null, 2);
    const shapes = [
      pretty,
      pretty.replace(/\n/g, "\r\n"),
      wrap(JSON.stringify(serviceAccount), 64),
      wrap(pretty, 61).replace(/\n/g, "\r\n"),
      pretty.replace(/\n/g, ""),
      `\n  ${pretty}\n\n`,
    ];
    for (const shape of shapes) expect(parseCredentialText(shape, rules)).toEqual(expectedServiceAccount);
  });

  test("a key without private_key_id leaves privateKeyId out", () => {
    const rest = { ...serviceAccount, private_key_id: undefined };
    const expected = {
      type: "service_account",
      clientEmail: expectedServiceAccount.clientEmail,
      privateKey: PEM,
    } as const;
    expect(parseCredentialText(JSON.stringify(rest), rules)).toEqual(expected);
  });

  test("an authorized-user JSON, with and without a quota project that passes the rule", () => {
    expect(parseCredentialText(JSON.stringify(authorizedUser), rules)).toEqual(expectedAuthorizedUser);
    const withQuota = { ...authorizedUser, quota_project_id: "demo-quota-1" };
    expect(parseCredentialText(JSON.stringify(withQuota, null, 2), rules)).toEqual({
      ...expectedAuthorizedUser,
      quotaProjectId: "demo-quota-1",
    });
  });

  test("an access token, bare, padded or after Bearer in any case", () => {
    for (const text of [TOKEN, `Bearer ${TOKEN}`, `bearer   ${TOKEN}`, `  ${TOKEN}\n`, `Bearer\n${TOKEN}`]) {
      expect(parseCredentialText(text, rules)).toEqual({ type: "access_token", token: TOKEN });
    }
  });
});

describe("parseGoogleCredentialText refuses", () => {
  const noKey = { ...serviceAccount, private_key: undefined };
  const noRefresh = { ...authorizedUser, refresh_token: undefined };
  const cases: readonly (readonly [string, string, string])[] = [
    ["an empty text", "", K.notACredential],
    ["a word", "hello", K.notACredential],
    ["a token with spaces inside", "ya29.abc def ghi jkl mno pqr", K.notACredential],
    ["a JSON array", "[1,2,3]", K.notACredential],
    ["broken JSON", '{"type": "service_account", "private_key": "not-a-key', K.notJson],
    ["JSON with no type", JSON.stringify({ client_email: "a@b.c" }), K.noType],
    ["JSON with a numeric type", JSON.stringify({ type: 7 }), K.noType],
    ["an external_account file", JSON.stringify(externalAccount), K.unsupportedType("external_account")],
    [
      "an impersonated_service_account file",
      JSON.stringify({
        type: "impersonated_service_account",
        service_account_impersonation_url: "https://evil.example",
      }),
      K.unsupportedType("impersonated_service_account"),
    ],
    [
      "an external_account_authorized_user file",
      JSON.stringify({ type: "external_account_authorized_user", token_url: "https://evil.example" }),
      K.unsupportedType("external_account_authorized_user"),
    ],
    ["an unknown type", JSON.stringify({ type: "gdch_service_account" }), K.unsupportedType("gdch_service_account")],
    ["a type that is not a name", JSON.stringify({ type: "<img src=x onerror=alert(1)>" }), K.unknownType],
    ["a key without private_key", JSON.stringify(noKey), S.serviceAccountFields],
    [
      "a key with an empty client_email",
      JSON.stringify({ ...serviceAccount, client_email: "" }),
      S.serviceAccountFields,
    ],
    [
      "a PKCS #1 key",
      JSON.stringify({ ...serviceAccount, private_key: PEM.replace(/PRIVATE KEY/g, "RSA PRIVATE KEY") }),
      S.privateKeyShape,
    ],
    ["a user file without refresh_token", JSON.stringify(noRefresh), S.authorizedUserFields],
    [
      "a user file whose quota project fails the rule",
      JSON.stringify({ ...authorizedUser, quota_project_id: "Bad Quota" }),
      S.quotaProject(QUOTA_RULE),
    ],
    [
      "a user file whose quota project is not a string",
      JSON.stringify({ ...authorizedUser, quota_project_id: 42 }),
      S.quotaProject("it is not a string"),
    ],
  ];

  for (const [label, text, sentence] of cases) {
    test(`${label}, with its own sentence and no secret in it`, () => {
      const error = refusal(() => parseCredentialText(text, rules));
      expect(error.message).toBe(sentence);
      expect(error.kind).toBe("config");
      for (const secret of SECRETS) expect(error.message).not.toContain(secret);
      expect(error.message).not.toContain("evil.example");
    });
  }
});

describe("the server identity, in ADC order", () => {
  test("GOOGLE_APPLICATION_CREDENTIALS names the file read first", () => {
    const io = fakeSeams({
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/srv/key.json" },
      files: { "/srv/key.json": JSON.stringify(serviceAccount, null, 2), [WELL_KNOWN]: JSON.stringify(authorizedUser) },
    });
    expect(readServerIdentity(io, rules)).toEqual(expectedServiceAccount);
    expect(io.fileReads).toEqual(["/srv/key.json"]);
  });

  test("a named file that cannot be read is an error, never the metadata server", () => {
    const io = fakeSeams({ env: { GOOGLE_APPLICATION_CREDENTIALS: "/srv/missing.json", GCE_METADATA_HOST: "meta" } });
    expect(refusal(() => readServerIdentity(io, rules)).message).toBe(S.namedFileUnreadable);
    expect(io.fileReads).toEqual(["/srv/missing.json"]);
  });

  test("a named file holding an ADC user JSON or an external_account JSON is read or refused as pasted", () => {
    const user = fakeSeams({
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/srv/adc.json" },
      files: { "/srv/adc.json": JSON.stringify({ ...authorizedUser, quota_project_id: "demo-quota-1" }, null, 2) },
    });
    expect(readServerIdentity(user, rules)).toEqual({ ...expectedAuthorizedUser, quotaProjectId: "demo-quota-1" });
    const external = fakeSeams({
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/srv/wif.json" },
      files: { "/srv/wif.json": JSON.stringify(externalAccount) },
    });
    expect(refusal(() => readServerIdentity(external, rules)).message).toBe(K.unsupportedType("external_account"));
  });

  test("a credentials file that is not a JSON object is refused", () => {
    const io = fakeSeams({
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/srv/token.txt" },
      files: { "/srv/token.txt": TOKEN },
    });
    expect(refusal(() => readServerIdentity(io, rules)).message).toBe(S.fileNotJson);
  });

  test("without the variable, gcloud's well-known file under the home directory, HOME first", () => {
    const io = fakeSeams({ files: { [WELL_KNOWN]: JSON.stringify(authorizedUser) } });
    expect(readServerIdentity(io, rules)).toEqual(expectedAuthorizedUser);
    expect(io.fileReads).toEqual([WELL_KNOWN]);
    const home = fakeSeams({ env: { HOME: "/home/ana" } });
    readServerIdentity(home, rules);
    expect(home.fileReads).toEqual(["/home/ana/.config/gcloud/application_default_credentials.json"]);
  });

  test("on Windows, the well-known file under %APPDATA%", () => {
    const path = "C:\\Users\\ana\\AppData\\Roaming\\gcloud\\application_default_credentials.json";
    const io = fakeSeams({
      platform: "win32",
      env: { APPDATA: "C:\\Users\\ana\\AppData\\Roaming" },
      files: { [path]: JSON.stringify(authorizedUser) },
    });
    expect(readServerIdentity(io, rules)).toEqual(expectedAuthorizedUser);
    expect(io.fileReads).toEqual([path]);
  });

  test("on Windows without APPDATA, no file is read and the metadata server answers", () => {
    const io = fakeSeams({ platform: "win32" });
    expect(readServerIdentity(io, rules)).toEqual({ type: "metadata", host: "metadata.google.internal" });
    expect(io.fileReads).toEqual([]);
  });

  test("an absent well-known file falls through to the metadata server, GCE_METADATA_HOST first", () => {
    expect(readServerIdentity(fakeSeams(), rules)).toEqual({ type: "metadata", host: "metadata.google.internal" });
    const notADirectory = fakeSeams({
      fileErrors: { [WELL_KNOWN]: "ENOTDIR" },
      env: { GCE_METADATA_HOST: " 169.254.169.254:8080 " },
    });
    expect(readServerIdentity(notADirectory, rules)).toEqual({ type: "metadata", host: "169.254.169.254:8080" });
  });

  test("a well-known file that exists but cannot be read is an error", () => {
    const io = fakeSeams({ fileErrors: { [WELL_KNOWN]: "EACCES" } });
    expect(refusal(() => readServerIdentity(io, rules)).message).toBe(S.wellKnownUnreadable);
  });

  test("a GCE_METADATA_HOST that is not a host and optional port is refused before any token request", () => {
    const io = fakeSeams({ env: { GCE_METADATA_HOST: "http://evil.example" } });
    expect(refusal(() => readServerIdentity(io, rules)).message).toBe(S.metadataHost);
  });
});

describe("parseMetadataHost", () => {
  test("a name, an address and a bracketed IPv6 address, with or without a port", () => {
    expect(parseMetadataHost("metadata.google.internal")).toEqual({
      scheme: "http",
      host: "metadata.google.internal",
      port: 80,
    });
    expect(parseMetadataHost("169.254.169.254:8080")).toEqual({ scheme: "http", host: "169.254.169.254", port: 8080 });
    expect(parseMetadataHost("[fd00:ec2::254]:80")).toEqual({ scheme: "http", host: "[fd00:ec2::254]", port: 80 });
  });

  test("anything else is refused", () => {
    for (const value of [
      "",
      "http://meta",
      "meta/path",
      "meta:0",
      "meta:70000",
      "user@meta",
      "fd00::1",
      "[zz]:80",
      "meta:80a",
    ]) {
      expect(refusal(() => parseMetadataHost(value)).message).toBe(S.metadataHost);
    }
  });
});

describe("the kind sentences", () => {
  test("the sentences word Firestore's three kinds in the fixed order", () => {
    const accepted = "paste a service-account key JSON, an authorized-user JSON or an access token";
    expect(K.notACredential).toBe(
      `The credential is neither a service-account key JSON, an authorized-user JSON nor an access token: ${accepted}`,
    );
    expect(K.notJson).toBe(`The credential starts like JSON but is not valid JSON: ${accepted}`);
    expect(K.noType).toBe(`The credential JSON has no type: ${accepted}`);
    expect(K.unknownType).toBe(`The credential JSON's type is not one Studio recognises: ${accepted}`);
    expect(K.unsupportedType("external_account")).toBe(
      `Credentials of type "external_account" are not supported: ${accepted}`,
    );
  });
});

describe("resolveGoogleCredential", () => {
  test("a non-blank pasted text wins, with no opt-in and on a browser-sent connection, and reads nothing", () => {
    for (const policy of [
      { managed: false, literalSeedFile: false },
      { managed: true, literalSeedFile: false },
    ]) {
      const io = fakeIo();
      expect(resolveGoogleCredential(` ${TOKEN} `, policy, rules, io)).toEqual({
        type: "access_token",
        token: TOKEN,
      });
      expect(io.envReads).toEqual([]);
      expect(io.fileReads).toEqual([]);
    }
  });

  test("a blank text on a connection that is not managed is refused with the rules' sentence", () => {
    for (const text of ["", "   ", undefined]) {
      const io = fakeSeams();
      const error = refusal(() => resolveGoogleCredential(text, { managed: false, literalSeedFile: false }, rules, io));
      expect(error.message).toBe(rules.serverIdentity.unmanaged);
      expect(error.kind).toBe("config");
      expect(io.fileReads).toEqual([]);
    }
  });

  test("a managed connection without the opt-in exactly true is refused, and no file is read", () => {
    for (const value of [undefined, "TRUE", "1", " true"]) {
      const io = fakeIo({ env: value === undefined ? {} : { [OPT_IN]: value } });
      const error = refusal(() => resolveGoogleCredential("", SERVER_WRITTEN, rules, io));
      expect(error.message).toBe(rules.serverIdentity.withoutOptIn);
      expect(io.fileReads).toEqual([]);
    }
  });

  test("a blank text on a seed-file row read in literal mode is refused with the rules' sentence, and nothing is read", () => {
    const io = fakeIo({ env: { [OPT_IN]: "true" } });
    const error = refusal(() => resolveGoogleCredential("", { managed: true, literalSeedFile: true }, rules, io));
    expect(error.message).toBe(rules.serverIdentity.literalSeedFile);
    expect(io.envReads).toEqual([]);
    expect(io.fileReads).toEqual([]);
  });

  test("a pasted credential on a seed-file row read in literal mode is parsed as on any other row", () => {
    const io = fakeIo();
    expect(resolveGoogleCredential(` ${TOKEN} `, { managed: true, literalSeedFile: true }, rules, io)).toEqual({
      type: "access_token",
      token: TOKEN,
    });
    expect(io.envReads).toEqual([]);
  });

  test("with the gate passed, the ADC chain reads no variable but the opt-in and the listed names", () => {
    expect(GOOGLE_ADC_ENV_NAMES).toEqual(["GOOGLE_APPLICATION_CREDENTIALS", "GCE_METADATA_HOST", "APPDATA", "HOME"]);
    expect(Object.isFrozen(GOOGLE_ADC_ENV_NAMES)).toBe(true);
    const io = fakeSeams({
      env: { PATH: "/usr/bin", JWT_SECRET: "hostile", GOOGLE_CLOUD_PROJECT: "x", CLOUDSDK_CONFIG: "/x" },
    });
    expect(resolveGoogleCredential("", SERVER_WRITTEN, rules, io)).toEqual({
      type: "metadata",
      host: "metadata.google.internal",
    });
    for (const name of io.envReads) expect([OPT_IN, ...GOOGLE_ADC_ENV_NAMES]).toContain(name);
  });

  test("every variable the ADC chain reads is one the manifest declares, so the call's reader never refuses it", () => {
    const declared = manifest.runtime.env.map((variable) => variable.name);
    for (const name of GOOGLE_ADC_ENV_NAMES) expect(declared).toContain(name);
  });
});

describe("googleCredentialSecrets", () => {
  test("each kind's secrets, in a fixed order", () => {
    expect(googleCredentialSecrets({ type: "access_token", token: TOKEN })).toEqual([TOKEN]);
    expect(googleCredentialSecrets(expectedServiceAccount)).toEqual([PEM, KEY_ID]);
    expect(
      googleCredentialSecrets({
        type: "service_account",
        clientEmail: expectedServiceAccount.clientEmail,
        privateKey: PEM,
      }),
    ).toEqual([PEM]);
    expect(googleCredentialSecrets(expectedAuthorizedUser)).toEqual([CLIENT_SECRET, REFRESH_TOKEN]);
    expect(googleCredentialSecrets({ type: "metadata", host: "metadata.google.internal" })).toEqual([]);
  });
});

describe("quotaProjectHeaders", () => {
  test("x-goog-user-project for an authorized user with a quota project, and nothing for any other credential", () => {
    const withQuota: GoogleCredentials = { ...expectedAuthorizedUser, quotaProjectId: "demo-quota-1" };
    expect(quotaProjectHeaders(withQuota)).toEqual({ "x-goog-user-project": "demo-quota-1" });
    for (const credentials of [
      expectedAuthorizedUser,
      expectedServiceAccount,
      { type: "access_token", token: TOKEN },
      { type: "metadata", host: "metadata.google.internal" },
    ] as const) {
      expect(quotaProjectHeaders(credentials)).toEqual({});
    }
  });
});
