/**
 * The one core scrub of a provider's text: the calling connection's secret-class values and every form `secretForms`
 * derives from them; a text holding any of them is withheld whole.
 *
 * Every credential here is generated at run time, so no source line holds one.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { SOURCE_CHARACTER_LIMIT, sourceBoundTruncationReason } from "@libredb/provider-sdk/calls";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  connectPhase,
  CutValueRefusal,
  ExecutionProfileError,
  OffsetUnsupportedError,
  QueryError,
  ReadAllowanceExceededError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioByteBudgetRefusal,
  StudioObjectModelRefusal,
  StudioOffsetRefusal,
  StudioProfileRefusal,
  StudioRowBudgetRefusal,
  StudioTimeBudgetRefusal,
  StudioTimeoutRefusal,
  ProviderTextWithheldError,
  TimeBudgetRefusal,
  TimeoutError,
} from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { logger } from "@/lib/logger";
import {
  engineAuthor,
  errorRecord,
  isStudioRefusal,
  PROVIDER_TEXT_WITHHELD,
  PACKAGE_SENTENCE_WITHHELD,
  providerSentence,
  type ProviderWords,
  type ProviderTextScrub,
  providerTextScrub,
  readObjectEditOutcome,
  readObjectEditPlan,
  readObjectEditRefusal,
  recordedProviderCode,
  scrubKeyScanPage,
  scrubKindCounts,
  scrubMaintenancePreview,
  scrubMaintenanceResult,
  scrubMonitoringData,
  scrubObjectDetail,
  scrubProviderText,
  scrubProviderWarnings,
  scrubSourceDocument,
  secretFreeLength,
  withheldErrorMessage,
  withheldProviderError,
  withholdProviderError,
  withScrubbedWarnings,
} from "@/lib/db/operations/provider-text";
import { holdsSecretForm, secretForms } from "@/lib/db/utils/server-text";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest } from "../../../helpers/package-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingSingleEnginePackages, singleEngineConnection } from "../../../helpers/single-engine-fields";
import { CONNECTION_FIELDS, SSH_TUNNEL_FIELDS, SSL_FIELDS, type FieldClass } from "@/lib/storage/secret-fields";
import type {
  KeyScanPage,
  KindCount,
  MaintenancePreview,
  MaintenanceResult,
  MonitoringData,
  ObjectDetail,
  ObjectEditOutcome,
  ObjectEditPlan,
  ObjectEditRefusal,
  ObjectSourceDocument,
  ObjectSourcePart,
} from "@/lib/db/types";
import type { DatabaseConnection, QueryResult } from "@/lib/types";

const generated = () => `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;

function connectionWith(fields: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: "c1",
    name: "Prod",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    createdAt: new Date(0),
    ...fields,
  } as DatabaseConnection;
}

/** Every path the classification maps call secret, read off the maps, so a field classified tomorrow is covered. */
function secretPaths(): string[] {
  const of = (map: Record<string, FieldClass>, prefix: string) =>
    Object.keys(map)
      .filter((key) => map[key] === "secret")
      .map((key) => `${prefix}${key}`);
  return [...of(CONNECTION_FIELDS, ""), ...of(SSL_FIELDS, "ssl."), ...of(SSH_TUNNEL_FIELDS, "sshTunnel.")];
}

function connectionWithPath(path: string, value: string): DatabaseConnection {
  const [head, key] = path.split(".");
  if (key === undefined) return connectionWith({ [head]: value } as Partial<DatabaseConnection>);
  return connectionWith({ [head]: { [key]: value } } as Partial<DatabaseConnection>);
}

const base64url = (value: string) => Buffer.from(value, "utf8").toString("base64url");
/** Built from random JSON, so the value is shaped as a JWT and no source line holds one. */
const generatedJwt = () =>
  [
    base64url(JSON.stringify({ alg: crypto.randomUUID() })),
    base64url(JSON.stringify({ sub: crypto.randomUUID() })),
    base64url(crypto.randomUUID()),
  ].join(".");

/** The secret paths a provider receives: every one but the tunnel's, which `providerConnection` strips. */
const providerPaths = () => secretPaths().filter((path) => !path.startsWith("sshTunnel."));
const tunnelPaths = () => secretPaths().filter((path) => path.startsWith("sshTunnel."));

describe("control 3.43: providerTextScrub", () => {
  test.each(providerPaths().flatMap((path) => (["profiled", "any"] as const).map((reach) => [path, reach] as const)))(
    "withholds a text holding the value of any secret-class field a provider receives: %s (%s)",
    (path, reach) => {
      const value = generated();
      const scrub = providerTextScrub(connectionWithPath(path, value), reach);
      expect(scrubProviderText(scrub, `rejected ${value} by the server`)).toBe(PROVIDER_TEXT_WITHHELD);
    },
  );

  test.each(tunnelPaths().flatMap((path) => (["profiled", "any"] as const).map((reach) => [path, reach] as const)))(
    "leaves out a tunnel secret, which no provider receives: %s (%s)",
    (path, reach) => {
      const value = generated();
      const scrub = providerTextScrub(connectionWithPath(path, value), reach);
      expect(scrub.forms).toEqual([]);
      expect(scrubProviderText(scrub, `echoed ${value}`)).toBe(`echoed ${value}`);
    },
  );

  test("a profiled scrub leaves out the connection's own password where an agent password replaces it", () => {
    const own = generated();
    const agent = generated();
    const connection = connectionWith({ password: own, agentUser: "agent", agentPassword: agent });
    const profiled = providerTextScrub(connection, "profiled");
    expect(scrubProviderText(profiled, `echoed ${own}`)).toBe(`echoed ${own}`);
    expect(scrubProviderText(profiled, `echoed ${agent}`)).toBe(PROVIDER_TEXT_WITHHELD);
    const any = providerTextScrub(connection, "any");
    expect(scrubProviderText(any, `echoed ${own}`)).toBe(PROVIDER_TEXT_WITHHELD);
    expect(scrubProviderText(any, `echoed ${agent}`)).toBe(PROVIDER_TEXT_WITHHELD);
  });

  test("a profiled scrub keeps the connection's own password where no agent password replaces it", () => {
    const own = generated();
    const scrub = providerTextScrub(connectionWith({ password: own, agentUser: "agent" }), "profiled");
    expect(scrubProviderText(scrub, `echoed ${own}`)).toBe(PROVIDER_TEXT_WITHHELD);
  });

  const password = generated();
  const token = generatedJwt();
  test.each([
    ["the value itself", password],
    ["its base64 without padding", Buffer.from(password, "utf8").toString("base64").replace(/=+$/, "")],
    ["its padded base64", Buffer.from(password, "utf8").toString("base64")],
    ["its URI-encoded form", encodeURIComponent(password)],
  ])("withholds each form secretForms derives from a value, padded base64 included: %s", (_label, form) => {
    const scrub = providerTextScrub(connectionWith({ password }), "profiled");
    expect(scrubProviderText(scrub, `header ${form}.`)).toBe(PROVIDER_TEXT_WITHHELD);
  });

  test.each<[string, (value: string) => string]>([
    ["at a Basic offset", (value) => `Authorization: Basic ${Buffer.from(`user:${value}`, "utf8").toString("base64")}`],
    ["JSON-escaped", (value) => JSON.stringify(JSON.stringify(`rejected ${value}`))],
    ["with control characters between its characters", (value) => `rejected ${value.split("").join("\u0000")}`],
  ])("withholds a provider text holding the credential %s", (_label, spell) => {
    const value = `${generated()}"\\`;
    const scrub = providerTextScrub(connectionWith({ password: value }), "profiled");
    expect(scrubProviderText(scrub, spell(value))).toBe(PROVIDER_TEXT_WITHHELD);
    const error = new QueryError("failed", "postgres", undefined, undefined, spell(value));
    expect(withholdProviderError(scrub, error)).toBeInstanceOf(ProviderTextWithheldError);
  });

  test("withholds each segment of a JWT-shaped value", () => {
    const scrub = providerTextScrub(connectionWith({ password: token }), "profiled");
    for (const segment of token.split(".")) {
      expect(scrubProviderText(scrub, `bad segment ${segment}`)).toBe(PROVIDER_TEXT_WITHHELD);
    }
  });

  test("says by name that a text was withheld and echoes none of it", () => {
    const scrub = providerTextScrub(connectionWith({ password }), "profiled");
    const withheld = scrubProviderText(scrub, `rejected ${password}`);
    expect(withheld).toBe(PROVIDER_TEXT_WITHHELD);
    expect(withheld).toContain("withheld");
    expect(withheld).toContain("credential");
    for (const form of secretForms([password])) expect(withheld).not.toContain(form);
  });

  test("returns a text holding no form unchanged", () => {
    const scrub = providerTextScrub(connectionWith({ password }), "profiled");
    const raw = 'relation "orders" does not exist';
    expect(scrubProviderText(scrub, raw)).toBe(raw);
  });

  test("adds no form for an empty secret", () => {
    const scrub = providerTextScrub(connectionWith({ password: "" }), "any");
    expect(scrub.forms).toEqual([]);
    expect(scrubProviderText(scrub, "any text")).toBe("any text");
  });

  // Elasticsearch's API key pair (#3309), its engine served by its package as boot admits it: a text holding either
  // half is withheld, whichever classification map stores the pair as secret.
  test("withholds a provider text holding either half of an Elasticsearch connection's API key pair", () => {
    installServerCatalog(servingSingleEnginePackages());
    try {
      const connection = singleEngineConnection("elasticsearch") as unknown as DatabaseConnection &
        Record<"apiKeyId" | "apiKeySecret", string>;
      for (const reach of ["profiled", "any"] as const) {
        const scrub = providerTextScrub(connection, reach);
        for (const half of [connection.apiKeyId, connection.apiKeySecret]) {
          expect({ reach, text: scrubProviderText(scrub, `rejected ${half}`) }).toEqual({
            reach,
            text: PROVIDER_TEXT_WITHHELD,
          });
        }
      }
    } finally {
      forgetServerCatalog();
    }
  });

  test("names the connection's type", () => {
    expect(providerTextScrub(connectionWith({ type: "mysql" }), "any").type).toBe("mysql");
  });

  test("matches case-sensitively", () => {
    const value = `Upper${crypto.randomUUID()}`;
    const scrub = providerTextScrub(connectionWith({ password: value }), "profiled");
    expect(scrubProviderText(scrub, `rejected ${value.toLowerCase()}`)).toBe(`rejected ${value.toLowerCase()}`);
  });
});

