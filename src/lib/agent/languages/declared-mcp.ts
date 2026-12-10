/**
 * The MCP facet of a statement language an engine declares as data (`statementLanguageData.agent.mcp` of its
 * declaration), composed from the language's declared MCP statement tool, so the language needs no module of its own
 * under `languages/<id>/` for MCP to serve it. `mcp.ts` holds it beside the module languages' facets, and the MCP
 * module builds its statement arm from it as from any other facet.
 *
 * The tool states its name, its `holdsNoTables` flag and its words, and may state three members more, each composed
 * here and nowhere else: a least timeout with the reason a smaller one is refused (`leastTimeout`), whether its answers
 * carry the provider's warnings (`answersWarnings`), and whether list_connections leaves a connection's database
 * setting out of its row (`withholdsDatabase`). A member the tool leaves out is composed by the SDK at its absent reading
 * (null, false, false), which composes no member of the facet at all, so the shared least holds, an answer carries no
 * warning, and list_connections keeps the setting, as on a module language's facet that states none. Studio fixes the rest, the
 * restrictive choice each time: the statement arrives as a non-empty string under `statement`; the tool takes no
 * `database` key and no offset, refuses an input key it does not name, and is fenced by the language's own admission,
 * its declared request form.
 *
 * Each text is written as declared, as `declared-client.ts` writes the agent text: the values each text takes are the
 * SDK's `AGENT_MCP_TEXT_FILLS`, which the types below read, so a text the SDK fills and this module does not hand a
 * value for does not compile: engines, the served engines' names, and limits, the shared result limits, in the
 * description; shown, the number of rows a cut result returned, in the way past it, which the tool states as one text,
 * as a text for each count, or as a text for each cut and count (`AGENT_MCP_READ_PAST_FILLS`). A least timeout's reason is filled with no value. What a refused request never reached is the language's `copy.reached`, the very text its client facet
 * says it in.
 *
 * Client-safe as `declared-client.ts` is: it imports zod, the SDK's types only, `declared-client.ts` and types.
 */
import type {
  AGENT_MCP_READ_PAST_FILLS,
  AGENT_MCP_TEXT_FILLS,
  AgentMcpReadPastCount,
  AgentMcpText,
  AgentText,
  ComposedStatementLanguageAgent,
} from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import { type DeclaredAgentLanguage, filledText } from "./declared-client";
import { fillAgentText } from "./declared-words";
import type { AgentDeclaredMcpTool, AgentLanguageMcpComposedFacet } from "./mcp";

/** The texts of an MCP statement tool, by name, with the names of the values Studio fills into each. */
type AgentMcpTextFills = typeof AGENT_MCP_TEXT_FILLS;

/** The texts of a way past a cut result by count, with the names of the values Studio fills into each. */
type ReadPastFills = typeof AGENT_MCP_READ_PAST_FILLS;

/** The values MCP text `Name` is filled with: exactly the names the SDK lists for it, each a string. */
type AgentMcpTextFillValues<Name extends keyof AgentMcpTextFills> = {
  readonly [Fill in AgentMcpTextFills[Name] extends readonly (infer Each extends string)[] ? Each : never]: string;
};

/** The statement a declared tool takes: one non-empty string, as a module language's statement tool takes its own. */
const DECLARED_STATEMENT_INPUT = z.string().min(1, "statement cannot be empty");

/** MCP text `name` of `text`, filled with `values`, the values the SDK lists for that text. */
function mcpText<Name extends keyof AgentMcpTextFills>(
  text: AgentMcpText,
  name: Name,
  values: AgentMcpTextFillValues<Name>,
): string {
  const texts = text as unknown as Readonly<Record<Name, AgentText>>;
  return fillAgentText(texts[name], values);
}

/**
 * The way past a cut result `text` states, for any statement: its `readPastByCut` text for the cut, `maxRows` where
 * max_rows cut the result and `resultBytes` where its size did, read by count as `readPastByCount` is; its
 * `readPastByCount` text for the count, whichever cap cut the result, its `one` text where one row was shown, filled
 * with no value, and its `many` text for any other count, filled with the rows shown; or, where it states one
 * `readPast` text instead, that text for every cut and count, filled with the rows shown. The SDK's validator admits
 * exactly one of the three (`mcp-read-past-not-one`).
 *
 * @throws {Error} A host defect: for texts that state none of the three, which admission refuses.
 */
