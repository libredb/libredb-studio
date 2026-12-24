/** Which variable keeps a value saved on the page out of force, and what is said of it (src/lib/settings/locks.ts). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { EDITABLE_SETTINGS, SETTINGS } from "@/lib/settings/definitions";
import { lockFor, lockOf } from "@/lib/settings/locks";
import { setEgressFlag } from "../../../helpers/egress-flag";

const environment = { ...process.env };
const SWITCHES = ["LIBREDB_MCP_ENABLED", "LIBREDB_AGENT_ENABLED"] as const;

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
])("%s=%s locks the switches of the agent and of MCP, and nothing else", (variable, value, words) => {
  process.env[variable] = value;
  for (const name of EDITABLE_SETTINGS.keys()) {
    const held = SWITCHES.some((held) => held === name);
    expect(lockFor(name), name).toEqual(held ? { variable, words } : null);
  }
});

test.each([...EDITABLE_SETTINGS.keys()])("%s is locked by its own variable before any other", (name) => {
  process.env.KUBERNETES_ACCESS_REVIEW = "on";
  setEgressFlag("true");
  process.env[name] = "a value";
  expect(lockFor(name)).toEqual({ variable: name, words: `${name} is set` });
  expect(lockOf(name)).toBe(name);
});

test("the model's key and the private network guard each have their word", () => {
  setEgressFlag("true");
  const guard = { variable: "DB_HTTP_BLOCK_PRIVATE_HOSTS", words: "DB_HTTP_BLOCK_PRIVATE_HOSTS is on" };
  expect(lockFor("LLM_API_URL")).toEqual(guard);
  process.env.LLM_API_KEY = "a value";
  for (const name of ["LLM_API_URL", "LLM_PROVIDER"] as const) {
    expect(lockFor(name)).toEqual({ variable: "LLM_API_KEY", words: "LLM_API_KEY is set" });
  }
});