/** The fixed hint each withheld sentence ends with: what the person changes when the credential is an ordinary word. */
const HINT =
  "A password that is also a word of the text, such as the user name, causes this too: choose one used nowhere else";

describe("control 3.43: the withheld sentences", () => {
  test("say what was withheld and end with the fixed hint", () => {
    expect(PROVIDER_TEXT_WITHHELD).toBe(
      `(Studio withheld this text because it contained a credential of this connection. ${HINT})`,
    );
    // An agent's reason is cut at 200 code points, so the sentence fits whole, its hint included.
    expect([...PROVIDER_TEXT_WITHHELD].length).toBeLessThanOrEqual(200);
    expect(withheldErrorMessage("ConnectionError")).toBe(
      `(Studio withheld the text of this ConnectionError because it contained a credential of this connection. ${HINT})`,
    );
  });

  // A credential that is also a word of the text is withheld whole like any other, never masked in place: a mask
  // leaves the rest of the text, which shows the secret where it is a word the server writes anyway, and the copies
  // a mask cannot find (another case, a truncated or doubled or hex or form-encoded or split copy) beside the mark.
  const strong = () => `S3${crypto.randomUUID().slice(0, 8)}Pass!`;
  const cases: [string, () => { secret: string; text: string; replaced?: string }][] = [
    [
      "a password equal to the user name",
      () => ({ secret: "postgres", text: 'password authentication failed for user "postgres"' }),
    ],
    ["the password password", () => ({ secret: "password", text: 'password authentication failed for user "app"' })],
    ["a password inside a word", () => ({ secret: "auth", text: 'password authentication failed for user "app"' })],
    // The class name holds the base64 form "E" of the password "a", so the sentence names no class.
    [
      "a one-character password",
      () => ({ secret: "a", text: 'password authentication failed for user "app"', replaced: "error" }),
    ],
    ["a two-character password", () => ({ secret: "en", text: 'password authentication failed for user "app"' })],
    ["a password equal to the database name", () => ({ secret: "orders", text: 'database "orders" does not exist' })],
    [
      "a copy in another case",
      () => {
        const secret = strong();
        return { secret, text: `bad login ${secret} (normalized: ${secret.toLowerCase()})` };
      },
    ],
    [
      "a truncated copy",
      () => {
        const secret = strong();
        return { secret, text: `dsn=u:${secret}@h; parsed token "${secret.slice(0, 7)}..."` };
      },
    ],
    [
      "a copy with its quote doubled",
      () => {
        const secret = `it's${crypto.randomUUID().slice(0, 6)}`;
        return { secret, text: `login ${secret} failed near '${secret.replaceAll("'", "''")}'` };
      },
    ],
    [
      "a hex copy",
      () => {
        const secret = strong();
        return { secret, text: `auth ${secret} raw=${Buffer.from(secret, "utf8").toString("hex")}` };
      },
    ],
    [
      "a form-encoded copy",
      () => {
        const secret = `a b&c=${crypto.randomUUID().slice(0, 4)}!9`;
        return {
          secret,
          text: `pw ${encodeURIComponent(secret)} body=${new URLSearchParams({ pw: secret }).toString()}`,
        };
      },
    ],
    [
      "a copy split by a line feed",
      () => {
        const secret = strong();
        return { secret, text: `got ${secret}\nwire: ${secret.slice(0, 6)}\n${secret.slice(6)}` };
      },
    ],
    ["overlapping copies", () => ({ secret: "abab9", text: "value abab9ab9 rejected" })],
    ["longer overlapping copies", () => ({ secret: "xY7!xY7!q", text: "value xY7!xY7!xY7!q rejected" })],
    [
      "a word of a server's template",
      () => ({ secret: "pg_hba.conf", text: 'no pg_hba.conf entry for host "10.0.0.1"' }),
    ],
    [
      "a token of a server's version",
      () => ({ secret: "x86_64-pc-linux-gnu", text: "PostgreSQL 16.2 on x86_64-pc-linux-gnu" }),
    ],
    [
      "an echoed connection string",
      () => {
        const secret = strong();
        return { secret, text: `could not parse "postgres://app:${secret}@db:5432/x"` };
      },
    ],
    [
      "an echoed JSON body",
      () => {
        const secret = strong();
        return { secret, text: JSON.stringify({ password: secret, error: "denied" }) };
      },
    ],
    [
      "a doubled quote in a longer password",
      () => ({ secret: "it's9Xq7", text: "login it's9Xq7 failed near 'it''s9Xq7'" }),
    ],
  ];

  test.each(cases)("withhold a text holding %s whole, as a text and as an error", (_label, make) => {
    const { secret, text, replaced = "ConnectionError" } = make();
    const scrub = providerTextScrub(connectionWith({ password: secret }), "any");
    expect(scrubProviderText(scrub, text)).toBe(PROVIDER_TEXT_WITHHELD);
    const withheld = withheldProviderError(scrub, new ConnectionError(text, "postgres"));
    expect(withheld?.message).toBe(withheldErrorMessage(replaced));
    expect(withheld?.message).not.toContain("***");
  });

  // The hint holds ordinary words, so a password such as "password" occurs in a withheld sentence itself. A second
  // pass over an error core withheld keeps it, class name included; a text is read only as text, so the error's
  // sentence read as a text is withheld again and loses its class name, and nothing of the credential is shown.
  describe("a second pass", () => {
    const scrub = providerTextScrub(connectionWith({ password: "password" }), "any");
    const first = () => {
      const withheld = withheldProviderError(scrub, new ConnectionError('password "password" refused', "postgres"));
      if (withheld === null) throw new Error("the first pass withheld nothing");
      return withheld;
    };

    test("keeps an already withheld error and its class name", () => {
      const withheld = first();
      expect(withheld.message).toBe(withheldErrorMessage("ConnectionError"));
      expect(withheldProviderError(scrub, withheld)).toBeNull();
      expect(withholdProviderError(scrub, withholdProviderError(scrub, withheld))).toBe(withheld);
    });

    test("reads a withheld sentence as a text only: the error's sentence is withheld again, the fixed one stays", () => {
      expect(scrubProviderText(scrub, first().message)).toBe(PROVIDER_TEXT_WITHHELD);
      expect(scrubProviderText(scrub, PROVIDER_TEXT_WITHHELD)).toBe(PROVIDER_TEXT_WITHHELD);
    });

    test("withholds again a withheld error that core did not build as it builds one", () => {
      const named = withheldErrorMessage("ConnectionError");
      const unrecorded = new ProviderTextWithheldError(named, "postgres");
      expect(withheldProviderError(scrub, unrecorded)?.message).toBe(withheldErrorMessage("ProviderTextWithheldError"));
      const otherMessage = new ProviderTextWithheldError(`${named} password`, "postgres", "ConnectionError");
      expect(withheldProviderError(scrub, otherMessage)).not.toBeNull();
      const coded = first();
      coded.sqlstate = "28P01";
      expect(withheldProviderError(scrub, coded)).not.toBeNull();
      const engineCoded = first();
      engineCoded.engineCode = "1045";
      expect(withheldProviderError(scrub, engineCoded)).not.toBeNull();
    });

    test("withholds again a withheld error whose recorded class holds a form of this scrub's credential", () => {
      const secret = `Pw${crypto.randomUUID().replaceAll("-", "")}`;
      const holding = providerTextScrub(connectionWith({ password: secret }), "any");
      const recorded = new ProviderTextWithheldError(withheldErrorMessage(secret), "postgres", secret);
      expect(withheldProviderError(holding, recorded)?.message).toBe(withheldErrorMessage("ProviderTextWithheldError"));
    });

    test("withholds a sentence of that shape whose class holds a form", () => {
      const secret = `Pw${crypto.randomUUID().replaceAll("-", "")}`;
      const holding = providerTextScrub(connectionWith({ password: secret }), "any");
      expect(scrubProviderText(holding, withheldErrorMessage(secret))).toBe(PROVIDER_TEXT_WITHHELD);
      const other = new ProviderTextWithheldError(withheldErrorMessage(secret), "postgres");
      expect(withheldProviderError(holding, other)?.message).toBe(withheldErrorMessage("ProviderTextWithheldError"));
    });

    test("withholds a sentence of that shape where a form spans its class and the fixed words", () => {
      const holding = providerTextScrub(connectionWith({ password: "Xq7 because it" }), "any");
      expect(scrubProviderText(holding, withheldErrorMessage("Xq7"))).toBe(PROVIDER_TEXT_WITHHELD);
    });
  });
});

