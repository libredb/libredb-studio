/**
 * Kubernetes' form rules: describe "declared field rules (Databend design 6.3)" > "Kubernetes' form rules are the
 * provider's patterns and sentences, which the dialog cannot import", moved out of the shared test
 * tests/unit/lib/db-ui-config.test.ts with its title, describe path, inputs, assertions and comments kept. The rules
 * over every engine's form stay in that file on its other engines' titles and on its planted ones. Kubernetes' switch
 * ports or removes tests/unit/db/kubernetes/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import {
  connectionFieldRefusal,
  getDBConfig,
  KUBERNETES_FIELD_HINTS,
  KUBERNETES_FIELD_RULES,
} from "@/lib/db-ui-config";
import {
  DNS1123_LABEL,
  KUBERNETES_CONNECTION_SENTENCES,
  readClusterEndpoint,
} from "@/lib/db/providers/platform/kubernetes/connection-options";
import type { DatabaseConnection } from "@/lib/types";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";

describe("declared field rules (Databend design 6.3)", () => {
  test("Kubernetes' form rules are the provider's patterns and sentences, which the dialog cannot import", () => {
    const rules = getDBConfig("kubernetes").fieldRules;
    expect(rules).toBe(KUBERNETES_FIELD_RULES);
    expect(getDBConfig("kubernetes").fieldHints).toBe(KUBERNETES_FIELD_HINTS);
    expect(KUBERNETES_FIELD_RULES.database?.format?.sentence).toBe(KUBERNETES_CONNECTION_SENTENCES.defaultNamespace);
    expect(KUBERNETES_FIELD_RULES.namespaces?.format?.sentence).toBe(KUBERNETES_CONNECTION_SENTENCES.namespacesShape);
    expect(KUBERNETES_FIELD_RULES.database?.format?.pattern.source).toBe(DNS1123_LABEL.source);
    const kubernetes = (fields: Partial<DatabaseConnection>): DatabaseConnection => ({
      id: "k",
      name: "k",
      type: "kubernetes",
      host: "api.example",
      port: 6443,
      ssl: { mode: "verify-system" },
      createdAt: new Date(0),
      ...fields,
    });
    const providerSentence = (fields: Partial<DatabaseConnection>): string | undefined => {
      try {
        readClusterEndpoint(kubernetes(fields), {
          queryTimeout: 30_000,
          appVersion: null,
          egress: ALLOWS_PRIVATE_HOSTS,
        });
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    };
    // The control that the two copies agree on the values that matter, not only on their spelling.
    for (const database of ["default", "shop-1", "Shop", "shop_1", "-a", "a".repeat(63), "a".repeat(64)]) {
      expect(connectionFieldRefusal(getDBConfig("kubernetes"), kubernetes({ database }))).toBe(
        providerSentence({ database }),
      );
    }
    // Text of only white space or commas is no list on the provider's side, so the rule takes it too.
    for (const namespaces of [
      "default",
      "default, shop",
      " default ,shop ",
      "default Shop",
      "default,shop_1",
      " ",
      ",",
      " , ",
      "\t",
    ]) {
      expect(connectionFieldRefusal(getDBConfig("kubernetes"), kubernetes({ namespaces }))).toBe(
        providerSentence({ namespaces }),
      );
    }
  });
});
