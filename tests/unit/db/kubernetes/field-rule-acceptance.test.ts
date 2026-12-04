/**
 * Kubernetes' half of describe "the shared field rules against their providers" > "a whitespace-only Kubernetes
 * Namespaces or Spark Namespace passes the shared rules and its provider reads it as none", split out of the shared test
 * tests/unit/db/connection-field-rules/provider-acceptance.test.ts under the same describe path and the title
 * "a whitespace-only Kubernetes Namespaces passes the shared rules and its provider reads it as none", with its inputs
 * and assertions kept; Spark's half stays in that file under "a whitespace-only Spark Namespace passes the shared rules
 * and its provider reads it as none", and the rule over every engine's corpus stays there too. The fixture base is a
 * plain HTTP loopback address, which the provider refuses unless KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT is on, so this
 * file sets it for its own process, as that file does, and restores it after. Kubernetes' switch ports or removes
 * tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { CONNECTION_FORM } from "@/lib/db/connection-form";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { readClusterEndpoint } from "@/lib/db/providers/platform/kubernetes/connection-options";
import type { DatabaseConnection } from "@/lib/types";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { fieldRuleBase } from "../../../helpers/field-rule-corpus";

const LOOPBACK_PLAINTEXT = "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT";
const previousLoopbackPlaintext = process.env[LOOPBACK_PLAINTEXT];
process.env[LOOPBACK_PLAINTEXT] = "true";
afterAll(() => {
  if (previousLoopbackPlaintext === undefined) delete process.env[LOOPBACK_PLAINTEXT];
  else process.env[LOOPBACK_PLAINTEXT] = previousLoopbackPlaintext;
});

describe("the shared field rules against their providers", () => {
  test("a whitespace-only Kubernetes Namespaces passes the shared rules and its provider reads it as none", () => {
    for (const namespaces of [" ", "  ", "\t", " , ", ","]) {
      const connection = { ...fieldRuleBase("kubernetes"), namespaces } as DatabaseConnection;
      expect({ namespaces, refusal: connectionFieldRefusal(CONNECTION_FORM.kubernetes, connection) }).toEqual({
        namespaces,
        refusal: undefined,
      });
      const endpoint = readClusterEndpoint(connection, {
        queryTimeout: 30_000,
        appVersion: null,
        egress: ALLOWS_PRIVATE_HOSTS,
      });
      expect({ namespaces, read: endpoint.namespaces }).toEqual({ namespaces, read: undefined });
    }
  });
});
