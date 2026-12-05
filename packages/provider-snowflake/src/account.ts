/**
 * The Snowflake API origin: `https://<host>:443`, built by the provider itself from the Account field's reading, so a
 * connection or a paste can never point the bearer token at another host.
 *
 * Every check is `checkSnowflakeAccount`'s in `account-host.ts`, the one the seed check reads too (SF-025): an account
 * URL with a port other than 443, a path, a query, a fragment or userinfo, an IPv4 literal as the identifier, and a
 * label or host a DNS name cannot hold. Every refusal is the Account format sentence, raised before any socket, and
 * never repeats the text, since a pasted URL can carry a token. The SDK's `httpOrigin` then holds the host to the shared
 * host rules, which the reading already met, so its refusal is never reached. No address literal is read here: the
 * reading admits none, and every socket the package opens is checked by the lookup of its call's socket egress
 * service.
 */
import { type HttpOrigin, httpOrigin } from "@libredb/provider-sdk/net";
import { checkSnowflakeAccount, SNOWFLAKE_FIELD_SENTENCES } from "./account-host";
import { SnowflakeError } from "./errors";

export interface SnowflakeEndpoint {
  readonly origin: HttpOrigin;
  readonly host: string;
  /** The JWT account claim: the identifier's first label, upper-cased. */
  readonly accountClaim: string;
}

/** The origin, host and account claim of the Account field, or a `config` refusal before any socket. */
export function snowflakeEndpoint(account: unknown): SnowflakeEndpoint {
  if (typeof account !== "string") throw new SnowflakeError("config", SNOWFLAKE_FIELD_SENTENCES.accountEmpty);
  const reading = checkSnowflakeAccount(account);
  if (!reading.ok) throw new SnowflakeError("config", reading.refusal);
  const { host, accountClaim } = reading;
  return { origin: httpOrigin("https", host, 443, configRefusal), host, accountClaim };
}

/** The SDK origin builder's refusal as this package's `config` error. */
function configRefusal(message: string): SnowflakeError {
  return new SnowflakeError("config", message);
}
