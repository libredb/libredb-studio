/** Which variable keeps a value saved on the page out of force, and what is said of it (src/lib/settings/locks.ts). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import { EDITABLE_SETTINGS, SETTINGS } from "@/lib/settings/definitions";
import { lockFor, lockOf, locksFor } from "@/lib/settings/locks";
import { setEgressFlag } from "../../../helpers/egress-flag";

const environment = { ...process.env };
const SWITCHES = ["LIBREDB_MCP_ENABLED", "LIBREDB_AGENT_ENABLED", "LIBREDB_AI_ON_USER_CONNECTIONS"] as const;
const HOLDS = { GOVERNANCE_SOURCE: "postgres", KUBERNETES_ACCESS_REVIEW: "on", NEXT_PUBLIC_AUTH_PROVIDER: "openshift" };

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  setEgressFlag(undefined);
});

afterEach(() => {
  process.env = { ...environment };
  setEgressFlag(process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS);
});

test("nothing is locked in an empty environment", () => {
  for (const name of EDITABLE_SETTINGS.keys()) expect(lockFor(name), name).toBeNull();
});

test.each([
  ["GOVERNANCE_SOURCE", "postgres", "GOVERNANCE_SOURCE is set"],
  ["KUBERNETES_ACCESS_REVIEW", "on", "KUBERNETES_ACCESS_REVIEW is on"],
  [
    "NEXT_PUBLIC_AUTH_PROVIDER",
    "openshift",
    "NEXT_PUBLIC_AUTH_PROVIDER is set to a sign-in mode other than local and oidc",
  ],
])(
  "%s=%s locks the switches of the agent, of users' connections and of MCP, and nothing else",
  (variable, value, words) => {
    process.env[variable] = value;
    for (const name of EDITABLE_SETTINGS.keys()) {
      const held = SWITCHES.some((held) => held === name);
      expect(locksFor(name), name).toMatchObject(held ? [{ variable, words }] : []);
    }
  },
);

test.each([...EDITABLE_SETTINGS.keys()])("%s is locked by its own variable before any other", (name) => {
  process.env.KUBERNETES_ACCESS_REVIEW = "on";
  setEgressFlag("true");
  process.env[name] = "a value";
  expect(lockFor(name)).toMatchObject({ variable: name, words: `${name} is set` });
  expect(lockOf(name)).toBe(name);
});

test("the model's key and the private network guard each have their word", () => {
  setEgressFlag("true");
  const guard = { variable: "DB_HTTP_BLOCK_PRIVATE_HOSTS", words: "DB_HTTP_BLOCK_PRIVATE_HOSTS is on" };
  expect(lockFor("LLM_API_URL")).toMatchObject(guard);
  process.env.LLM_API_KEY = "a value";
  for (const name of ["LLM_API_URL", "LLM_PROVIDER"] as const) {
    expect(lockFor(name)).toMatchObject({ variable: "LLM_API_KEY", words: "LLM_API_KEY is set" });
  }
});

test("all locks of a setting are told in their order, and the first of them is the one it is locked by", () => {
  const names = (name: Parameters<typeof locksFor>[0]) => locksFor(name).map(({ variable }) => variable);
  setEgressFlag("true");
  process.env.LLM_API_KEY = "a value";
  process.env.LLM_API_URL = "a value";
  expect(names("LLM_API_URL")).toEqual(["LLM_API_URL", "LLM_API_KEY", "DB_HTTP_BLOCK_PRIVATE_HOSTS"]);
  process.env.GOVERNANCE_SOURCE = "postgres";
  process.env.KUBERNETES_ACCESS_REVIEW = "on";
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
  for (const name of SWITCHES) {
    const holds = ["GOVERNANCE_SOURCE", "KUBERNETES_ACCESS_REVIEW", "NEXT_PUBLIC_AUTH_PROVIDER"];
    expect(names(name)).toEqual(holds);
    process.env[name] = "a value";
    expect(names(name)).toEqual([name, ...holds]);
    expect(lockOf(name)).toBe(name);
  }
});

test("the switch for users' connections is locked by exactly the holds that keep the agent and MCP off them", () => {
  const unmetBy = {
    GOVERNANCE_SOURCE: "GOVERNANCE_HOLD",
    KUBERNETES_ACCESS_REVIEW: "ACCESS_REVIEW_HOLD",
    NEXT_PUBLIC_AUTH_PROVIDER: "SIGN_IN_MODE_HOLD",
  };
  const variables = Object.keys(HOLDS) as (keyof typeof HOLDS)[];
  for (let chosen = 0; chosen < 2 ** variables.length; chosen += 1) {
    for (const [index, variable] of variables.entries()) {
      if (chosen & (2 ** index)) process.env[variable] = HOLDS[variable];
      else delete process.env[variable];
    }
    const locks = locksFor("LIBREDB_AI_ON_USER_CONNECTIONS").map(
      ({ variable }) => unmetBy[variable as keyof typeof unmetBy],
    );
    const holds = ownConnectionsAvailability().unmet.filter((code) => code.endsWith("_HOLD"));
    expect(locks, `${chosen}`).toEqual(holds as typeof locks);
  }
});
