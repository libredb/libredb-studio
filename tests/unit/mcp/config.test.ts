/**
 * The MCP server's configuration (#246): the kill switch, the canonical URL, the token label and
 * the token lifetime, each read from process.env on every call. A problem names its variable and
 * the rule it broke, and never the configured value, which can carry credentials in its user info.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MCP_ENABLED_ENV,
  MCP_ENABLED_INVALID_MESSAGE,
  MCP_TOKEN_LABEL_ENV,
  MCP_TOKEN_TTL_DAYS_DEFAULT,
  MCP_TOKEN_TTL_DAYS_MAX,
  MCP_TOKEN_TTL_DAYS_ENV,
  MCP_URL_ENV,
  McpConfigError,
  isMcpHeldByGovernance,
  mcpChannelStatus,
  mcpHold,
  mcpSetInEnvironment,
  readMcpSwitch,
  readMcpTokenLabel,
  readMcpTokenTtlDays,
  readMcpUrl,
} from "@/lib/mcp/config";
import { MCP_PATH } from "@/lib/mcp/setting-rules";
import { launcherMcpUrl, MCP_DEFAULT_URL_ENV, type SettingSource, type UnknownReason } from "@/lib/settings/values";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import {
  NOTHING_FOR_MCP,
  type StoredTexts,
  useStoredSettings as setStoredSettings,
} from "../../helpers/stored-settings";

const NAMES = [
  MCP_ENABLED_ENV,
  MCP_URL_ENV,
  MCP_DEFAULT_URL_ENV,
  MCP_TOKEN_LABEL_ENV,
  MCP_TOKEN_TTL_DAYS_ENV,
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
];
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of NAMES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of NAMES) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const SWITCH_OFF = "LIBREDB_MCP_ENABLED is off: set it to true, on or 1 to enable MCP";
const URL_UNSET =
  "LIBREDB_MCP_URL is not set: set it to the address clients use, such as https://studio.example.com/api/mcp";
const URL_NOT_ABSOLUTE =
  "LIBREDB_MCP_URL is not an absolute URL: set it to the address clients use, such as https://studio.example.com/api/mcp";
const LABEL_UNSET =
  "LIBREDB_MCP_TOKEN_LABEL is not set: set it to any value, and change it to revoke every MCP token at once";
const TTL_INVALID = "LIBREDB_MCP_TOKEN_TTL_DAYS must be a whole number of days from 1 to 365";
const GOVERNANCE_HOLD =
  "GOVERNANCE_SOURCE is set: this version of Studio does not run MCP under governance, so MCP stays off whatever LIBREDB_MCP_ENABLED says";

describe("LIBREDB_MCP_ENABLED", () => {
  test("is off when unset", () => {
    expect(readMcpSwitch()).toEqual({ state: "off" });
  });

  test.each(["true", "on", "1", " TRUE ", "On"])("%p turns MCP on", (value) => {
    process.env[MCP_ENABLED_ENV] = value;
    expect(readMcpSwitch()).toEqual({ state: "on" });
  });

  test.each(["false", "off", "0", "", "   "])("%p leaves MCP off", (value) => {
    process.env[MCP_ENABLED_ENV] = value;
    expect(readMcpSwitch()).toEqual({ state: "off" });
  });

  test.each(["yes", "enabled", "2"])("%p is an unrecognized value, never a default", (value) => {
    process.env[MCP_ENABLED_ENV] = value;
    expect(readMcpSwitch()).toEqual({ state: "invalid", raw: value });
  });

  test("is read on every call, so a change is seen by the next request", () => {
    process.env[MCP_ENABLED_ENV] = "true";
    expect(readMcpSwitch().state).toBe("on");
    process.env[MCP_ENABLED_ENV] = "off";
    expect(readMcpSwitch().state).toBe("off");
  });
});

describe("LIBREDB_MCP_URL", () => {
  test("must end in the endpoint's own path", () => {
    expect(MCP_PATH).toBe("/api/mcp");
  });

  test("is canonicalized to origin plus path, a base path included", () => {
    process.env[MCP_URL_ENV] = "  https://MCP-Host.test:443/tools/libredb/api/mcp  ";
    expect(readMcpUrl()).toEqual({ ok: true, value: "https://mcp-host.test/tools/libredb/api/mcp" });
  });

  test("keeps a port that is not the scheme's default", () => {
    process.env[MCP_URL_ENV] = "http://127.0.0.1:3000/api/mcp";
    expect(readMcpUrl()).toEqual({ ok: true, value: "http://127.0.0.1:3000/api/mcp" });
  });

  test("unset or blank names the variable and an example", () => {
    expect(readMcpUrl()).toEqual({ ok: false, problem: URL_UNSET });
    process.env[MCP_URL_ENV] = "   ";
    expect(readMcpUrl()).toEqual({ ok: false, problem: URL_UNSET });
  });

  test.each([
    ["mcp-host.test/api/mcp", URL_NOT_ABSOLUTE],
    ["ftp://mcp-host.test/api/mcp", "LIBREDB_MCP_URL must use http or https"],
    ["https://mcp-host.test/api/mcp?next=1", "LIBREDB_MCP_URL must not carry a query or a fragment"],
    ["https://mcp-host.test/api/mcp#part", "LIBREDB_MCP_URL must not carry a query or a fragment"],
    ["https://mcp-host.test/api/mcp/", "LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash"],
    ["https://mcp-host.test/xapi/mcp", "LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash"],
  ])("%p is refused, and the problem does not repeat the value", (value, problem) => {
    process.env[MCP_URL_ENV] = value;
    expect(readMcpUrl()).toEqual({ ok: false, problem });
    expect(problem).not.toContain("mcp-host.test");
  });

  test("a URL with user info is refused without quoting any part of it", () => {
    // Built from parts with a password generated at run time, so the file holds no credential for a secret scanner to flag.
    const credentialed = new URL("https://mcp-host.test/api/mcp");
    credentialed.username = "someone";
    credentialed.password = crypto.randomUUID();
    process.env[MCP_URL_ENV] = credentialed.href;
    const reading = readMcpUrl();
    expect(reading).toEqual({ ok: false, problem: "LIBREDB_MCP_URL must not carry a user name or password" });
    for (const part of ["someone", credentialed.password, "mcp-host.test"])
      expect(JSON.stringify(reading)).not.toContain(part);
  });
});

describe("the launcher's address", () => {
  const LAUNCHER_URL = "http://127.0.0.1:3000/api/mcp";

  test("is none when the launcher gave none, or a blank one", () => {
    expect(launcherMcpUrl()).toBeNull();
    process.env[MCP_DEFAULT_URL_ENV] = "   ";
    expect(launcherMcpUrl()).toBeNull();
    expect(readMcpUrl()).toEqual({ ok: false, problem: URL_UNSET });
  });

  test("without LIBREDB_MCP_URL, or with a blank one, the launcher's address is taken", () => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
    expect(readMcpUrl()).toEqual({ ok: true, value: LAUNCHER_URL });
    process.env[MCP_URL_ENV] = "   ";
    expect(readMcpUrl()).toEqual({ ok: true, value: LAUNCHER_URL });
  });

  test("LIBREDB_MCP_URL wins over the launcher's address", () => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    expect(readMcpUrl()).toEqual({ ok: true, value: "https://mcp-host.test/api/mcp" });
  });

  test("an unusable LIBREDB_MCP_URL is refused by name and not replaced", () => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp/";
    expect(readMcpUrl()).toEqual({
      ok: false,
      problem: "LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash",
    });
  });
});

describe("LIBREDB_MCP_TOKEN_LABEL", () => {
  test("has no default: unset or blank is a problem", () => {
    expect(readMcpTokenLabel()).toEqual({ ok: false, problem: LABEL_UNSET });
    process.env[MCP_TOKEN_LABEL_ENV] = "  ";
    expect(readMcpTokenLabel()).toEqual({ ok: false, problem: LABEL_UNSET });
  });

  test("is any non-empty value, trimmed", () => {
    process.env[MCP_TOKEN_LABEL_ENV] = "  rotation-two  ";
    expect(readMcpTokenLabel()).toEqual({ ok: true, value: "rotation-two" });
  });
});

describe("LIBREDB_MCP_TOKEN_TTL_DAYS", () => {
  test("defaults to 30 days and allows at most 365", () => {
    expect(MCP_TOKEN_TTL_DAYS_DEFAULT).toBe(30);
    expect(MCP_TOKEN_TTL_DAYS_MAX).toBe(365);
    expect(readMcpTokenTtlDays()).toEqual({ ok: true, value: 30 });
  });

  test.each([
    ["1", 1],
    [" 365 ", 365],
    ["7", 7],
  ])("%p is %p days", (value, days) => {
    process.env[MCP_TOKEN_TTL_DAYS_ENV] = value;
    expect(readMcpTokenTtlDays()).toEqual({ ok: true, value: days });
  });

  test.each(["0", "366", "abc", "1.5", "-3", "7d"])("%p is refused", (value) => {
    process.env[MCP_TOKEN_TTL_DAYS_ENV] = value;
    expect(readMcpTokenTtlDays()).toEqual({ ok: false, problem: TTL_INVALID });
  });
});

describe("the channel status", () => {
  test("of a default deployment is off and lists what enabling it needs", () => {
    expect(mcpChannelStatus()).toEqual({
      state: "off",
      problems: [SWITCH_OFF, URL_UNSET, LABEL_UNSET],
      url: null,
      tokenTtlDays: 30,
    });
  });

  test("is ready when the switch is on and the URL and the label are usable", () => {
    process.env[MCP_ENABLED_ENV] = "on";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    expect(mcpChannelStatus()).toEqual({
      state: "ready",
      problems: [],
      url: "https://mcp-host.test/api/mcp",
      tokenTtlDays: 30,
    });
  });

  test("is misconfigured by an unrecognized switch value, named first", () => {
    process.env[MCP_ENABLED_ENV] = "yes";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    expect(mcpChannelStatus()).toEqual({
      state: "misconfigured",
      problems: [MCP_ENABLED_INVALID_MESSAGE],
      url: "https://mcp-host.test/api/mcp",
      tokenTtlDays: 30,
    });
  });

  test("is misconfigured by an unusable URL or lifetime while the switch is on", () => {
    process.env[MCP_ENABLED_ENV] = "true";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp/";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    process.env[MCP_TOKEN_TTL_DAYS_ENV] = "0";
    expect(mcpChannelStatus()).toEqual({
      state: "misconfigured",
      problems: ["LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash", TTL_INVALID],
      url: null,
      tokenTtlDays: null,
    });
  });
});

/**
 * Governance mode holds MCP off in this version (docs/GOVERNANCE.md): the switch answers off whatever the environment
 * says, so the route and the token endpoint behave as on a server where MCP is switched off. The boot preflight
 * refuses LIBREDB_MCP_ENABLED switched on, and these hold for an environment changed after boot.
 */
