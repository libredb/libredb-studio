/**
 * The eleven connection field names one engine states (#3309), by the engine that states them, for the cases that hold
 * what a stored connection of each of those nine engines answers before and after the names leave core's closed field
 * vocabulary: the corpus, the stores, the re-seal, the browser cache, the managed listing and the text scrub. Each case
 * installs the catalog serving the nine engines' committed packages, as boot admits them, so it reads each engine the
 * way a distribution serves it whichever side of the move it runs on.
 */
import { randomUUID } from "node:crypto";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackages } from "./committed-package-catalog";

/**
 * A connection that also holds fields its engine declares for itself (`connection.declaredFields`), which
 * `DatabaseConnection` names none of since the eleven names left core's closed field vocabulary (#3309).
 */
export type DeclaringConnection = DatabaseConnection & Readonly<Record<string, unknown>>;

/** The eleven names by the one engine that states each, in the corpus capture's order. */
export const SINGLE_ENGINE_FIELDS = {
  snowflake: ["authMethod"],
  bigquery: ["location"],
  s3: ["region"],
  kubernetes: ["namespaces", "tlsServerName"],
  mongodb: ["authSource"],
  cassandra: ["localDataCenter"],
  oracle: ["serviceName"],
  mssql: ["instanceName"],
  elasticsearch: ["apiKeyId", "apiKeySecret"],
} as const;

/** One of the nine engines that state one of the eleven names. */
export type SingleEngineType = keyof typeof SINGLE_ENGINE_FIELDS;

/** The nine engines, in the capture's order; each is served by the package of its own directory name. */
export const SINGLE_ENGINE_TYPES = Object.keys(SINGLE_ENGINE_FIELDS) as readonly SingleEngineType[];

/** The eleven names, in the capture's order. */
export const SINGLE_ENGINE_NAMES: readonly string[] = Object.values(SINGLE_ENGINE_FIELDS).flat();

/** The catalog serving the nine engines' committed packages, and each directory named in `beside`, as boot admits them. */
export function servingSingleEnginePackages(...beside: readonly string[]): ServerCatalog {
  return servingCommittedPackages(...SINGLE_ENGINE_TYPES.map((type) => `provider-${type}`), ...beside);
}

/**
 * A connection of `type` holding each field its engine states alone, beside a password: every value a generated text,
 * except Snowflake's sign-in method, the word `keypair`, one of the choices its dialog offers.
 */
export function singleEngineConnection(type: SingleEngineType, id = `moved-${type}`): DatabaseConnection {
  const fields: Record<string, string> = {};
  for (const field of SINGLE_ENGINE_FIELDS[type]) {
    fields[field] = field === "authMethod" ? "keypair" : `${field}-${randomUUID()}`;
  }
  return {
    id,
    name: `Moved ${type}`,
    type,
    host: `${type}.internal`,
    password: randomUUID(),
    createdAt: "2026-12-01T00:00:00.000Z",
    ...fields,
  } as unknown as DatabaseConnection;
}
