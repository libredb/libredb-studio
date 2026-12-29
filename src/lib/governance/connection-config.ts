/**
 * The configs of Studio's two connections to `GOVERNANCE_POSTGRES_URL` (docs/GOVERNANCE.md#operating-notes): the
 * connection Studio decides (`@/lib/pg-ssl`) and the options it sets beside it. The pool (`./db`) and the listener
 * (`./listener`) connect with them, and the boot preflight (`./preflight`) calls both builders first, so a URL either
 * refuses stops the boot.
 *
 * The module imports only types from `pg`: the preflight runs on every boot, also with governance off, and does not load
 * the driver (tests/unit/governance-proxy-boundary.test.ts).
 */
import type { ClientConfig, PoolConfig } from "pg";
import { pgConnection } from "@/lib/pg-ssl";
import { governancePostgresUrl } from "./config";

/** The pool options docs/GOVERNANCE.md#operating-notes states: a URL that sets one of them is refused. */
const POOL_OPTIONS = {
  max: 4,
  connectionTimeoutMillis: 5000,
  query_timeout: 15000,
  statement_timeout: 10000,
  keepAlive: true,
  application_name: "libredb-studio-governance",
} as const;

/** The options of the listener's connection: a URL that sets one of them is refused. */
const LISTENER_OPTIONS = {
  keepAlive: true,
  connectionTimeoutMillis: 5000,
  application_name: "libredb-studio-governance-listener",
} as const;

export function governancePoolConfig(): PoolConfig {
  return pgConnection("GOVERNANCE_POSTGRES_URL", governancePostgresUrl(), POOL_OPTIONS);
}

export function governanceListenerConfig(): ClientConfig {
  return pgConnection("GOVERNANCE_POSTGRES_URL", governancePostgresUrl(), LISTENER_OPTIONS);
}