describe("the governance hold", () => {
  test("is not in force without governance, so the switch alone decides", () => {
    expect(isMcpHeldByGovernance()).toBe(false);
    process.env.GOVERNANCE_SOURCE = "";
    expect(isMcpHeldByGovernance()).toBe(false);
    process.env[MCP_ENABLED_ENV] = "true";
    expect(readMcpSwitch()).toEqual({ state: "on" });
  });

  test.each(["postgres", "postgress"])("GOVERNANCE_SOURCE=%p holds MCP off, an unknown value included", (value) => {
    process.env.GOVERNANCE_SOURCE = value;
    expect(isMcpHeldByGovernance()).toBe(true);
  });

  test("under governance readMcpSwitch answers off although LIBREDB_MCP_ENABLED is true", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    for (const value of ["true", "on", "1", "yes"]) {
      process.env[MCP_ENABLED_ENV] = value;
      expect(readMcpSwitch(), value).toEqual({ state: "off" });
    }
  });

  test("under governance the channel is off and names the hold alone, because no other setting enables it", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env[MCP_ENABLED_ENV] = "true";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    expect(mcpChannelStatus()).toEqual({ state: "off", problems: [GOVERNANCE_HOLD], url: null, tokenTtlDays: null });
  });
});

describe("the Kubernetes access review hold", () => {
  const ACCESS_REVIEW_HOLD =
    "KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run MCP under the Kubernetes access review, so MCP stays off whatever LIBREDB_MCP_ENABLED says";

  test.each(["on", "enabled"])("KUBERNETES_ACCESS_REVIEW=%p holds MCP off, an unknown value included", (value) => {
    process.env.KUBERNETES_ACCESS_REVIEW = value;
    for (const switched of ["true", "on", "1"]) {
      process.env[MCP_ENABLED_ENV] = switched;
      expect(readMcpSwitch(), switched).toEqual({ state: "off" });
    }
  });

  test("the channel is off and names the review's hold alone", () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    process.env[MCP_ENABLED_ENV] = "true";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    expect(mcpChannelStatus()).toEqual({ state: "off", problems: [ACCESS_REVIEW_HOLD], url: null, tokenTtlDays: null });
  });

  test("with the review off, MCP answers its switch as before", () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "off";
    process.env[MCP_ENABLED_ENV] = "true";
    expect(readMcpSwitch()).toEqual({ state: "on" });
  });
});

