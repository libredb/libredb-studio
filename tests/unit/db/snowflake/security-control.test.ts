/**
 * The address policy is proven here on the provider's own connect path rather than in
 * `tests/unit/db/http/egress-policy-providers.test.ts`: that census connects each provider to a loopback listener by
 * the host `localhost`, while a Snowflake Account is always read into a Snowflake host, so a private address can
 * only come from DNS. The resolver is stubbed (the runner gives this file its own process, so the module mock reaches
 * no other test file): a PrivateLink host answering 10.0.0.5 is refused at the lookup, before any socket, and no name
 * is resolved by a real resolver. The provider is handed a blocking decision, which its origin and its node transport
 * are built with, while the variable is unset, so the refusal at the lookup shows the handed decision decided.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { LookupAddress } from "node:dns";
import { BLOCKS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { setEgressFlag } from "../../../helpers/egress-flag";

const realDns = { ...(await import("node:dns")) };
const lookups: string[] = [];
const PRIVATE_ANSWER: LookupAddress = { address: "10.0.0.5", family: 4 };
type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  addresses: LookupAddress[] | string,
  family?: number,
) => void;
const stubLookup = (hostname: string, options: unknown, callback?: LookupCallback) => {
  const done = (typeof options === "function" ? options : callback) as LookupCallback;
  lookups.push(hostname);
  const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
  if (all) done(null, [PRIVATE_ANSWER]);
  else done(null, PRIVATE_ANSWER.address, PRIVATE_ANSWER.family);
};
mock.module("node:dns", () => ({ ...realDns, lookup: stubLookup, default: { ...realDns, lookup: stubLookup } }));

const { DatabaseConfigError } = await import("@/lib/db/errors");
const { BLOCKED_HOST } = await import("@/lib/db/http/egress-policy");
const { SnowflakeProvider } = await import("@/lib/db/providers/sql/snowflake/index");

describe("the address policy on the Snowflake connect path", () => {
  const flag = "DB_HTTP_BLOCK_PRIVATE_HOSTS";
  const original = process.env[flag];

  afterEach(() => {
    setEgressFlag(original);
    lookups.length = 0;
  });

  test("a PrivateLink host resolving to a private address is refused at the lookup, before any socket", async () => {
    setEgressFlag(undefined);
    const provider = new SnowflakeProvider(
      {
        id: "blocked-snowflake",
        name: "Blocked Snowflake",
        type: "snowflake",
        host: "xy12345.us-east-1.privatelink",
        user: "studio_svc",
        role: "STUDIO_RO",
        authMethod: "pat",
        password: crypto.randomUUID(),
        createdAt: new Date(0),
      } as never,
      {},
      { egress: BLOCKS_PRIVATE_HOSTS },
    );
    const failure = await provider.connect().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toContain(BLOCKED_HOST);
    expect(lookups).toEqual(["xy12345.us-east-1.privatelink.snowflakecomputing.com"]);
    await provider.disconnect();
  });
});