describe("control 3.43: withholdProviderError", () => {
  const password = generated();
  const scrub = providerTextScrub(connectionWith({ password }), "profiled");

  test("returns the same error when no text a renderer reads holds a form", () => {
    const error = new QueryError("syntax error at or near SELEC", "postgres", "SELEC 1", 1, "near SELEC");
    expect(withholdProviderError(scrub, error)).toBe(error);
    const plain = "a thrown string";
    expect(withholdProviderError(scrub, plain)).toBe(plain);
  });

  const holders: [string, () => unknown][] = [
    ["the message", () => new ConnectionError(`could not connect with ${password}`, "postgres")],
    [
      "the stack's header, set after the error was built",
      () => {
        const error = new ConnectionError("could not connect", "postgres");
        error.stack = `ConnectionError: could not connect as ${password}\n    at connect (driver.js:1:1)`;
        return error;
      },
    ],
    [
      "the name",
      () => {
        const error = new Error("failed");
        error.name = `Error ${password}`;
        return error;
      },
    ],
    ["a QueryError's detail", () => new QueryError("failed", "postgres", undefined, undefined, `detail ${password}`)],
    [
      "an AuthenticationError's fixStatement",
      () => new AuthenticationError("denied", "postgres", { fixStatement: `ALTER ROLE x PASSWORD '${password}'` }),
    ],
  ];

  holders.push(
    ["a thrown string", () => `password authentication failed for ${password}`],
    ["a thrown object's string form", () => ({ toString: () => `auth failed for ${password}` })],
  );

  test.each(holders)("answers a ProviderTextWithheldError when %s holds one", (_label, make) => {
    const withheld = withholdProviderError(scrub, make());
    expect(withheld).toBeInstanceOf(ProviderTextWithheldError);
    const error = withheld as ProviderTextWithheldError;
    expect(error.message).toContain("withheld");
    expect(error.message).not.toContain(password);
    expect(error.provider).toBe("postgres");
    expect(String(error.stack)).not.toContain(password);
  });

  test.each([
    ["a ConnectionError", new ConnectionError(`could not connect with ${password}`, "postgres"), "ConnectionError"],
    [
      "an AuthenticationError",
      new AuthenticationError("denied", "postgres", { fixStatement: `ALTER ROLE x PASSWORD '${password}'` }),
      "AuthenticationError",
    ],
    ["a thrown string", `failed for ${password}`, "thrown string"],
  ] as const)("names the class of %s it replaced, which is code and not provider text", (_label, error, replaced) => {
    expect((withholdProviderError(scrub, error) as Error).message).toBe(
      `(Studio withheld the text of this ${replaced} because it contained a credential of this connection. ${HINT})`,
    );
    expect(withheldErrorMessage(replaced)).toBe((withholdProviderError(scrub, error) as Error).message);
  });

  test("names no class whose name holds a form", () => {
    const error = new Error("failed");
    error.name = `Error ${password}`;
    expect((withholdProviderError(scrub, error) as Error).message).toBe(
      `(Studio withheld the text of this error because it contained a credential of this connection. ${HINT})`,
    );
  });

  test("returns the same error when a form occurs only in a frame line of its stack, which is code, not its text", () => {
    const error = new Error("No API key is configured for the model");
    error.stack = `Error: No API key is configured for the model\n    at admit (/srv/${password}/chunk.js:12:34)\n    at run (x.js:1:1)`;
    expect(withholdProviderError(scrub, error)).toBe(error);
  });

  test("never changes the error it was given", () => {
    const error = new ConnectionError(`could not connect with ${password}`, "postgres");
    const { message, stack } = error;
    withholdProviderError(scrub, error);
    expect(error.message).toBe(message);
    expect(error.stack).toBe(stack);
  });
});

describe("control 3.43: withheldProviderError", () => {
  const password = generated();
  const scrub = providerTextScrub(connectionWith({ password }), "any");

  test("answers null for a value none of whose texts holds a form", () => {
    expect(withheldProviderError(scrub, new QueryError("syntax error", "postgres", "SELEC 1", 1, "near"))).toBeNull();
    expect(withheldProviderError(scrub, "a thrown string")).toBeNull();
    expect(withheldProviderError(scrub, { toString: () => "a thrown object" })).toBeNull();
  });

  test("answers a ProviderTextWithheldError naming the replaced class when any rendered text holds a form", () => {
    const fromDetail = new QueryError("failed", "postgres", undefined, undefined, `detail ${password}`);
    const fromFix = new AuthenticationError("denied", "postgres", {
      fixStatement: `ALTER ROLE x PASSWORD '${password}'`,
    });
    const fromSqlstate = new QueryError("failed", "postgres");
    fromSqlstate.sqlstate = password;
    for (const [error, replaced] of [
      [new ConnectionError(`could not connect with ${password}`, "postgres"), "ConnectionError"],
      [fromDetail, "QueryError"],
      [fromFix, "AuthenticationError"],
      [fromSqlstate, "QueryError"],
      [`failed for ${password}`, "thrown string"],
    ] as const) {
      const withheld = withheldProviderError(scrub, error);
      expect(withheld).toBeInstanceOf(ProviderTextWithheldError);
      expect(withheld?.message).toBe(withheldErrorMessage(replaced));
      expect(withheld?.provider).toBe("postgres");
    }
  });

  test("keeps not-sent and never changes the error given", async () => {
    const connectFailure = new ConnectionError(`could not connect with ${password}`, "postgres");
    const raised = await connectPhase(() => Promise.reject(connectFailure)).catch((error: unknown) => error);
    const { message, stack } = raised as Error;
    expect(errorOutcome(withheldProviderError(scrub, raised))).toBe("not-sent");
    expect((raised as Error).message).toBe(message);
    expect((raised as Error).stack).toBe(stack);
    expect(errorOutcome(withheldProviderError(scrub, new ConnectionError(`lost ${password}`, "postgres")))).toBe(
      "unknown",
    );
  });

  test("withholdProviderError answers the withheld error or the value itself", () => {
    const clean = new QueryError("syntax error", "postgres");
    expect(withholdProviderError(scrub, clean)).toBe(clean);
    const held = new QueryError(`syntax error near ${password}`, "postgres");
    const withheld = withholdProviderError(scrub, held) as Error;
    expect(withheld).toBeInstanceOf(ProviderTextWithheldError);
    expect(withheld.message).toBe(withheldProviderError(scrub, held)?.message ?? "");
  });
});

describe("control 3.43: scrubProviderWarnings and withScrubbedWarnings", () => {
  const password = generated();
  const scrub = providerTextScrub(connectionWith({ password }), "profiled");

  test("scrubs a warning's message, string code and severity", () => {
    const warnings = scrubProviderWarnings(scrub, [
      { message: `notice ${password}`, code: `C${password}`, severity: `W${password}` },
      { message: "kept", code: 7, severity: "NOTICE" },
      { message: "no code" },
    ]);
    expect(warnings).toEqual([
      { message: PROVIDER_TEXT_WITHHELD, code: PROVIDER_TEXT_WITHHELD, severity: PROVIDER_TEXT_WITHHELD },
      { message: "kept", code: 7, severity: "NOTICE" },
      { message: "no code" },
    ]);
  });

  test("keeps a result with no warnings as the same object", () => {
    const result = { rows: [], fields: [], rowCount: 0, executionTime: 1 } as QueryResult;
    expect(withScrubbedWarnings(scrub, result)).toBe(result);
  });

  test("answers a copy of a result whose warnings it scrubbed", () => {
    const result = {
      rows: [{ a: password }],
      fields: ["a"],
      rowCount: 1,
      executionTime: 1,
      warnings: [{ message: `notice ${password}` }],
    } as QueryResult;
    const scrubbed = withScrubbedWarnings(scrub, result);
    expect(scrubbed.warnings).toEqual([{ message: PROVIDER_TEXT_WITHHELD }]);
    expect(scrubbed.rows).toBe(result.rows);
    expect(result.warnings).toEqual([{ message: `notice ${password}` }]);
  });
});

/** The words of a record that grants an engine its own words through `scrub`, on a test route. */
const scrubbed = (scrub: ProviderTextScrub): ProviderWords => ({ scrub, ownWords: "scrubbed", route: "provider-text" });