describe("McpConfigError", () => {
  test("carries every problem and joins them in its message", () => {
    const error = new McpConfigError([URL_UNSET, LABEL_UNSET]);
    expect(error.problems).toEqual([URL_UNSET, LABEL_UNSET]);
    expect(error.message).toBe(`${URL_UNSET}; ${LABEL_UNSET}`);
    expect(error.name).toBe("McpConfigError");
  });
});

// openshift sign-in mode, and an unknown mode value, hold MCP off whatever its switch says: an MCP token cannot carry
// the user's cluster sign-in, which every request is reviewed with.
describe("the openshift sign-in hold", () => {
  const SIGN_IN_HOLD =
    "NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run MCP with OpenShift sign-in, so MCP stays off whatever LIBREDB_MCP_ENABLED says";
  const savedMode = process.env.NEXT_PUBLIC_AUTH_PROVIDER;

  afterEach(() => {
    if (savedMode === undefined) delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    else process.env.NEXT_PUBLIC_AUTH_PROVIDER = savedMode;
  });

  test.each(["openshift", "OpenShift"])("NEXT_PUBLIC_AUTH_PROVIDER=%p holds MCP off with both switches on", (mode) => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = mode;
    process.env[MCP_ENABLED_ENV] = "true";
    process.env[MCP_URL_ENV] = "https://mcp-host.test/api/mcp";
    process.env[MCP_TOKEN_LABEL_ENV] = "label-one";
    expect(readMcpSwitch()).toEqual({ state: "off" });
    expect(mcpChannelStatus()).toEqual({ state: "off", problems: [SIGN_IN_HOLD], url: null, tokenTtlDays: null });
  });

  test("the review's hold is named when the review is on as well", () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    process.env[MCP_ENABLED_ENV] = "true";
    expect(mcpChannelStatus().problems[0]).toStartWith("KUBERNETES_ACCESS_REVIEW is on");
  });

  test.each(["local", "oidc"])("NEXT_PUBLIC_AUTH_PROVIDER=%p answers the switch as before", (mode) => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = mode;
    process.env[MCP_ENABLED_ENV] = "true";
    expect(readMcpSwitch()).toEqual({ state: "on" });
  });
});

