import { describe, expect, test } from "bun:test";
import { CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { AgentCredentialForm } from "@/lib/db/types";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyAgentCredentialTable, legacyRegisterTable } from "../../helpers/legacy-register";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { legacyRows } from "../../helpers/legacy-rows";

/** The legacy engines, the list every converted census iterates. */
const LEGACY_TYPES = legacyEngineIds();

const agentCredentialForm = legacyRegisterTable("agentCredentialForm");
const agentCredential = legacyAgentCredentialTable();

/**
 * The agent credential form of every shipped engine's legacy row in the grant register, Studio's review of
 * `policy.agentCredentialForm`, against `ProviderCapabilities.agentCredential` across every shipped provider.
 *
 * `acquireExecutionProfileProvider` reads the granted form, never the provider it builds, and decides from
 * it which agent credential is complete. A row naming a form by mistake would change what its agent signs in as: the
 * token form would turn a SQL engine's half-configured credential, refused today, into an agent that logs in as the
 * connection's user with another password, and `"none"` would refuse a credential the engine needs. A row losing its
 * form would refuse every Kubernetes agent token. So the census holds each row equal to the form its provider declares,
 * and null to a provider that declares none, the user-and-password form.
 *
 * `"dedicated-user"` is S3's: an S3 agent key is an access key ID and secret of its own, and an agent access key ID equal
 * to the connection's own names the same key, so the narrowing would be false.
 *
 * Nothing here connects: `createDatabaseProvider` is a switch over dynamic imports and a constructor, the reading
 * `CENSUS_CONNECTION` documents.
 */
describe("the legacy rows' agent credential form against each provider's own declaration", () => {
  test.each([...LEGACY_TYPES])(
    "%s: the legacy row's agent credential form is the form its provider declares, null where it declares none",
    async (type) => {
      const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
      expect(legacyRows(agentCredentialForm)[type]).toBe(provider.getCapabilities().agentCredential ?? null);
    },
  );
});

/**
 * The agent credential of every shipped engine's legacy row in the grant register, Studio's review of
 * `connection.agentCredential`, against the two sources it follows: the built provider's `agentCredential` and the
 * engine's `CONNECTION_FIELDS` row. The expected row is derived here from those two, the actual one is the
 * hand-reviewed register row, so a provider that changes its form fails this until the row follows.
 *
 * The rows a provider with no declared form is given no agent credential by, each with its reason: each legacy engine's
 * `agentCredentialRefusal` in its census module (tests/helpers/engine-census/). They are the only
 * rows accepted without a matching form: a user and a password together is what the factory asks such a provider for,
 * and these engines either have no field to put one in or would not be narrowed by it.
 */
const NO_AGENT_CREDENTIAL: Readonly<Record<string, string>> = Object.fromEntries(
  LEGACY_TYPES.flatMap((type) => {
    const reason = censusOf(type).agentCredentialRefusal;
    return reason === null ? [] : [[type, reason]];
  }),
);

/** The row the census expects from the provider's form and the engine's field row, before the named exceptions. */
function expectedRow(
  form: AgentCredentialForm | undefined,
  fields: readonly string[],
): "pair" | "dedicated-pair" | "secret" | null {
  if (form === "none") return null;
  if (form === "token" || form === "service-account-key") return "secret";
  if (form === "dedicated-user") return "dedicated-pair";
  return fields.includes("user") && fields.includes("password") ? "pair" : null;
}

describe("the legacy rows' agent credential against each provider's form and field row", () => {
  test.each([...LEGACY_TYPES])("%s takes the seed agent credential its provider's form gives", async (type) => {
    const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
    const form = provider.getCapabilities().agentCredential;
    const derived = expectedRow(form, legacyRows(CONNECTION_FIELDS)[type]);
    const expected = legacyRows(NO_AGENT_CREDENTIAL)[type] === undefined ? derived : null;
    expect(legacyRows(agentCredential)[type]?.form ?? null).toBe(expected);
  });

  // Every named exception was a provider with no declared form, held by a case here until DuckDB, the last legacy
  // engine whose census named one, moved into its provider package: no legacy engine is an exception now, so the
  // per-type case above, which reads `NO_AGENT_CREDENTIAL`, is the whole of the check.

  // The grant reader narrows a superseding field at load against the text fields a connection form draws, never against
  // an engine's own row, so a row naming another engine's field is held here.
  test("every superseding field of a legacy row is one of its engine's connection fields", () => {
    const foreign = LEGACY_TYPES.flatMap((type) =>
      (legacyRows(agentCredential)[type]?.supersededBy ?? [])
        .filter((field) => !legacyRows(CONNECTION_FIELDS)[type].some((own) => own === field))
        .map((field) => `${type}: ${field}`),
    );
    expect(foreign).toEqual([]);
  });

  // The API key pair Elasticsearch's transport sends in preference to a user and password left with its engine for its
  // provider package, whose manifest states it, so no legacy row names a superseding field and the rule above reads
  // none: a row that names one fails here, and the rule above then reads it.
  test("no legacy row names a field that supersedes the agent's user and password", () => {
    const superseding = Object.fromEntries(
      LEGACY_TYPES.flatMap((type) => {
        const fields = legacyRows(agentCredential)[type]?.supersededBy ?? [];
        return fields.length === 0 ? [] : [[type, fields]];
      }),
    );
    expect(superseding).toEqual({});
  });
});