describe("control 3.43: the object read sentences", () => {
  const password = generated();
  const scrub = providerTextScrub(connectionWith({ password }), "any");

  test("a tree answer's sentence is scrubbed where the record grants its words and Studio's sentence where it does not, logged once", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const own = `the catalog refused ${generated()}`;
      const secret = `refused for ${password}`;
      // Granted: through core's scrub, logged nowhere.
      expect(providerSentence(scrubbed(scrub), own)).toBe(own);
      expect(providerSentence(scrubbed(scrub), secret)).toBe(PROVIDER_TEXT_WITHHELD);
      expect(warn).not.toHaveBeenCalled();

      // Code-only: Studio's sentence, the words logged once through core's scrub under the route.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/objects/counts" };
      expect(providerSentence(codeOnly, own)).toBe(PACKAGE_SENTENCE_WITHHELD);
      expect(providerSentence(codeOnly, secret)).toBe(PACKAGE_SENTENCE_WITHHELD);
      expect(warn.mock.calls).toEqual([
        ["A provider package's answer gave a reason", { route: "api/db/objects/counts", reason: own }],
        [
          "A provider package's answer gave a reason",
          { route: "api/db/objects/counts", reason: PROVIDER_TEXT_WITHHELD },
        ],
      ]);

      // The tree answer's readers read it: a count's sentences and a description's index sentence.
      warn.mockClear();
      const counts: Record<string, KindCount> = {
        table: { unavailable: own },
        view: { count: 7, sampledFrom: own },
        index: { count: 3 },
      };
      expect(scrubKindCounts(codeOnly, counts)).toEqual({
        table: { unavailable: PACKAGE_SENTENCE_WITHHELD },
        view: { count: 7, sampledFrom: PACKAGE_SENTENCE_WITHHELD },
        index: { count: 3 },
      });
      const detail: ObjectDetail = { path: ["app", "t"], columns: [], indexes: { unavailable: own }, foreignKeys: [] };
      expect(scrubObjectDetail(codeOnly, detail)).toEqual({
        ...detail,
        indexes: { unavailable: PACKAGE_SENTENCE_WITHHELD },
      });
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });

  test("scrubKindCounts withholds an unavailable or sampledFrom sentence that holds the connection's credential and keeps every count", () => {
    const counts: Record<string, KindCount> = {
      table: { unavailable: `permission denied for ${password}` },
      view: { count: 7, sampledFrom: `sampled as ${password}` },
      index: { count: 3 },
      sequence: { count: 2, sampledFrom: "pg_class estimate" },
      function: { unavailable: "the catalog refused the read" },
    };
    expect(scrubKindCounts(scrubbed(scrub), counts)).toEqual({
      table: { unavailable: PROVIDER_TEXT_WITHHELD },
      view: { count: 7, sampledFrom: PROVIDER_TEXT_WITHHELD },
      index: { count: 3 },
      sequence: { count: 2, sampledFrom: "pg_class estimate" },
      function: { unavailable: "the catalog refused the read" },
    });
  });

  test("scrubObjectDetail withholds an unavailable index sentence and answers a detail whose indexes are a list as given", () => {
    const refused: ObjectDetail = {
      path: ["public", "orders"],
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: { unavailable: `index read refused for ${password}` },
      foreignKeys: [],
    };
    expect(scrubObjectDetail(scrubbed(scrub), refused)).toEqual({
      ...refused,
      indexes: { unavailable: PROVIDER_TEXT_WITHHELD },
    });
    const listed: ObjectDetail = {
      path: ["public", "orders"],
      columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
      indexes: [{ name: "orders_pkey", columns: ["id"], unique: true }],
      foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }],
    };
    expect(scrubObjectDetail(scrubbed(scrub), listed)).toEqual(listed);
  });

  test("scrubSourceDocument withholds a part's refusal, truncation and refused edit sentences, and keeps its text, its statement flag and an offered edit", () => {
    const document: ObjectSourceDocument = {
      path: ["public", "report"],
      kind: "function",
      parts: [
        { id: "definition", label: "Definition", unavailable: `pg_get_functiondef refused for ${password}` },
        { id: "grants", label: "Grants", unavailable: `grant read refused for ${password}`, statement: true },
        {
          id: "body",
          label: "Body",
          text: "SELECT 1",
          language: "sql",
          form: "complete",
          origin: "stored",
          truncated: { limit: 10, reason: `cut for ${password}` },
          edit: { offered: false, reason: `owned by ${password}` },
        },
        {
          id: "comment",
          label: "Comment",
          text: `COMMENT ON FUNCTION report IS 'kept'`,
          language: "sql",
          form: "complete",
          origin: "rendered",
          edit: { offered: true },
        },
      ],
    };
    const scrubbed = scrubSourceDocument({ scrub, ownWords: "scrubbed", route: "provider-text" }, document);
    expect(scrubbed).toEqual({
      path: ["public", "report"],
      kind: "function",
      parts: [
        { id: "definition", label: "Definition", unavailable: PROVIDER_TEXT_WITHHELD },
        { id: "grants", label: "Grants", unavailable: PROVIDER_TEXT_WITHHELD, statement: true },
        {
          id: "body",
          label: "Body",
          text: "SELECT 1",
          language: "sql",
          form: "complete",
          origin: "stored",
          truncated: { limit: 10, reason: PROVIDER_TEXT_WITHHELD },
          edit: { offered: false, reason: PROVIDER_TEXT_WITHHELD },
        },
        document.parts[3],
      ],
    });
  });

  test("scrubSourceDocument reads a part's form by value, so a readable part with its own undefined unavailable has its truncation and refused edit sentences scrubbed", () => {
    const part = {
      id: "body",
      label: "Body",
      text: "SELECT 1",
      language: "sql",
      form: "partial",
      origin: "stored",
      truncated: { limit: 10, reason: `cut for ${password}` },
      edit: { offered: false, reason: `owned by ${password}` },
      unavailable: undefined,
    } as unknown as ObjectSourcePart;
    const document: ObjectSourceDocument = { path: ["public", "report"], kind: "function", parts: [part] };

    const scrubbed = scrubSourceDocument({ scrub, ownWords: "scrubbed", route: "provider-text" }, document);

    expect(scrubbed.parts[0]).toEqual({
      id: "body",
      label: "Body",
      text: "SELECT 1",
      language: "sql",
      form: "partial",
      origin: "stored",
      truncated: { limit: 10, reason: PROVIDER_TEXT_WITHHELD },
      edit: { offered: false, reason: PROVIDER_TEXT_WITHHELD },
    } as ObjectSourcePart);
    expect(JSON.stringify(scrubbed)).not.toContain(password);
  });

  test("a source document's sentences are scrubbed where the record grants its words and Studio's sentence where it does not, Studio's own bound sentence kept, logged once", () => {
    const own = `the definition is hidden ${generated()}`;
    const secret = `refused for ${password}`;
    const bound = sourceBoundTruncationReason(SOURCE_CHARACTER_LIMIT);
    const joined = `${own}; ${bound}`;
    const readable = (id: string, reason: string): ObjectSourcePart => ({
      id,
      label: id,
      text: "SELECT 1",
      language: "sql",
      form: "complete",
      origin: "stored",
      truncated: { limit: SOURCE_CHARACTER_LIMIT, reason },
    });
    const document: ObjectSourceDocument = {
      path: ["app", "report"],
      kind: "function",
      parts: [
        { id: "definition", label: "Definition", unavailable: own },
        { id: "grants", label: "Grants", unavailable: secret, statement: true },
        readable("studio", bound),
        readable("own", own),
        readable("joined", joined),
        {
          id: "comment",
          label: "Comment",
          text: "x",
          language: "sql",
          form: "complete",
          origin: "rendered",
          edit: { offered: false, reason: own },
        },
      ],
    };
    const answered = (sentence: (text: string) => string): ObjectSourceDocument => ({
      ...document,
      parts: [
        { id: "definition", label: "Definition", unavailable: sentence(own) },
        { id: "grants", label: "Grants", unavailable: sentence(secret), statement: true },
        readable("studio", bound),
        readable("own", sentence(own)),
        readable("joined", sentence(joined)),
        { ...document.parts[5], edit: { offered: false, reason: sentence(own) } } as ObjectSourcePart,
      ],
    });
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // Granted: each sentence through core's scrub, Studio's bound sentence among them, logged nowhere.
      expect(scrubSourceDocument(scrubbed(scrub), document)).toEqual(
        answered((text) => (text === secret ? PROVIDER_TEXT_WITHHELD : text)),
      );
      expect(warn).not.toHaveBeenCalled();

      // Code-only: each of the package's sentences as Studio's, logged once through core's scrub; Studio's own bound
      // sentence alone is kept, and a reason the core joined to the package's is withheld whole.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/objects/source" };
      expect(scrubSourceDocument(codeOnly, document)).toEqual(answered(() => PACKAGE_SENTENCE_WITHHELD));
      expect(warn.mock.calls.map(([line, payload]) => [line, (payload as { reason: string }).reason])).toEqual([
        ["A provider package's answer gave a reason", own],
        ["A provider package's answer gave a reason", PROVIDER_TEXT_WITHHELD],
        ["A provider package's answer gave a reason", own],
        ["A provider package's answer gave a reason", joined],
        ["A provider package's answer gave a reason", own],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a value none of whose sentences holds a form answers deep-equal to the value given, and the value given is not changed", () => {
    const counts: Record<string, KindCount> = {
      table: { unavailable: `refused for ${password}` },
      view: { count: 1, sampledFrom: "estimate" },
    };
    const detail: ObjectDetail = {
      path: ["orders"],
      columns: [],
      indexes: { unavailable: `refused for ${password}` },
      foreignKeys: [],
    };
    const document: ObjectSourceDocument = {
      path: ["report"],
      kind: "view",
      parts: [
        {
          id: "definition",
          label: "Definition",
          text: `SELECT '${password}'`,
          language: "sql",
          form: "partial",
          origin: "regenerated",
          truncated: { limit: 5, reason: `cut for ${password}` },
          edit: { offered: false, reason: "a view built by the engine" },
        },
      ],
    };
    const before = structuredClone({ counts, detail, document });
    scrubKindCounts(scrubbed(scrub), counts);
    scrubObjectDetail(scrubbed(scrub), detail);
    scrubSourceDocument(scrubbed(scrub), document);
    expect({ counts, detail, document }).toEqual(before);

    const clean = providerTextScrub(connectionWith({ password: generated() }), "any");
    expect(scrubKindCounts(scrubbed(clean), counts)).toEqual(counts);
    expect(scrubObjectDetail(scrubbed(clean), detail)).toEqual(detail);
    expect(scrubSourceDocument(scrubbed(clean), document)).toEqual(document);
  });
});