function declaredReadPast(text: AgentMcpText): (shown: number, cut: "max_rows" | "result_bytes") => string {
  const byCut = text.readPastByCut;
  if (byCut !== undefined) {
    return (shown, cut) => readPastByCount(cut === "max_rows" ? byCut.maxRows : byCut.resultBytes, shown);
  }
  const byCount = text.readPastByCount;
  if (byCount !== undefined) return (shown) => readPastByCount(byCount, shown);
  if (text.readPast === undefined) {
    throw new Error(
      "A declared MCP statement tool states none of readPast, readPastByCount and readPastByCut, which admission refuses (mcp-read-past-not-one).",
    );
  }
  return (shown) => mcpText(text, "readPast", { shown: String(shown) });
}

/** Of the read-past `texts` by count, the `one` text where `shown` is one row, else the `many` text filled with it. */
function readPastByCount(texts: AgentMcpReadPastCount, shown: number): string {
  return shown === 1 ? readPastText(texts, "one", {}) : readPastText(texts, "many", { shown: String(shown) });
}

/** The values a read-past text for count `Count` is filled with: exactly the names the SDK lists for it. */
type ReadPastFillValues<Count extends keyof ReadPastFills> = {
  readonly [Fill in ReadPastFills[Count] extends readonly (infer Each extends string)[] ? Each : never]: string;
};

/** The read-past text for count `count` of `texts`, filled with `values`, the values the SDK lists for it. */
function readPastText<Count extends keyof ReadPastFills>(
  texts: AgentMcpReadPastCount,
  count: Count,
  values: ReadPastFillValues<Count>,
): string {
  return fillAgentText(texts[count], values);
}

/**
 * The MCP facet of a declared language whose agent part is `agent`, frozen, or null where the part states no MCP
 * statement tool. The tool's name is branded as a declared tool here, and nowhere else.
 */
export function composeDeclaredMcpFacet(agent: ComposedStatementLanguageAgent): AgentLanguageMcpComposedFacet | null {
  const { mcp } = agent;
  if (mcp === null) return null;
  const { text, leastTimeout } = mcp;
  return Object.freeze({
    tool: mcp.tool as AgentDeclaredMcpTool,
    title: mcpText(text, "title", {}),
    statementInput: DECLARED_STATEMENT_INPUT,
    takesDatabase: false,
    strictInput: true,
    paging: "none",
    fence: "language-admission",
    holdsNoTables: mcp.holdsNoTables,
    describe: ({ engines, limits }) => mcpText(text, "description", { engines, limits }),
    words: Object.freeze({
      fewerFields: mcpText(text, "fewerFields", {}),
      readPast: declaredReadPast(text),
      rowOverCap: mcpText(text, "rowOverCap", {}),
      reached: filledText(agent.text, "copy", "reached", {}),
    }),
    ...(leastTimeout === null
      ? {}
      : { leastTimeout: Object.freeze({ ms: leastTimeout.ms, why: fillAgentText(leastTimeout.why, {}) }) }),
    ...(mcp.answersWarnings ? { answersWarnings: true } : {}),
    ...(mcp.withholdsDatabase ? { withholdsDatabase: true } : {}),
  } satisfies AgentLanguageMcpComposedFacet);
}

/**
 * Each of `languages`' MCP facets by language, in their order: the composed facet, or null where its data states no MCP
 * statement tool. Read by `agentLanguageMcpFacets` in `mcp.ts`, once per installed catalog, on the declared languages
 * that catalog serves.
 *
 * @throws {Error} Naming the tool, where a declared tool is one of `moduleTools`, the module languages' tools this
 * build holds, or where two declared languages state one tool. Each is a host defect, never a precedence.
 */
export function declaredMcpFacets(
  languages: readonly DeclaredAgentLanguage[],
  moduleTools: readonly string[],
): Readonly<Record<string, AgentLanguageMcpComposedFacet | null>> {
  const facets: Record<string, AgentLanguageMcpComposedFacet | null> = {};
  const declaredTools: string[] = [];
  for (const { id, agent } of languages) {
    const facet = composeDeclaredMcpFacet(agent);
    if (facet !== null) {
      const named = JSON.stringify(facet.tool);
      if (moduleTools.includes(facet.tool)) {
        throw new Error(
          `The MCP statement tool ${named} is declared as data and is also a module language's tool of this build.`,
        );
      }
      if (declaredTools.includes(facet.tool)) {
        throw new Error(`The MCP statement tool ${named} is declared as data twice.`);
      }
      declaredTools.push(facet.tool);
    }
    facets[id] = facet;
  }
  return Object.freeze(facets);
}