describe("whether the environment holds the address and the token label", () => {
  const URL = "https://studio.example/api/mcp";
  const LABEL = "a-label-in-words";

  test.each([
    ["both", URL, LABEL, true],
    ["an address that is unusable, and a label", "https://studio.example/elsewhere", LABEL, true],
    ["only the address", URL, undefined, false],
    ["only the label", undefined, LABEL, false],
    ["a blank address", "   ", LABEL, false],
    ["a blank label", URL, "   ", false],
    ["neither", undefined, undefined, false],
  ])("with %s", (_name, url, label, expected) => {
    if (url !== undefined) process.env[MCP_URL_ENV] = url;
    if (label !== undefined) process.env[MCP_TOKEN_LABEL_ENV] = label;
    expect(mcpSetInEnvironment()).toBe(expected);
  });

  test("the launcher's address is not one the environment holds", () => {
    process.env[MCP_DEFAULT_URL_ENV] = URL;
    process.env[MCP_TOKEN_LABEL_ENV] = LABEL;
    expect(readMcpUrl()).toMatchObject({ ok: true });
    expect(mcpSetInEnvironment()).toBe(false);
  });
});

describe("the hold", () => {
  const MODE = "NEXT_PUBLIC_AUTH_PROVIDER";
  const savedMode = process.env[MODE];

  afterEach(() => {
    if (savedMode === undefined) delete process.env[MODE];
    else process.env[MODE] = savedMode;
  });

  test("is none on a server that keeps MCP off for no reason but its switch", () => {
    for (const mode of ["local", "oidc"]) {
      process.env[MODE] = mode;
      expect(mcpHold()).toBeNull();
    }
  });

  test.each([
    ["governance", { GOVERNANCE_SOURCE: "postgres" }, "GOVERNANCE_SOURCE"],
    [
      "governance before the review",
      { GOVERNANCE_SOURCE: "postgres", KUBERNETES_ACCESS_REVIEW: "on" },
      "GOVERNANCE_SOURCE",
    ],
    ["the review", { KUBERNETES_ACCESS_REVIEW: "on" }, "KUBERNETES_ACCESS_REVIEW"],
    [
      "the review in openshift mode",
      { KUBERNETES_ACCESS_REVIEW: "on", [MODE]: "openshift" },
      "KUBERNETES_ACCESS_REVIEW",
    ],
    ["openshift mode", { [MODE]: "openshift" }, MODE],
    ["a mode Studio does not know", { [MODE]: "elsewhere" }, MODE],
  ])(
    "%s names its variable, with the problem of the status",
    (_name, environment: Record<string, string>, variable) => {
      Object.assign(process.env, { [MODE]: "local", ...environment });
      const hold = mcpHold();
      expect(hold?.variable as string | undefined).toBe(variable);
      expect(hold?.problem).toStartWith(`${variable} is `);
      expect(mcpChannelStatus().problems).toEqual([hold?.problem ?? "none"]);
    },
  );
});