describe("control 3.43: the success sentences of a provider's answers", () => {
  const password = generated();
  const scrub = providerTextScrub(connectionWith({ password }), "any");

  test("scrubMonitoringData withholds a panel error that holds the connection's credential and keeps the other panel errors and the figures", () => {
    const data: MonitoringData = {
      timestamp: new Date(0),
      overview: {
        version: "PostgreSQL 16.1",
        uptime: "10 days",
        activeConnections: 5,
        maxConnections: 100,
        databaseSize: "256 MB",
        databaseSizeBytes: 268435456,
        tableCount: 15,
        indexCount: 30,
      },
      errors: {
        slowQueries: `permission denied for ${password}`,
        tables: "relation pg_stat_user_tables is not readable",
      },
      notOffered: ["storage"],
    };
    expect(scrubMonitoringData(scrubbed(scrub), data)).toEqual({
      ...data,
      errors: { slowQueries: PROVIDER_TEXT_WITHHELD, tables: "relation pg_stat_user_tables is not readable" },
    });
    const answered: MonitoringData = { timestamp: new Date(0), slowQueries: [] };
    expect(scrubMonitoringData(scrubbed(scrub), answered)).toEqual(answered);
    expect("errors" in scrubMonitoringData(scrubbed(scrub), answered)).toBe(false);
  });

  test("scrubMonitoringData reads the detail of each metric of the overview under the record's grant, and keeps its label, value, unit and status", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const measured = (detail: string): MonitoringData => ({
        timestamp: new Date(0),
        overview: {
          version: "Acme 1",
          uptime: "1 day",
          maxConnections: 0,
          databaseSize: "N/A",
          tableCount: 0,
          indexCount: 0,
          metrics: [
            { id: "nodes", label: "Nodes running", value: "1 of 2", status: "critical", detail },
            { id: "queues", label: "Queues", value: 3, unit: "count" },
          ],
        },
      });
      const told = `node ${generated()} is down`;

      expect(scrubMonitoringData(scrubbed(scrub), measured(told))).toEqual(measured(told));
      expect(scrubMonitoringData(scrubbed(scrub), measured(`asked with ${password}`))).toEqual(
        measured(PROVIDER_TEXT_WITHHELD),
      );
      expect(warn).not.toHaveBeenCalled();

      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/monitoring" };
      expect(scrubMonitoringData(codeOnly, measured(told))).toEqual(measured(PACKAGE_SENTENCE_WITHHELD));
      expect(warn.mock.calls).toEqual([
        ["A provider package's answer gave a reason", { route: "api/db/monitoring", reason: told }],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("scrubMonitoringData reads the overview's table count sentence and the cache advice under the record's grant: Studio's sentence where it grants none, logged once each, through core's scrub where it does, and a panel error through core's scrub on either grant", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const sampled = `counted from ${generated()}`;
      const advice = `raise the cache ${generated()}`;
      const unsampled = {
        version: "Acme 1",
        uptime: "1 day",
        activeConnections: 1,
        maxConnections: 10,
        databaseSize: "1 MB",
        databaseSizeBytes: 1048576,
        tableCount: 1000,
        indexCount: 3,
      };
      const data: MonitoringData = {
        timestamp: new Date(0),
        overview: { ...unsampled, tableCountSampledFrom: sampled },
        performance: { cacheHitRatio: 70, cacheHitAdvice: advice },
        errors: { tables: `permission denied for ${password}`, slowQueries: "not readable" },
      };
      const errors = { tables: PROVIDER_TEXT_WITHHELD, slowQueries: "not readable" };

      // Granted: through core's scrub, logged nowhere; a sentence holding the credential is withheld.
      expect(scrubMonitoringData(scrubbed(scrub), data)).toEqual({ ...data, errors });
      const holding: MonitoringData = {
        ...data,
        overview: { ...unsampled, tableCountSampledFrom: `sampled by ${password}` },
        performance: { cacheHitAdvice: `set the cache for ${password}` },
      };
      expect(scrubMonitoringData(scrubbed(scrub), holding)).toEqual({
        ...holding,
        overview: { ...unsampled, tableCountSampledFrom: PROVIDER_TEXT_WITHHELD },
        performance: { cacheHitAdvice: PROVIDER_TEXT_WITHHELD },
        errors,
      });
      expect(warn).not.toHaveBeenCalled();

      // Code-only: Studio's sentence for each of the two, the words logged once each through core's scrub under the
      // route; the panel errors are the request's answers of a failure, through core's scrub as on the granted record.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/monitoring" };
      expect(scrubMonitoringData(codeOnly, data)).toEqual({
        ...data,
        overview: { ...unsampled, tableCountSampledFrom: PACKAGE_SENTENCE_WITHHELD },
        performance: { cacheHitRatio: 70, cacheHitAdvice: PACKAGE_SENTENCE_WITHHELD },
        errors,
      });
      const line = (reason: string): [string, { route: string; reason: string }] => [
        "A provider package's answer gave a reason",
        { route: "api/db/monitoring", reason },
      ];
      expect(warn.mock.calls).toEqual([line(sampled), line(advice)]);

      // An overview and a performance panel with neither sentence, and no errors, are answered as given: no key added.
      const plain: MonitoringData = { timestamp: new Date(0), overview: unsampled, performance: { cacheHitRatio: 99 } };
      expect(scrubMonitoringData(codeOnly, plain)).toBe(plain);
      expect(warn.mock.calls).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  test("scrubMaintenanceResult withholds a message that holds the connection's credential and keeps the verdict, the time and the rows", () => {
    const result: MaintenanceResult = {
      success: false,
      executionTime: 3,
      message: `ERR invalid password ${password}`,
      rows: [{ section: "server", key: "redis_version", value: "7.2.4" }],
      fields: ["section", "key", "value"],
    };
    expect(scrubMaintenanceResult(scrubbed(scrub), result)).toEqual({ ...result, message: PROVIDER_TEXT_WITHHELD });
    const clean: MaintenanceResult = { success: true, executionTime: 1, message: "VACUUM completed" };
    expect(scrubMaintenanceResult(scrubbed(scrub), clean)).toEqual(clean);
    expect("rows" in scrubMaintenanceResult(scrubbed(scrub), clean)).toBe(false);
  });

  test("scrubMaintenancePreview withholds a summary, refusal or note that holds the connection's credential and keeps the facts", () => {
    const preview: MaintenancePreview = {
      summary: `Loads ${password} into memory`,
      facts: [{ label: "Rows", value: "1200" }],
      refusal: `the server refused ${password}`,
      note: `GetMetrics failed for ${password}`,
    };
    expect(scrubMaintenancePreview(scrubbed(scrub), preview)).toEqual({
      summary: PROVIDER_TEXT_WITHHELD,
      facts: [{ label: "Rows", value: "1200" }],
      refusal: PROVIDER_TEXT_WITHHELD,
      note: PROVIDER_TEXT_WITHHELD,
    });
    const bare: MaintenancePreview = { summary: "Loads orders into memory", facts: [] };
    const answered = scrubMaintenancePreview(scrubbed(scrub), bare);
    expect(answered).toEqual(bare);
    expect(Object.keys(answered).sort()).toEqual(["facts", "summary"]);
  });

  test("a maintenance run's message and a preview's summary, refusal and note are scrubbed where the record grants its words and Studio's sentence where it does not, logged once", () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const own = `the engine vacuumed ${generated()}`;
      const result: MaintenanceResult = {
        success: true,
        executionTime: 2,
        message: own,
        rows: [{ key: "pages", value: "12" }],
        fields: ["key", "value"],
      };
      const preview: MaintenancePreview = {
        summary: own,
        facts: [{ label: "Rows", value: "1200" }],
        refusal: `refused for ${password}`,
        note: own,
      };
      // Granted: through core's scrub, logged nowhere.
      expect(scrubMaintenanceResult(scrubbed(scrub), result)).toEqual(result);
      expect(scrubMaintenancePreview(scrubbed(scrub), preview)).toEqual({
        ...preview,
        refusal: PROVIDER_TEXT_WITHHELD,
      });
      expect(warn).not.toHaveBeenCalled();

      // Code-only: Studio's sentence for each, the words logged once each through core's scrub under the route.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "POST /api/db/maintenance" };
      expect(scrubMaintenanceResult(codeOnly, result)).toEqual({ ...result, message: PACKAGE_SENTENCE_WITHHELD });
      expect(scrubMaintenancePreview(codeOnly, preview)).toEqual({
        summary: PACKAGE_SENTENCE_WITHHELD,
        facts: preview.facts,
        refusal: PACKAGE_SENTENCE_WITHHELD,
        note: PACKAGE_SENTENCE_WITHHELD,
      });
      const bare = scrubMaintenancePreview(codeOnly, { summary: own, facts: [] });
      expect(Object.keys(bare).sort()).toEqual(["facts", "summary"]);
      const line = (reason: string): [string, { route: string; reason: string }] => [
        "A provider package's answer gave a reason",
        { route: "POST /api/db/maintenance", reason },
      ];
      expect(warn.mock.calls).toEqual([line(own), line(own), line(PROVIDER_TEXT_WITHHELD), line(own), line(own)]);
    } finally {
      warn.mockRestore();
    }
  });

  test("scrubKeyScanPage withholds a skipped reason, an end reason or a proven loss that holds the connection's credential and keeps the keys, the counts and the scope", () => {
    const page: KeyScanPage = {
      keys: ["orders/1", "orders/2"],
      cursor: "orders/3",
      total: 9,
      types: { "orders/1": "string" },
      clustered: true,
      skipped: { count: 2, reason: `not UTF-8 under ${password}` },
      readOutcome: {
        scope: "incomplete",
        endReason: `the server closed the stream for ${password}`,
        provenLoss: [`dropped a message for ${password}`, "a clean loss"],
      },
    };
    expect(scrubKeyScanPage(scrubbed(scrub), page)).toEqual({
      ...page,
      skipped: { count: 2, reason: PROVIDER_TEXT_WITHHELD },
      readOutcome: {
        scope: "incomplete",
        endReason: PROVIDER_TEXT_WITHHELD,
        provenLoss: [PROVIDER_TEXT_WITHHELD, "a clean loss"],
      },
    });
    const unknown: KeyScanPage = {
      keys: [],
      cursor: "0",
      total: 0,
      types: {},
      readOutcome: { scope: "unknown", endReason: "the walk reached its end" },
    };
    const answered = scrubKeyScanPage(scrubbed(scrub), unknown);
    expect(answered).toEqual(unknown);
    expect(answered.readOutcome !== undefined && "provenLoss" in answered.readOutcome).toBe(false);
    const plain: KeyScanPage = { keys: ["a"], cursor: "0", total: 1, types: {} };
    expect(scrubKeyScanPage(scrubbed(scrub), plain)).toEqual(plain);
    expect(Object.keys(scrubKeyScanPage(scrubbed(scrub), plain)).sort()).toEqual(["cursor", "keys", "total", "types"]);
  });

  test("a key page's skipped and read outcome sentences are answered as the record grants the engine's words", () => {
    const reason = `skipped ${crypto.randomUUID()}`;
    const endReason = `ended ${crypto.randomUUID()}`;
    const page: KeyScanPage = {
      keys: ["plant/a", "plant/b"],
      cursor: "0",
      total: 0,
      types: { "plant/a": "4,294,967,295s left" },
      skipped: { count: 2, reason },
      readOutcome: { scope: "unknown", endReason, provenLoss: [`lost for ${password}`, reason] },
    };
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // Granted: through core's scrub, as a legacy record's page is answered.
      expect(scrubKeyScanPage(scrubbed(scrub), page)).toEqual({
        ...page,
        readOutcome: { scope: "unknown", endReason, provenLoss: [PROVIDER_TEXT_WITHHELD, reason] },
      });
      expect(warn).not.toHaveBeenCalled();
      // Code-only: each sentence is Studio's, logged once through core's scrub; keys, types and counts are data.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/keys/scan" };
      expect(scrubKeyScanPage(codeOnly, page)).toEqual({
        ...page,
        skipped: { count: 2, reason: PACKAGE_SENTENCE_WITHHELD },
        readOutcome: {
          scope: "unknown",
          endReason: PACKAGE_SENTENCE_WITHHELD,
          provenLoss: [PACKAGE_SENTENCE_WITHHELD, PACKAGE_SENTENCE_WITHHELD],
        },
      });
      expect(warn.mock.calls.map(([line, payload]) => [line, (payload as { reason: string }).reason])).toEqual([
        ["A provider package's answer gave a reason", reason],
        ["A provider package's answer gave a reason", endReason],
        ["A provider package's answer gave a reason", PROVIDER_TEXT_WITHHELD],
        ["A provider package's answer gave a reason", reason],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  /** A plan as a build answers it: its unit, session, revision and consequences are database facts. */
  const editPlan = (fields: Partial<ObjectEditPlan> = {}): ObjectEditPlan => ({
    planVersion: 1,
    planId: "plan-1",
    issuedAt: "2026-09-13T00:00:00.000Z",
    connectionFingerprint: "fingerprint",
    type: "postgres",
    path: ["app", "order_total(integer)"],
    kind: "function",
    partId: "definition",
    strategy: "guarded-atomic-batch",
    unit: {
      medium: "statement",
      steps: [{ text: "SELECT 1", language: "pgsql", segments: [{ from: "provider", text: "SELECT 1" }] }],
    },
    session: [{ mode: "pinned", setting: "search_path", value: "app" }],
    revision: { check: "guarded", token: "xmin:7841", basis: "pg_proc.xmin", scope: "server" },
    consequences: [],
    ...fields,
  });

  test("a package's edit refusal under a scrubbed words grant withholds a sentence, code or hint that holds the connection's credential and keeps the class and the position", () => {
    const refusal: ObjectEditRefusal = {
      refusal: "privilege",
      sentence: `must be owner of ${password}`,
      code: `E${password}`,
      hint: `Use DROP FUNCTION ${password} first.`,
      at: { within: "user", line: 3, column: 7 },
    };
    expect(readObjectEditRefusal(scrubbed(scrub), refusal)).toEqual({
      refusal: "privilege",
      sentence: PROVIDER_TEXT_WITHHELD,
      code: PROVIDER_TEXT_WITHHELD,
      hint: PROVIDER_TEXT_WITHHELD,
      at: { within: "user", line: 3, column: 7 },
    });
    const bare: ObjectEditRefusal = {
      refusal: "definition",
      sentence: "syntax error at end of input",
      at: { within: "none" },
    };
    const answered = readObjectEditRefusal(scrubbed(scrub), bare);
    expect(answered).toEqual(bare);
    expect(Object.keys(answered).sort()).toEqual(["at", "refusal", "sentence"]);
  });

  test("a package's edit plan under a scrubbed words grant withholds an unavailable revision's reason and answers any other plan as given", () => {
    const unavailable = editPlan({
      revision: { check: "unavailable", reason: `pg_proc is not readable by ${password}` },
    });
    expect(readObjectEditPlan(scrubbed(scrub), unavailable)).toEqual({
      ...unavailable,
      revision: { check: "unavailable", reason: PROVIDER_TEXT_WITHHELD },
    });
    const clean = editPlan({ revision: { check: "unavailable", reason: "pg_proc is not readable" } });
    expect(readObjectEditPlan(scrubbed(scrub), clean)).toEqual(clean);
    const guarded = editPlan();
    expect(readObjectEditPlan(scrubbed(scrub), guarded)).toBe(guarded);
  });

  test("a package's edit refusal, plan and outcome sentences are read under the record's words grant", () => {
    const own = `the reader may not write this ${crypto.randomUUID()}`;
    const code = `E${crypto.randomUUID().slice(0, 4)}`;
    const refusal: ObjectEditRefusal = {
      refusal: "privilege",
      sentence: own,
      code,
      hint: `ask ${password}`,
      at: { within: "user", line: 2, column: 1 },
    };
    const unavailable = editPlan({ revision: { check: "unavailable", reason: own } });
    const outcomes: readonly ObjectEditOutcome[] = [
      { outcome: "refused", refusal, duration: 1 },
      { outcome: "conflict", conflict: "engine-refused-concurrent", sentence: own, code, duration: 2 },
      {
        outcome: "conflict",
        conflict: "object-changed",
        current: { text: "SELECT 2", language: "sql", truncated: { limit: 8, reason: own } },
        duration: 3,
      },
      { outcome: "interrupted", committed: "unknown", sentence: own, duration: 4 },
      { outcome: "applied", revision: { check: "unavailable", reason: own }, duration: 5 },
      { outcome: "applied-elsewhere", undone: true, wrote: own, duration: 6 },
    ];
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // Granted: through core's scrub, the code included, so only the hint that holds the credential is withheld.
      const granted: ObjectEditRefusal = { ...refusal, hint: PROVIDER_TEXT_WITHHELD };
      expect(readObjectEditRefusal(scrubbed(scrub), refusal)).toEqual(granted);
      expect(readObjectEditPlan(scrubbed(scrub), unavailable)).toEqual(unavailable);
      expect(outcomes.map((outcome) => readObjectEditOutcome(scrubbed(scrub), outcome))).toEqual([
        { outcome: "refused", refusal: granted, duration: 1 },
        ...outcomes.slice(1),
      ]);
      expect(warn).not.toHaveBeenCalled();

      // Code-only: each sentence is Studio's and each engine code is left out, every one logged once through core's
      // scrub; the class, the position, the texts and what was written are data and kept.
      const codeOnly: ProviderWords = { scrub, ownWords: "code-only", route: "api/db/objects/edit-plan" };
      const withheld: ObjectEditRefusal = {
        refusal: "privilege",
        sentence: PACKAGE_SENTENCE_WITHHELD,
        hint: PACKAGE_SENTENCE_WITHHELD,
        at: { within: "user", line: 2, column: 1 },
      };
      expect(readObjectEditRefusal(codeOnly, refusal)).toEqual(withheld);
      expect(readObjectEditPlan(codeOnly, unavailable)).toEqual({
        ...unavailable,
        revision: { check: "unavailable", reason: PACKAGE_SENTENCE_WITHHELD },
      });
      expect(outcomes.map((outcome) => readObjectEditOutcome(codeOnly, outcome))).toEqual([
        { outcome: "refused", refusal: withheld, duration: 1 },
        {
          outcome: "conflict",
          conflict: "engine-refused-concurrent",
          sentence: PACKAGE_SENTENCE_WITHHELD,
          duration: 2,
        },
        {
          outcome: "conflict",
          conflict: "object-changed",
          current: { text: "SELECT 2", language: "sql", truncated: { limit: 8, reason: PACKAGE_SENTENCE_WITHHELD } },
          duration: 3,
        },
        { outcome: "interrupted", committed: "unknown", sentence: PACKAGE_SENTENCE_WITHHELD, duration: 4 },
        { outcome: "applied", revision: { check: "unavailable", reason: PACKAGE_SENTENCE_WITHHELD }, duration: 5 },
        { outcome: "applied-elsewhere", undone: true, wrote: own, duration: 6 },
      ]);
      const logged = warn.mock.calls.map(([line, payload]) => [line, payload as Record<string, string>]);
      const reason = (text: string) => [
        "A provider package's answer gave a reason",
        { route: codeOnly.route, reason: text },
      ];
      const gaveCode = ["A provider package's answer gave a code", { route: codeOnly.route, code }];
      expect(logged).toEqual([
        // The refusal: its sentence, its code and its hint.
        reason(own),
        gaveCode,
        reason(PROVIDER_TEXT_WITHHELD),
        // The plan's revision.
        reason(own),
        // The outcomes, in order.
        reason(own),
        gaveCode,
        reason(PROVIDER_TEXT_WITHHELD),
        reason(own),
        gaveCode,
        reason(own),
        reason(own),
        reason(own),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a package's edit outcome under a scrubbed words grant withholds every sentence and engine code of each outcome arm that holds the connection's credential, and keeps what was written and lost", () => {
    const lost = [
      { loses: "replaces-whole-container", fact: { source: "FUNCTION LIST", observed: "order_tax" } },
    ] as const;
    const arms: readonly [ObjectEditOutcome, ObjectEditOutcome][] = [
      [
        {
          outcome: "refused",
          refusal: {
            refusal: "privilege",
            sentence: `denied ${password}`,
            code: `E${password}`,
            hint: `ask ${password}`,
            at: { within: "outside" },
          },
          duration: 4,
        },
        {
          outcome: "refused",
          refusal: {
            refusal: "privilege",
            sentence: PROVIDER_TEXT_WITHHELD,
            code: PROVIDER_TEXT_WITHHELD,
            hint: PROVIDER_TEXT_WITHHELD,
            at: { within: "outside" },
          },
          duration: 4,
        },
      ],
      [
        {
          outcome: "conflict",
          conflict: "engine-refused-concurrent",
          sentence: `tuple concurrently updated for ${password}`,
          code: `X${password}`,
          duration: 5,
        },
        {
          outcome: "conflict",
          conflict: "engine-refused-concurrent",
          sentence: PROVIDER_TEXT_WITHHELD,
          code: PROVIDER_TEXT_WITHHELD,
          duration: 5,
        },
      ],
      [
        {
          outcome: "conflict",
          conflict: "object-changed",
          current: {
            text: `SELECT '${password}'`,
            language: "pgsql",
            truncated: { limit: 9, reason: `cut ${password}` },
          },
          duration: 6,
        },
        {
          outcome: "conflict",
          conflict: "object-changed",
          current: {
            text: `SELECT '${password}'`,
            language: "pgsql",
            truncated: { limit: 9, reason: PROVIDER_TEXT_WITHHELD },
          },
          duration: 6,
        },
      ],
      [
        { outcome: "interrupted", committed: "rolled-back", sentence: `socket closed for ${password}`, duration: 7 },
        { outcome: "interrupted", committed: "rolled-back", sentence: PROVIDER_TEXT_WITHHELD, duration: 7 },
      ],
      [
        { outcome: "applied", revision: { check: "unavailable", reason: `unreadable for ${password}` }, duration: 8 },
        { outcome: "applied", revision: { check: "unavailable", reason: PROVIDER_TEXT_WITHHELD }, duration: 8 },
      ],
      [
        {
          outcome: "applied-with-collateral",
          lost,
          revision: { check: "unavailable", reason: `unreadable for ${password}` },
          duration: 9,
        },
        {
          outcome: "applied-with-collateral",
          lost,
          revision: { check: "unavailable", reason: PROVIDER_TEXT_WITHHELD },
          duration: 9,
        },
      ],
      [
        { outcome: "applied-elsewhere", undone: false, wrote: password, duration: 10 },
        { outcome: "applied-elsewhere", undone: false, wrote: password, duration: 10 },
      ],
    ];
    for (const [given, answered] of arms) expect(readObjectEditOutcome(scrubbed(scrub), given)).toEqual(answered);

    const changedWhole: ObjectEditOutcome = {
      outcome: "conflict",
      conflict: "object-changed",
      current: { text: "SELECT 2", language: "pgsql" },
      duration: 1,
    };
    expect(readObjectEditOutcome(scrubbed(scrub), changedWhole)).toBe(changedWhole);
    const concurrentBare: ObjectEditOutcome = {
      outcome: "conflict",
      conflict: "engine-refused-concurrent",
      sentence: "tuple concurrently updated",
      duration: 1,
    };
    const concurrentAnswered = readObjectEditOutcome(scrubbed(scrub), concurrentBare);
    expect(concurrentAnswered).toEqual(concurrentBare);
    expect("code" in concurrentAnswered).toBe(false);
    const guarded: ObjectEditOutcome = {
      outcome: "applied",
      revision: { check: "guarded", token: password, basis: password, scope: "server" },
      duration: 1,
    };
    expect(readObjectEditOutcome(scrubbed(scrub), guarded)).toBe(guarded);
  });

  test("recordedProviderCode keeps a clean code and records none for a code that holds the connection's credential", () => {
    expect(recordedProviderCode(scrub, undefined)).toBeUndefined();
    expect(recordedProviderCode(scrub, "42501")).toBe("42501");
    expect(recordedProviderCode(scrub, `E${password}`)).toBeUndefined();
  });

  test("database content in each answer is kept as given, even where it holds the connection's credential", () => {
    const data: MonitoringData = {
      timestamp: new Date(0),
      slowQueries: [{ query: `SELECT '${password}'`, calls: 1, totalTime: 2, avgTime: 2, rows: 1 }],
    };
    expect(scrubMonitoringData(scrubbed(scrub), data)).toEqual(data);
    const result: MaintenanceResult = {
      success: true,
      executionTime: 1,
      message: "INFO read",
      rows: [{ key: "requirepass", value: password }],
      fields: ["key", "value"],
    };
    expect(scrubMaintenanceResult(scrubbed(scrub), result)).toEqual(result);
    const preview: MaintenancePreview = { summary: "Loads orders", facts: [{ label: password, value: password }] };
    expect(scrubMaintenancePreview(scrubbed(scrub), preview)).toEqual(preview);
    const page: KeyScanPage = {
      keys: [password],
      cursor: password,
      total: 1,
      types: { [password]: password },
      prefixes: [`${password}/`],
    };
    expect(scrubKeyScanPage(scrubbed(scrub), page)).toEqual(page);
    const plan = editPlan({
      path: [password],
      unit: {
        medium: "statement",
        steps: [{ text: password, language: "pgsql", segments: [{ from: "provider", text: password }] }],
      },
      session: [{ mode: "asserted", setting: "role", value: password }],
      revision: { check: "compared", token: password, basis: password, scope: "connection" },
      consequences: [{ loses: "destroys-comment", fact: { source: password, observed: password } }],
    });
    expect(readObjectEditPlan(scrubbed(scrub), plan)).toEqual(plan);
    const changed: ObjectEditOutcome = {
      outcome: "conflict",
      conflict: "object-changed",
      current: { text: password, language: "pgsql" },
      duration: 1,
    };
    expect(readObjectEditOutcome(scrubbed(scrub), changed)).toEqual(changed);
    const elsewhere: ObjectEditOutcome = { outcome: "applied-elsewhere", undone: true, wrote: password, duration: 1 };
    expect(readObjectEditOutcome(scrubbed(scrub), elsewhere)).toEqual(elsewhere);
  });

  test("an answer none of whose sentences holds a form answers deep-equal to the answer given, and the answer given is not changed", () => {
    const data: MonitoringData = {
      timestamp: new Date(0),
      performance: { cacheHitAdvice: `raise it for ${password}` },
      errors: { tables: `refused for ${password}` },
    };
    const result: MaintenanceResult = { success: false, executionTime: 1, message: `refused for ${password}` };
    const preview: MaintenancePreview = {
      summary: `Loads ${password}`,
      facts: [],
      refusal: `refused for ${password}`,
      note: `stale for ${password}`,
    };
    const page: KeyScanPage = {
      keys: [],
      cursor: "0",
      total: 0,
      types: {},
      skipped: { count: 1, reason: `skipped for ${password}` },
      readOutcome: { scope: "incomplete", endReason: `ended for ${password}`, provenLoss: [`lost for ${password}`] },
    };
    const refusal: ObjectEditRefusal = {
      refusal: "guard",
      sentence: `refused for ${password}`,
      code: `E${password}`,
      hint: `hint for ${password}`,
      at: { within: "none" },
    };
    const plan = editPlan({ revision: { check: "unavailable", reason: `unreadable for ${password}` } });
    const outcomes: ObjectEditOutcome[] = [
      { outcome: "refused", refusal, duration: 1 },
      {
        outcome: "conflict",
        conflict: "engine-refused-concurrent",
        sentence: `busy ${password}`,
        code: `X${password}`,
        duration: 1,
      },
      {
        outcome: "conflict",
        conflict: "object-changed",
        current: { text: "SELECT 2", language: "pgsql", truncated: { limit: 8, reason: `cut ${password}` } },
        duration: 1,
      },
      { outcome: "interrupted", committed: "unknown", sentence: `lost ${password}`, duration: 1 },
      { outcome: "applied", revision: { check: "unavailable", reason: `unreadable ${password}` }, duration: 1 },
    ];
    const before = structuredClone({ data, result, preview, page, refusal, plan, outcomes });
    scrubMonitoringData(scrubbed(scrub), data);
    scrubMaintenanceResult(scrubbed(scrub), result);
    scrubMaintenancePreview(scrubbed(scrub), preview);
    scrubKeyScanPage(scrubbed(scrub), page);
    readObjectEditRefusal(scrubbed(scrub), refusal);
    readObjectEditPlan(scrubbed(scrub), plan);
    for (const outcome of outcomes) readObjectEditOutcome(scrubbed(scrub), outcome);
    expect({ data, result, preview, page, refusal, plan, outcomes }).toEqual(before);

    const clean = providerTextScrub(connectionWith({ password: generated() }), "any");
    expect(scrubMonitoringData(scrubbed(clean), data)).toEqual(data);
    expect(scrubMaintenanceResult(scrubbed(clean), result)).toEqual(result);
    expect(scrubMaintenancePreview(scrubbed(clean), preview)).toEqual(preview);
    expect(scrubKeyScanPage(scrubbed(clean), page)).toEqual(page);
    expect(readObjectEditRefusal(scrubbed(clean), refusal)).toEqual(refusal);
    expect(readObjectEditPlan(scrubbed(clean), plan)).toEqual(plan);
    for (const outcome of outcomes) expect(readObjectEditOutcome(scrubbed(clean), outcome)).toEqual(outcome);
    expect(recordedProviderCode(clean, refusal.code)).toBe(refusal.code);
  });
});

describe("control 3.43: engineAuthor", () => {
  test("names a package's engine by its display name and its package", () => {
    const catalog = composeServerCatalog(
      [admittedFor("acme-author", admittedManifest("acmeauthor"), { version: "2.3.4" })],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const engine = catalog.engines.get("acmeauthor");
    if (engine === undefined) throw new Error("the catalog serves no acmeauthor");
    expect(engineAuthor(engine)).toBe(`${engine.displayName} provider, from the provider package acme-author 2.3.4`);
  });
});

describe("control 3.43: isStudioRefusal", () => {
  test("is true for the two classes only core constructs", () => {
    expect(isStudioRefusal(new ReadAllowanceExceededError("too many reads", "postgres"))).toBe(true);
    expect(isStudioRefusal(new StudioProfileRefusal("refused", "AGENT_CREDENTIAL_REQUIRED"))).toBe(true);
  });

  test("is false for a provider's refusal", () => {
    expect(isStudioRefusal(new ExecutionProfileError("refused", "READ_ROOTS_REQUIRED"))).toBe(false);
    expect(isStudioRefusal(new RefusedBeforeSendError("refused", "postgres"))).toBe(false);
    expect(isStudioRefusal("text")).toBe(false);
  });

  test("the core budget and time classes are Studio's, and a plain QueryError or TimeoutError is not", () => {
    const timeRefusal = new StudioTimeoutRefusal("did not answer in time", "postgres", 50);
    for (const Class of [StudioRowBudgetRefusal, StudioByteBudgetRefusal, StudioTimeBudgetRefusal]) {
      const budgetRefusal = new Class("refused by the budget", "postgres", "SELECT 1");
      expect(isStudioRefusal(budgetRefusal), Class.name).toBe(true);
      expect(budgetRefusal, Class.name).toBeInstanceOf(QueryError);
      expect(budgetRefusal.name, Class.name).toBe("QueryError");
      expect(budgetRefusal.query, Class.name).toBe("SELECT 1");
    }
    expect(isStudioRefusal(timeRefusal)).toBe(true);
    expect(isStudioRefusal(new QueryError("refused by the row budget", "postgres"))).toBe(false);
    expect(isStudioRefusal(new TimeoutError("did not answer in time", "postgres", 50))).toBe(false);
    expect(timeRefusal).toBeInstanceOf(TimeoutError);
    expect(timeRefusal.name).toBe("TimeoutError");
    expect(timeRefusal.timeout).toBe(50);
  });

  test("a provider's budget refusal classes are not Studio's", () => {
    for (const Class of [
      RowBudgetRefusal,
      ByteBudgetRefusal,
      TimeBudgetRefusal,
      CutValueRefusal,
      SerialisedResultRefusal,
    ]) {
      expect(isStudioRefusal(new Class("refused by the budget", "postgres", "SELECT 1")), Class.name).toBe(false);
    }
  });

  test("a StudioProfileRefusal keeps the name ExecutionProfileError", () => {
    const refusal = new StudioProfileRefusal("refused", "AGENT_CREDENTIAL_REQUIRED");
    expect(refusal).toBeInstanceOf(ExecutionProfileError);
    expect(refusal.name).toBe("ExecutionProfileError");
    expect(refusal.reasonCode).toBe("AGENT_CREDENTIAL_REQUIRED");
  });

  test("Studio's refusal of an offset is Studio's, and a provider's OffsetUnsupportedError is not", () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    expect(isStudioRefusal(new StudioOffsetRefusal(sentence, "sqlite"))).toBe(true);
    expect(isStudioRefusal(new OffsetUnsupportedError(sentence, "cassandra"))).toBe(false);
  });

  test("Studio's refusal of a level or a kind the object model does not state is Studio's, and a provider's QueryError is not", () => {
    const sentence = `refused ${crypto.randomUUID()}`;
    expect(isStudioRefusal(new StudioObjectModelRefusal(sentence))).toBe(true);
    expect(isStudioRefusal(new QueryError(sentence, "sqlite"))).toBe(false);
  });
});

describe("control 3.43: the error record", () => {
  /** A five-character credential shaped as a SQLSTATE: upper-case hex with a digit, generated at run time. */
  const sqlstateShaped = () =>
    `${Math.floor(Math.random() * 10)}${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`.toUpperCase();
  const password = sqlstateShaped();
  const scrub = providerTextScrub(connectionWith({ password }), "any");

  function withSqlstate<T extends QueryError | RefusedBeforeSendError>(error: T, sqlstate: string): T {
    error.sqlstate = sqlstate;
    return error;
  }

  test("a credential in an error's SQLSTATE withholds the error, and the record holds no sqlState", () => {
    expect(password).toMatch(/^(?=[A-Z]*\d)[0-9A-Z]{5}$/);
    const error = withSqlstate(new QueryError("relation does not exist", "postgres"), password);
    expect(withholdProviderError(scrub, error)).toBeInstanceOf(ProviderTextWithheldError);
    const record = errorRecord(scrub, error);
    expect(record).toEqual({ kind: "query", code: "QUERY_ERROR", outcome: "unknown" });
    expect(JSON.stringify(record)).not.toContain(password);
  });

  test("a withheld error's record keeps the error's kind, code and outcome", async () => {
    const connectFailure = new ConnectionError(`could not connect with ${password}`, "postgres");
    const raised = await connectPhase(() => Promise.reject(connectFailure)).catch((error: unknown) => error);
    expect(errorRecord(scrub, raised)).toEqual({
      kind: "connection",
      code: "CONNECTION_ERROR",
      outcome: "not-sent",
    });
    const refused = withSqlstate(new RefusedBeforeSendError("refused", "postgres"), password);
    expect(errorRecord(scrub, refused)).toEqual({
      kind: "refused-before-send",
      code: "QUERY_ERROR",
      outcome: "not-sent",
    });
    const statementFailure = new ConnectionError(`lost ${password}`, "postgres");
    expect(errorRecord(scrub, statementFailure).outcome).toBe("unknown");
  });

  test("the error given is never changed", () => {
    for (const error of [
      withSqlstate(new QueryError("relation does not exist", "postgres"), password),
      withSqlstate(new RefusedBeforeSendError(`refused ${password}`, "postgres"), password),
    ]) {
      const keys = Object.keys(error);
      const own = keys.map((key) => (error as unknown as Record<string, unknown>)[key]);
      errorRecord(scrub, error);
      expect(Object.keys(error)).toEqual(keys);
      expect(keys.map((key) => (error as unknown as Record<string, unknown>)[key])).toEqual(own);
    }
  });

  test("a SQLSTATE with no credential form is kept", () => {
    let kept = sqlstateShaped();
    while (kept === password) kept = sqlstateShaped();
    const error = withSqlstate(new QueryError("relation does not exist", "postgres"), kept);
    expect(withholdProviderError(scrub, error)).toBe(error);
    expect(errorRecord(scrub, error)).toEqual({
      kind: "query",
      code: "QUERY_ERROR",
      sqlState: kept,
      outcome: "unknown",
    });
  });
  test("an engine code a package's raised kind carried is in the record, and a credential in it withholds the error", () => {
    const engineCode = `E${crypto.randomUUID().slice(0, 8)}`;
    const carried = new QueryError("no such key");
    carried.engineCode = engineCode;
    expect(withholdProviderError(scrub, carried)).toBe(carried);
    expect(errorRecord(scrub, carried)).toEqual({ kind: "query", code: "QUERY_ERROR", engineCode, outcome: "unknown" });

    const holding = new QueryError("no such key");
    holding.engineCode = `E-${password}`;
    expect(withholdProviderError(scrub, holding)).toBeInstanceOf(ProviderTextWithheldError);
    const record = errorRecord(scrub, holding);
    expect(record).toEqual({ kind: "query", code: "QUERY_ERROR", outcome: "unknown" });
    expect(JSON.stringify(record)).not.toContain(password);
  });
});

describe("how much of a text that is still being written can be shown", () => {
  const scrubOf = (secret: string): ProviderTextScrub => ({ type: undefined, forms: secretForms([secret]) });
  const longestOf = ({ forms }: ProviderTextScrub) => Math.max(...forms.map(({ length }) => length));
  const segment = (claims: object) => Buffer.from(JSON.stringify(claims)).toString("base64url");
  const password = `S${crypto.randomUUID()}"é`;
  const token = `${segment({ alg: "none" })}.${segment({ sub: crypto.randomUUID() })}.${crypto.randomUUID()}`;

  test("a text whose end begins no form is free to its last character", () => {
    for (const secret of [
      password,
      token,
      Buffer.from(crypto.getRandomValues(new Uint8Array(2_250))).toString("base64"),
    ]) {
      const scrub = scrubOf(secret);
      for (const text of ["", "12.", "There are 12 orders.", "There are 12 orders. ".repeat(600)]) {
        expect(secretFreeLength(scrub, text)).toBe(text.length);
      }
    }
    expect(secretFreeLength({ type: undefined, forms: [] }, "C:\\new")).toBe(6);
  });

  test("a text that ends inside a form is held from the form's first character, whatever the length of the part", () => {
    const before = "The value is ";
    for (const secret of [password, token]) {
      const scrub = scrubOf(secret);
      // As written, base64 at three offsets, URL encoded, and the three segments of the token.
      expect(scrub.forms.length).toBeGreaterThanOrEqual(5);
      for (const form of scrub.forms) {
        for (let part = 1; part < form.length; part += 1) {
          expect(secretFreeLength(scrub, before + form.slice(0, part)), `${part} of ${form.length}`).toBe(
            before.length,
          );
        }
      }
    }
  });

  test("a tail with an escape or a control character is held for as many characters as the longest form has", () => {
    const scrub = scrubOf(password);
    const longest = longestOf(scrub);
    const before = "-".repeat(400);
    for (const less of ["\\dir", "\\u0041", "\u0001"]) {
      expect(secretFreeLength(scrub, before + less), JSON.stringify(less)).toBe(400 - longest);
      expect(secretFreeLength(scrub, `${before}${less}--`)).toBe(402 - longest);
      // Behind it stands as much as the longest form has, so no form can begin in it any more.
      const past = before + less + "-".repeat(longest);
      expect(secretFreeLength(scrub, past)).toBe(past.length);
    }
  });

  test("no form in a random text is free before it is whole, however the text is cut", () => {
    // Seeded, so a failure comes again. The few letters make parts of a form stand everywhere in the text.
    let state = 3_890;
    const next = (below: number) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    const letters = (count: number, of: string) => Array.from({ length: count }, () => of[next(of.length)]).join("");
    let looked = 0;
    for (let round = 0; round < 400; round += 1) {
      const scrub = scrubOf(letters(3 + next(10), "ab-é"));
      const form = scrub.forms[next(scrub.forms.length)] ?? "";
      const spelled =
        next(3) === 0
          ? [...form].map((c) => (next(2) ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)).join("")
          : form;
      const before = letters(next(60), "ab-é \n");
      const text = before + spelled + letters(next(30), "ab-é \n");
      for (let end = 0; end <= text.length; end += 1 + next(4)) {
        const part = text.slice(0, end);
        if (holdsSecretForm(part, scrub.forms)) break;
        // Every form that begins in this part and goes on after it, and the one that was put there in its spelling.
        const begins = scrub.forms.map((one) => text.indexOf(one)).filter((at) => at >= 0);
        const first = Math.min(before.length, ...begins);
        if (end > first) looked += 1;
        expect(secretFreeLength(scrub, part), `round ${round}, ${end} characters`).toBeLessThanOrEqual(first);
      }
    }
    expect(looked).toBeGreaterThan(400);
  });
});
