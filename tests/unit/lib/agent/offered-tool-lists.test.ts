/**
 * The tools a workflow offers are stated twice, by design: by the client facet's variant (`AgentWorkflowVariant.tools`,
 * names the browser and the classifier read) and by the server facet's list (`AgentLanguageServerPack.workflowTools`,
 * which the run loop's offer reads, a declared reading's tool carried there as its definition). Both are built from one
 * rule per language (`languages/sql/client.ts` for SQL, `languages/declared-client.ts` for a declared language), and this
 * census holds each server list equal to its client variant's tools, workflow for workflow and in order, over every
 * language Studio composes: SQL, declared languages composed from generated data in each shape, and every declared
 * language the published catalog serves.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { composeDeclaredCard } from "@/lib/agent/languages/declared-card";
import { composeDeclaredClientPack, offeredDeclaredReadings } from "@/lib/agent/languages/declared-client";
import { composeDeclaredLanguages } from "@/lib/agent/languages/declared-registry";
import { composeDeclaredServerPack } from "@/lib/agent/languages/declared-server";
import type { AgentLanguageClientPack, AgentLanguageServerPack } from "@/lib/agent/languages/pack";
import { languageServerPack, servedClientPacks } from "@/lib/agent/languages/server";
import { AGENT_ANSWER_CONTRACT } from "@/lib/agent/tool-contracts";
import type { AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import { composeDeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import { forgetServerCatalog, installServerCatalog, serverCatalogInstalled } from "@/lib/db/server-catalog";
import {
  acmeanalysisData,
  acmereadCardData,
  acmereadData,
  acmereadReadingData,
  composedAgentOf,
} from "../../../helpers/declared-agent-language";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";

/**
 * Where `server`'s lists and `client`'s variants disagree, one line each: the workflows each states, in order, then for
 * every workflow the client offers, the names of the server's list against the variant's tools, in order.
 */
function offerDisagreements(client: AgentLanguageClientPack, server: AgentLanguageServerPack): string[] {
  const found: string[] = [];
  const variants = Object.keys(client.variants);
  const lists = new Map(Object.entries(server.workflowTools));
  if (JSON.stringify([...lists.keys()]) !== JSON.stringify(variants)) {
    found.push(`workflows: server ${JSON.stringify([...lists.keys()])}, client ${JSON.stringify(variants)}`);
  }
  for (const [workflow, variant] of Object.entries(client.variants)) {
    const names = lists.get(workflow)?.map((tool) => (typeof tool === "string" ? tool : tool.definition.name));
    if (JSON.stringify(names) !== JSON.stringify(variant?.tools)) {
      found.push(`${workflow}: server ${JSON.stringify(names)}, client ${JSON.stringify(variant?.tools)}`);
    }
  }
  return found;
}

/** The client and server facets Studio composes from `data`, the server's with the card the data states, if any. */
function composedFacets(data: NonNullable<StatementLanguageData>) {
  const agent = composedAgentOf(data);
  const readings = offeredDeclaredReadings(agent);
  return {
    agent,
    client: composeDeclaredClientPack(agent.text, readings, readings, agent.card),
    server: composeDeclaredServerPack(
      data.name,
      agent,
      "not a data read",
      AGENT_ANSWER_CONTRACT,
      composeDeclaredAdmission(agent.request, null),
      agent.card === undefined ? undefined : composeDeclaredCard(agent.card),
    ),
  };
}

const uniqueName = () => `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;

describe("each server list of the tools a workflow offers", () => {
  test("equals its client variant's tools, in order, on a declared language of every shape", () => {
    for (const shape of ["plain", "analysis", "reading", "carded"] as const) {
      const name = uniqueName();
      const data =
        shape === "analysis"
          ? acmeanalysisData(name, "run_acme_read")
          : shape === "reading"
            ? acmereadReadingData(name)
            : shape === "carded"
              ? acmereadCardData(name, "run_acme_read")
              : acmereadData(name);
      const { client, server } = composedFacets(data);
      expect({ shape, found: offerDisagreements(client, server) }).toEqual({ shape, found: [] });
    }
  });

  test("equals its client variant's tools, in order, on SQL and on every language the published catalog serves", () => {
    expect(serverCatalogInstalled()).toBe(false);
    installServerCatalog(publishedServerCatalog());
    try {
      const packs = servedClientPacks();
      const languages: AgentStatementLanguageId[] = [
        "sql",
        ...composeDeclaredLanguages(servedLanguageData()).map(({ id }) => id),
      ];
      expect<readonly string[]>(languages).toEqual(Object.keys(packs));
      // SQL and at least one served declared language, one of them offering a curated reading, so the census reads a
      // declared reading's tool carried as its definition on real data.
      expect(languages).toContain("sql");
      expect(languages.length).toBeGreaterThan(1);
      expect(
        servedLanguageData().some(({ agent }) => agent !== null && offeredDeclaredReadings(agent).length > 0),
      ).toBe(true);
      for (const language of languages) {
        expect({ language, found: offerDisagreements(packs[language], languageServerPack(language)) }).toEqual({
          language,
          found: [],
        });
      }
    } finally {
      forgetServerCatalog();
    }
  });

  test("a server list that disagrees with its client variant is reported, workflow and names", () => {
    // Not vacuous: the server facet of a language whose card is offered, against a client facet composed without the
    // card, disagrees exactly in the card's workflow.
    const { agent, client, server } = composedFacets(acmereadCardData(uniqueName(), "run_acme_read"));
    const readings = offeredDeclaredReadings(agent);
    const uncarded = composeDeclaredClientPack(agent.text, readings, readings);
    const workflow = readings[0]?.workflow.type;
    expect(offerDisagreements(client, server)).toEqual([]);
    const found = offerDisagreements(uncarded, server);
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith(`${workflow}: server `);
    expect(found[0]).toContain('"recommend_change"');
  });
});
