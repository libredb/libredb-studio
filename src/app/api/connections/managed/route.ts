import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { sessionRequiredBody } from "@/lib/api/session-ended";
import {
  getPendingSeeds,
  getUnavailableSamples,
  KUBERNETES_REVIEWED_ROLE,
  type ManagedConnection,
  seedRolesOf,
  withoutListedSecrets,
} from "@/lib/seed";
import { logger } from "@/lib/logger";
import { SEED_CONFIG_UNREADABLE_REASON } from "@/hooks/use-connection-payload";
import { authProviderSetting } from "@/lib/config/auth-provider";
import { operatorOnlyFieldsOf } from "@/lib/catalog/served-client-catalog";
import { governanceEnabled } from "@/lib/governance/config";
import { GovernanceUnavailableError, visibleConnections } from "@/lib/governance/visible";

export const dynamic = "force-dynamic";

/**
 * How often a browser asks again under governance (docs/GOVERNANCE.md): a grant made or revoked in the control plane
 * reaches the list within seconds, while the snapshot it is read from is in process memory and costs nothing to ask.
 */
const GOVERNED_CACHE_HINT_MS = 10_000;
/**
 * How often a browser asks again in openshift sign-in mode when SEED_CACHE_TTL_MS is unset: a removed RoleBinding
 * changes the access review's answer, not the discovery export, so a list follows it within this plus the review's
 * decision cache (15 seconds there).
 */
const OPENSHIFT_CACHE_HINT_MS = 10_000;

/**
 * The server-only markers are not part of this response's shape, so they are removed before anything reaches the
 * browser: the literal marker (src/lib/seed/types.ts) tells the server how to resolve a connection's values, the
 * Kubernetes Secret marker which Secret the access review asks about, the reserved role (src/lib/seed/roles.ts) that
 * sets a connection apart for that review, so a reviewed connection reaches the browser with no role, and the grant
 * level (src/lib/governance/visible.ts) which credential a governed record carries, and an OPC UA seed's read roots
 * (`agentReadRoots`), which bound agent and MCP reads and are resolved from the file on the server, so the browser's
 * copy never holds them and a Duplicate never copies them into a connection of the user's own; the same holds for an
 * OPC UA seed's client certificate and private key paths, the other seed-only fields of core's list
 * (`SEED_ONLY_FIELD_NAMES` in src/lib/db/connection-fields.ts), and for each field the listed record's engine declares
 * for itself with no dialog (`operatorOnlyFieldsOf` its type, the record's `connection.operatorOnlyFields`, such as
 * OPC UA's policy URI), none of which a connection the browser supplies inline can set; a record whose type the
 * server serves no engine for holds no such field Studio copied. The audience marker
 * (`sharedWithNonAdminRoles`, src/lib/seed/types.ts) is whom the operator offers a seed to, which the server decides
 * the seed's file-access posture from and which the roles sent here deliberately leave out. The level itself is no
 * secret and goes out as `access`, so a client can say a connection is read only before a write fails.
 */
function withoutServerMarkers(conn: GovernedRecord): ManagedConnection {
  const { grantLevel, ...copy } = conn;
  delete copy.literal;
  delete copy.kubernetesSecret;
  delete copy.sharedWithNonAdminRoles;
  delete copy.agentReadRoots;
  const held = copy as unknown as Record<string, unknown>;
  for (const field of operatorOnlyFieldsOf(copy.type)) delete held[field];
  delete copy.clientCertificatePath;
  delete copy.clientPrivateKeyPath;
  copy.roles = copy.roles.filter((role) => role !== KUBERNETES_REVIEWED_ROLE);
  return grantLevel === undefined ? copy : { ...copy, access: grantLevel };
}

/** A listed record: a governed one carries the level of the credential it was resolved for. */
type GovernedRecord = ManagedConnection & { grantLevel?: "read" | "write" };

/**
 * How long the browser may keep the list, in ms: 10000 under governance, else `SEED_CACHE_TTL_MS`, by default 10000
 * in openshift sign-in mode and 60000 otherwise.
 */
function cacheHintMs(): number {
  if (governanceEnabled()) return GOVERNED_CACHE_HINT_MS;
  const rawTTL = Number(process.env.SEED_CACHE_TTL_MS);
  if (Number.isFinite(rawTTL)) return rawTTL;
  return authProviderSetting() === "openshift" ? OPENSHIFT_CACHE_HINT_MS : 60_000;
}

export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(sessionRequiredBody("Authentication required"), { status: 401 });
    }

    // Read in its own try, so the `reason` below is a claim about the seed
    // configuration and not a synonym for "this request failed" (B37). A browser told
    // only "500" cannot tell an unreadable seed file from a server that serves no
    // seeds, and it then reports the second — of connections this application seeds
    // itself. The outer catch keeps its unattributed 500 for everything else.
    let connections;
    try {
      connections = await visibleConnections(session);
    } catch (error) {
      // Under governance a snapshot that cannot be served is answered as such, never as an empty list a browser
      // would read as "nothing granted", and no seed configuration is read, so no other failure here is one.
      if (error instanceof GovernanceUnavailableError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
      }
      if (governanceEnabled()) throw error;
      logger.error("Failed to load the seed configuration", error, {
        route: "GET /api/connections/managed",
      });
      return NextResponse.json(
        { error: "Failed to load managed connections", reason: SEED_CONFIG_UNREADABLE_REASON },
        { status: 500 },
      );
    }

    // A managed connection is opened by id (`buildConnectionPayload` sends `seed:<id>`), so the
    // browser needs none of its credentials: every field the storage layer classifies as secret
    // stays here, the API key pair and the TLS client key as well as the password. An editable
    // one is copied into the browser to be edited, so it keeps them. Every governed connection is
    // managed, so it never leaves with a credential.
    // A bearer session is a native client (src/lib/oidc-bearer.ts), which edits no connection and holds no database
    // credential, so an editable one reaches it without them too. A field the connection's engine declares secret is
    // withheld with them (withoutListedSecrets).
    const sanitized = connections
      .map(withoutServerMarkers)
      .map((conn) => (conn.managed || session.channel === "bearer" ? withoutListedSecrets(conn) : conn));

    // Seed ids of the built-in samples still being copied at boot: clients poll while non-empty so each sample
    // appears without a page refresh. The samples these roles are offered whose copy failed, each with its reason
    // and the sentence a client shows; never in `connections`. Both are always [] when embedded in platform, and
    // under governance, where no sample is seeded.
    return NextResponse.json({
      connections: sanitized,
      cacheHint: cacheHintMs(),
      pendingSeeds: getPendingSeeds(),
      unavailableSamples: getUnavailableSamples(seedRolesOf(session)),
    });
  } catch (error) {
    logger.error("Failed to load managed connections", error, {
      route: "GET /api/connections/managed",
    });
    return NextResponse.json({ error: "Failed to load managed connections" }, { status: 500 });
  }
}