describe("the stored settings", () => {
  const STORED_URL = "https://stored.test/api/mcp";
  const LAUNCHER_URL = "http://127.0.0.1:3000/api/mcp";
  let remove = () => {};
  const store = (stored: StoredTexts | UnknownReason): void => {
    remove();
    remove = setStoredSettings(typeof stored === "string" ? stored : { ...NOTHING_FOR_MCP, ...stored });
  };

  afterEach(() => {
    remove();
    remove = () => {};
  });

  // Each reader: its variable, a text of the environment and one of the store, and what it answers for each and for none.
  const CASES: ReadonlyArray<
    [
      name: (typeof NAMES)[number],
      read: (source?: SettingSource) => unknown,
      texts: [string, string],
      answers: unknown[],
    ]
  > = [
    [MCP_ENABLED_ENV, readMcpSwitch, ["false", "true"], [{ state: "off" }, { state: "on" }, { state: "off" }]],
    [
      MCP_URL_ENV,
      readMcpUrl,
      ["https://environment.test/api/mcp", STORED_URL],
      [
        { ok: true, value: "https://environment.test/api/mcp" },
        { ok: true, value: STORED_URL },
        { ok: false, problem: URL_UNSET },
      ],
    ],
    [
      MCP_TOKEN_LABEL_ENV,
      readMcpTokenLabel,
      ["label-one", "label-two"],
      [
        { ok: true, value: "label-one" },
        { ok: true, value: "label-two" },
        { ok: false, problem: LABEL_UNSET },
      ],
    ],
    [
      MCP_TOKEN_TTL_DAYS_ENV,
      readMcpTokenTtlDays,
      ["7", "90"],
      [
        { ok: true, value: 7 },
        { ok: true, value: 90 },
        { ok: true, value: 30 },
      ],
    ],
  ];

  test.each(CASES)("%s comes from the environment, then the store, then its default", (name, read, texts, answers) => {
    const [inEnvironment, inStore] = texts;
    const [fromEnvironment, fromStore, fromNeither] = answers;
    store({ [name]: inStore });
    process.env[name] = inEnvironment;
    expect(read()).toEqual(fromEnvironment);
    process.env[name] = "   ";
    expect(read()).toEqual(fromStore);
    delete process.env[name];
    expect(read()).toEqual(fromStore);
    store({});
    expect(read()).toEqual(fromNeither);
  });

  test.each(CASES)("%s can be asked of another source than the settings in force", (name, read, texts, answers) => {
    store({ [name]: texts[0] });
    expect(read(() => ({ from: "store", text: texts[1] }))).toEqual(answers[1]);
  });

  test("a stored address comes before the launcher's, and one that is not known is not replaced by it", () => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
    store({ [MCP_URL_ENV]: STORED_URL });
    expect(readMcpUrl()).toEqual({ ok: true, value: STORED_URL });
    store({});
    expect(readMcpUrl()).toEqual({ ok: true, value: LAUNCHER_URL });
    store("refused");
    expect(readMcpUrl()).toEqual({
      ok: false,
      problem: unknownSettingSentence(MCP_URL_ENV, "refused"),
      unknown: { name: MCP_URL_ENV, reason: "refused" },
    });
  });

  test("an unusable stored address is refused with the reader's own problem, and not replaced", () => {
    process.env[MCP_DEFAULT_URL_ENV] = LAUNCHER_URL;
    store({ [MCP_URL_ENV]: `${STORED_URL}/` });
    expect(readMcpUrl()).toEqual({
      ok: false,
      problem: "LIBREDB_MCP_URL must end in /api/mcp, with no trailing slash",
    });
  });

  test("MCP is ready with everything in the store", () => {
    store({ [MCP_ENABLED_ENV]: "true", [MCP_URL_ENV]: STORED_URL, [MCP_TOKEN_LABEL_ENV]: "label-one" });
    expect(mcpChannelStatus()).toEqual({ state: "ready", problems: [], url: STORED_URL, tokenTtlDays: 30 });
  });

  test("the status can be asked of another source", () => {
    const texts: Partial<Record<string, string>> = {
      [MCP_ENABLED_ENV]: "true",
      [MCP_URL_ENV]: STORED_URL,
      [MCP_TOKEN_LABEL_ENV]: "label-one",
      [MCP_TOKEN_TTL_DAYS_ENV]: "90",
    };
    const status = mcpChannelStatus((name) => ({ from: "store", text: texts[name] ?? "" }));
    expect(status).toEqual({ state: "ready", problems: [], url: STORED_URL, tokenTtlDays: 90 });
  });

  test.each([
    [
      "unread",
      "Studio could not read its stored settings, so it does not know LIBREDB_MCP_ENABLED, LIBREDB_MCP_URL, LIBREDB_MCP_TOKEN_LABEL and LIBREDB_MCP_TOKEN_TTL_DAYS. Try again in a moment.",
    ],
    [
      "refused",
      "The stored settings are not in force, so Studio does not know LIBREDB_MCP_ENABLED, LIBREDB_MCP_URL, LIBREDB_MCP_TOKEN_LABEL and LIBREDB_MCP_TOKEN_TTL_DAYS. An administrator decides about them on Admin, Settings.",
    ],
    [
      "invalid",
      "The stored values of LIBREDB_MCP_ENABLED, LIBREDB_MCP_URL, LIBREDB_MCP_TOKEN_LABEL and LIBREDB_MCP_TOKEN_TTL_DAYS cannot be used. An administrator can change them on Admin, Settings.",
    ],
  ] as const)("no stored setting is known (%s): one problem names them all", (reason, problem) => {
    store(reason);
    expect(readMcpSwitch()).toEqual({ state: "unknown", reason });
    expect(mcpChannelStatus()).toEqual({ state: "unknown", problems: [problem], url: null, tokenTtlDays: null });
  });

  test("settings that are not known for different reasons have a problem for each, behind the known problems", () => {
    store({
      [MCP_ENABLED_ENV]: { unknown: "unread" },
      [MCP_TOKEN_LABEL_ENV]: { unknown: "invalid" },
      [MCP_TOKEN_TTL_DAYS_ENV]: { unknown: "unread" },
    });
    expect(mcpChannelStatus().problems).toEqual([
      URL_UNSET,
      "Studio could not read its stored settings, so it does not know LIBREDB_MCP_ENABLED and LIBREDB_MCP_TOKEN_TTL_DAYS. Try again in a moment.",
      unknownSettingSentence(MCP_TOKEN_LABEL_ENV, "invalid"),
    ]);
  });

  test.each([MCP_URL_ENV, MCP_TOKEN_LABEL_ENV, MCP_TOKEN_TTL_DAYS_ENV] as const)(
    "with the switch on, %s that is not known leaves MCP misconfigured",
    (name) => {
      const known = { [MCP_ENABLED_ENV]: "true", [MCP_URL_ENV]: STORED_URL, [MCP_TOKEN_LABEL_ENV]: "label-one" };
      store({ ...known, [name]: { unknown: "invalid" } });
      expect(mcpChannelStatus()).toMatchObject({
        state: "misconfigured",
        problems: [unknownSettingSentence(name, "invalid")],
      });
    },
  );

  test("a problem that only waits for the store is told from one that somebody has to fix", () => {
    const known = { [MCP_ENABLED_ENV]: "true", [MCP_URL_ENV]: STORED_URL };
    store({ ...known, [MCP_TOKEN_LABEL_ENV]: { unknown: "unread" } });
    expect(mcpChannelStatus()).toMatchObject({ state: "misconfigured", isUnread: true });
    store({ ...known, [MCP_TOKEN_LABEL_ENV]: { unknown: "invalid" } });
    expect(mcpChannelStatus().isUnread).toBeUndefined();
    store({ [MCP_ENABLED_ENV]: "true", [MCP_TOKEN_LABEL_ENV]: { unknown: "unread" } });
    expect(mcpChannelStatus().isUnread).toBeUndefined();
  });

  test("a hold comes before the stored switch", () => {
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    // The store is given nothing, so a reader that asked it would throw.
    remove = setStoredSettings({});
    expect(readMcpSwitch()).toEqual({ state: "off" });
    expect(mcpChannelStatus().state).toBe("off");
  });

  test("the address and the label of the store are not in the environment", () => {
    store({ [MCP_URL_ENV]: STORED_URL, [MCP_TOKEN_LABEL_ENV]: "label-one" });
    expect(mcpSetInEnvironment()).toBe(false);
  });
});
