/**
 * docs/MCP.md against the code (#246). Reads repository text only: the
 * vendor pages the client sections were written from are not committed, so CI does not have
 * them.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getDBConfig } from "@/lib/db-ui-config";
import { namedList } from "@/lib/agent/engine-support";
import { mcpClientConfigs } from "@/lib/mcp/client-config";
import { parseSeedConfigText } from "@/lib/seed/sources/config-text";
import { registeredMcpToolNames } from "../helpers/mcp-tool-names";
import { servingStatementArms } from "@/lib/mcp/tools/statement-arms";
import type { DatabaseType } from "@/lib/types";

const ROOT = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");
const MCP_DOC = read("docs/MCP.md");
/** The label of engine `type`, an arm's engine id read as the published type, which every legacy engine's id is. */
const labelOf = (type: string): string => getDBConfig(type as DatabaseType).label;

const DOC_URL = "https://studio.example.com/api/mcp";
const CLIENTS = ["Claude Code", "Codex", "Cursor", "VS Code", "Gemini CLI", "OpenCode"];

/**
 * A statement language declares its MCP tool in its own pack and `statement-arms.ts` names no language, so no doc may
 * tell a future language to add an arm of its own there.
 */
describe("the docs say a language's MCP tool is a facet in its pack", () => {
  const docs = ["docs/AGENT.md", "docs/MCP.md", ...new Bun.Glob("docs/providers/*.md").scanSync(ROOT)];

  test.each(docs)("%s sends no language to an arm of its own in statement-arms.ts", (doc) => {
    expect(
      read(doc)
        .split("\n")
        .filter((line) =>
          /own arm in `(?:MCP_STATEMENT_ARMS|mcpStatementSurface|src\/lib\/mcp\/tools\/statement-arms\.ts)`/.test(line),
        ),
    ).toEqual([]);
  });
});

describe("docs/MCP.md", () => {
  test("says run_read_query runs on the engines its forms list names, and points elsewhere for the rest", () => {
    expect(MCP_DOC).toContain(
      "Runs on the engines listed below with the forms each takes; other engines refuse it, and list_connections' read_tool names the tool that reads each connection.",
    );
  });

  // The doc's own single-engine sentence, held to the labels of the engines each arm serves.
  test.each(
    servingStatementArms()
      .filter((arm) => arm.tool !== "run_read_query")
      .map((arm) => [arm.tool, arm] as const),
  )("carries %s's engine sentence, named from the engines it serves", (_tool, arm) => {
    expect(MCP_DOC).toContain(`Runs on ${namedList(arm.types.map(labelOf))}; other engines refuse it.`);
  });

  test("names every tool this build registers", () => {
    for (const tool of registeredMcpToolNames()) expect(MCP_DOC).toMatch(new RegExp(`^ {2}- \`${tool}\` `, "m"));
  });

  test("states no count of tools", () => {
    expect(MCP_DOC).toContain("- The tools, as a token lists them and with their hints described after this list:");
  });

  test("says what a token's tools/list holds, when a seed edit reaches it, and what an unreadable seed file answers", () => {
    expect(MCP_DOC).toContain(
      "- A token's `tools/list` holds `list_connections`, `inspect_schema` and each statement tool that serves the engine of a connection the token can read: one that `list_connections` lists for it without `unavailable`.",
    );
    expect(MCP_DOC).toContain(
      "  Each `tools/list` reads the seed file through the seed cache (`SEED_CACHE_TTL_MS`, 60 seconds unless set) and builds no provider and reads no Vault reference, so a client sees an operator's seed edit the first time it lists the tools after the seed cache's time to live has passed, which a client that lists them only when it connects does once it reconnects.",
    );
    expect(MCP_DOC).toContain(
      "  On revision 2026-07-28 the answer carries `ttlMs: 0` and `cacheScope: \"private\"`, since it is this token's list and no other's.",
    );
    expect(MCP_DOC).toContain(
      "  A seed file that cannot be read or parsed answers `tools/list` with the JSON-RPC error `-32603` and the sentence every tool then answers, never a shorter or a longer list ([Troubleshooting](#troubleshooting)), while `initialize` and `server/discover` still answer.",
    );
  });

  test("has a Troubleshooting row for -32603 on tools/list", () => {
    const row = MCP_DOC.split("\n").find((line) => line.startsWith("| 200 `-32603` |"));
    expect(row).toBeDefined();
    expect(row).toContain("`tools/list`");
    expect(row).toContain("cannot be read or parsed");
  });

  test("has a Troubleshooting row for the 307 an address outside /api gets, in status order before the 401", () => {
    const lines = MCP_DOC.split("\n");
    const redirect = lines.findIndex((line) => line.startsWith("| 307 |"));
    expect(lines[redirect]).toBe(
      "| 307 | The address is outside `/api`, such as one that leaves `/api` out, so Studio sends it to its sign-in page; a client that follows the redirect reports an HTML answer or an unexpected content type, and the address to use ends in `/api/mcp` |",
    );
    expect(lines[redirect - 1]).toBe("|---|---|");
    expect(lines[redirect + 1]).toStartWith("| 401 |");
  });

  test("says inspect_schema's timeout_ms bounds the whole call", () => {
    expect(MCP_DOC).toContain(
      "    `timeout_ms`, 500 to 30000 and 30000 by default, bounds the whole call ([Limits](#limits)).",
    );
  });

  test("carries the read_tool field", () => {
    expect(MCP_DOC).toContain("`read_tool`");
    expect(MCP_DOC).not.toContain("B117");
  });

  test("claims only SELECT for every engine, and names the claim that opens MCP read", () => {
    expect(MCP_DOC).toContain(
      "A `SELECT` runs on every engine it serves; a refused statement's answer names what else that engine takes.",
    );
    expect(MCP_DOC).not.toContain("A `SELECT` (a `WITH` is fine) runs on every engine it serves");
    expect(MCP_DOC).toContain("Studio's grant of `mcp.statementRead` opens statement reads on it");
  });

  test("the snippet guard covers the OpenCode section", () => {
    expect(mcpClientConfigs(DOC_URL).map((config) => config.client)).toContain("OpenCode");
  });

  test.each(mcpClientConfigs(DOC_URL).map((config) => [config.id, config] as const))(
    "carries the %s snippet exactly as the settings screen renders it",
    (_id, config) => {
      expect(MCP_DOC).toContain(`\`\`\`${config.language}\n${config.snippet}\n\`\`\``);
    },
  );

  test("marks each client section as verified live or not", () => {
    const sections = MCP_DOC.split(/^### /m).filter((section) =>
      CLIENTS.some((client) => section.startsWith(`${client}\n`)),
    );
    expect(sections).toHaveLength(CLIENTS.length);
    for (const section of sections) expect(section).toMatch(/Verified live on \S+ with |Not verified live\./);
  });

  test("records the live Cursor run, and that the ${env:...} form was not part of it", () => {
    const cursor = MCP_DOC.split(/^### /m).find((section) => section.startsWith("Cursor\n"));
    expect(cursor).toContain(
      "Verified live on 2026-11-06 with Cursor 3.27.22 on Linux.\nThat run, against a local Studio, had the server in `~/.cursor/mcp.json` with the token written into its `Authorization` header rather than read through `${env:LIBREDB_MCP_TOKEN}`, and Cursor called `list_connections`, `inspect_schema` and `run_read_query`, each answered.\n",
    );
    expect(cursor).not.toContain("Not verified live.");
  });

  test("records the live OpenCode 2.2.5 run, and that the {env:...} form was not part of it", () => {
    const opencode = MCP_DOC.split(/^### /m).find((section) => section.startsWith("OpenCode\n"));
    expect(opencode).toContain(
      "Verified live on 2026-11-06 with OpenCode 2.2.5 on Linux.\nThat run, against a local Studio, had the server under `mcp.servers` with `oauth: false` in `~/.config/opencode/opencode.json` and the token written into its `Authorization` header rather than read through `{env:LIBREDB_MCP_TOKEN}`, and OpenCode called `list_connections`, `inspect_schema` and `run_read_query`, each answered.\n",
    );
  });

  test("mentions a batch only in the line that says batches are refused", () => {
    expect(MCP_DOC.split("\n").filter((line) => /batch/i.test(line))).toEqual([
      "- JSON-RPC batches are refused: a request body that is a JSON array gets 400 and `-32600`.",
    ]);
  });

  test("links OpenCode's own page with a live result wherever it mentions OpenCode", () => {
    for (const section of MCP_DOC.split(/^#{2,3} /m).filter((part) => /opencode/i.test(part))) {
      expect(section).toContain("https://opencode.ai/docs/mcp-servers");
      expect(section).toMatch(/Verified live on \S+ with /);
    }
  });

  test("puts no token in a URL and nothing shaped like a JWT", () => {
    expect(MCP_DOC).not.toMatch(/[?&](?:token|access_token)=/);
    expect(MCP_DOC).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
  });

  test("says a 2025 client's notifications/cancelled is ignored, and cancels only by closing the request", () => {
    expect(MCP_DOC).toContain("Studio honours a cancel only when the client closes the request.");
    expect(MCP_DOC).toContain("`notifications/cancelled`, sent in a `POST` of its own, gets 202 and is ignored");
    expect(MCP_DOC).toContain("| Engine | The client closes the request | `timeout_ms` passes |");
  });

  test("docs/FEATURES.md points at docs/MCP.md for the tools and their engines, and names no statement tool", () => {
    const line = read("docs/FEATURES.md")
      .split("\n")
      .find((text) => text.startsWith("*   **Read-only tools:**"));
    expect(line).toContain("[docs/MCP.md](./MCP.md#what-it-is)");
    expect(line).not.toMatch(/\brun_[a-z]+_(?:read|query|command)\b/);
  });

  test("says, beside the not-served refusal, that an unavailable connection gets its sentence and no tool's name", () => {
    const lines = MCP_DOC.split("\n");
    const at = lines.findIndex((line) => line.startsWith("    It refuses every engine outside that list as soon as"));
    expect(lines[at]).toContain('answering "this tool does not serve <engine>; use <tool> there"');
    expect(lines[at + 1]).toBe(
      "    A connection that carries `unavailable` gets that sentence instead, from every statement tool, naming no tool.",
    );
  });

  test("says npx resolves a relative path variable against the directory it is run from", () => {
    expect(MCP_DOC).toContain(
      "The launcher resolves a relative path variable, such as `SEED_CONFIG_PATH`, against the directory you run `npx` from",
    );
  });

  test("mounts a volume on /app/data in the Docker example and says what dies without it", () => {
    expect(MCP_DOC).toContain("  -v libredb-data:/app/data \\\n");
    expect(MCP_DOC).toContain(
      "without it, a new container generates a new `JWT_SECRET` and every MCP token stops verifying",
    );
  });

  test("says where a first start's admin credentials are shown and stored, and how an admin reaches the MCP screen", () => {
    expect(MCP_DOC).toContain("`admin@libredb.org`");
    expect(MCP_DOC).toContain("under npx in the terminal, under Docker in `docker logs`");
    expect(MCP_DOC).toContain("`auth-bootstrap.json`");
    expect(MCP_DOC).toContain("choose **Editor**, then the user menu at the top right, then **MCP**");
  });

  test("says a static Authorization header is required, because phase 1 serves no OAuth metadata", () => {
    expect(MCP_DOC).toContain("a client needs its `Authorization` header configured");
  });
});

/** The fixed sentence the vocabulary note opens with; the note is that line and every line after it up to a blank one. */
const VOCABULARY_OPENING =
  "MCP and agent mode, Studio's in-app agent, are separate features that share one read-only core.";

interface DocLine {
  readonly line: number;
  readonly text: string;
}

/** The doc's lines outside fenced blocks, numbered from one. */
const proseLines = (): DocLine[] => {
  const prose: DocLine[] = [];
  let fenced = false;
  MCP_DOC.split("\n").forEach((text, index) => {
    if (/^\s*```/.test(text)) fenced = !fenced;
    else if (!fenced) prose.push({ line: index + 1, text });
  });
  return prose;
};

/** The bodies of the fenced blocks whose info string is `info`. */
const fencedBlocks = (info: string): string[] => {
  const blocks: string[] = [];
  let inside = false;
  let body: string[] | null = null;
  for (const text of MCP_DOC.split("\n")) {
    const fence = /^\s*```(\S*)/.exec(text);
    if (fence !== null) {
      if (inside) {
        if (body !== null) blocks.push(body.join("\n"));
        body = null;
      } else body = fence[1] === info ? [] : null;
      inside = !inside;
    } else if (inside && body !== null) body.push(text);
  }
  return blocks;
};

/** The vocabulary note's lines: the fixed opening and every line after it up to a blank one. */
const vocabularyNote = (): DocLine[] => {
  const prose = proseLines();
  const start = prose.findIndex((piece) => piece.text === VOCABULARY_OPENING);
  if (start === -1) return [];
  const end = prose.findIndex((piece, index) => index > start && piece.text === "");
  return prose.slice(start, end === -1 ? undefined : end);
};

/** The prose outside the vocabulary note, with its inline code spans and link destinations removed. */
const ownWords = (): DocLine[] => {
  const note = new Set(vocabularyNote().map((piece) => piece.line));
  return proseLines()
    .filter((piece) => !note.has(piece.line))
    .map((piece) => ({ line: piece.line, text: piece.text.replace(/`[^`]*`/g, "").replace(/\]\([^)]*\)/g, "]") }));
};

describe("docs/MCP.md in MCP's own words", () => {
  test("says Studio runs no model for MCP, and opens its vocabulary note with the fixed sentence", () => {
    expect(MCP_DOC).toContain(
      "Studio runs no model for MCP: the model runs in your client, so MCP needs no LLM provider.",
    );
    const note = vocabularyNote().map((piece) => piece.text);
    expect(note[0]).toBe(VOCABULARY_OPENING);
    expect(note.join("\n")).toContain("`src/lib/agent/languages/`");
  });

  test("names the agent feature only in its vocabulary note", () => {
    expect(vocabularyNote().length).toBeGreaterThan(1);
    const feature = /\bagent[- ](?:mode|read|run|statement|execution)\b/i;
    expect(
      ownWords()
        .filter((piece) => feature.test(piece.text))
        .map((piece) => piece.line),
    ).toEqual([]);
    const protocolSenses = /SNMP agent|MTConnect agent|Agent Host/g;
    expect(
      ownWords()
        .filter((piece) => /\bagents?\b/i.test(piece.text.replace(protocolSenses, "")))
        .map((piece) => `${piece.line}: ${piece.text}`),
    ).toEqual([]);
  });

  test("the vocabulary note names every agent identifier the doc uses", () => {
    const noteLines = vocabularyNote();
    const note = noteLines.map((piece) => piece.text).join("\n");
    const inNote = new Set(noteLines.map((piece) => piece.line));
    // One token: no space, slash or dot, so identifiers and profile names count, and paths and quoted sentences do not.
    const identifiers = new Set(
      proseLines()
        .filter((piece) => !inNote.has(piece.line))
        .flatMap((piece) => [...piece.text.matchAll(/`([^`\s/.]+)`/g)].map((match) => match[1]))
        .filter((span) => /agent/i.test(span)),
    );
    expect(identifiers.size).toBeGreaterThan(0);
    for (const identifier of identifiers) expect(note).toContain(`\`${identifier}\``);
  });

  test("every fenced yaml block holding connections: loads with SeedConfigSchema", () => {
    const seeds = fencedBlocks("yaml").filter((body) => /^connections:/m.test(body));
    expect(seeds.length).toBeGreaterThan(0);
    const refused = seeds.flatMap((body) => {
      try {
        parseSeedConfigText(body, "docs/MCP.md", "yaml", false);
        return [];
      } catch (error) {
        return [(error as Error).message];
      }
    });
    expect(refused).toEqual([]);
  });
});

/** The text of docs/MCP.md's second-level section `heading`, from its heading up to the next one. */
function sectionOf(heading: string): string {
  const start = MCP_DOC.indexOf(`\n## ${heading}\n`);
  if (start === -1) return "";
  const end = MCP_DOC.indexOf("\n## ", start + 1);
  return MCP_DOC.slice(start + 1, end === -1 ? undefined : end + 1);
}

interface Marketplace {
  readonly name: string;
  readonly plugins: ReadonlyArray<{ readonly name: string; readonly source: string }>;
}

/** The repository's marketplace manifest, read when a test needs it. */
const marketplace = (): Marketplace => JSON.parse(read(".claude-plugin/marketplace.json")) as Marketplace;

describe("docs/MCP.md, Plugin and skill", () => {
  const section = sectionOf("Plugin and skill");
  /** The marketplace's GitHub repository, `owner/repo`, which is this one. */
  const repository = new URL(
    (JSON.parse(read("package.json")) as { repository: { url: string } }).repository.url,
  ).pathname.slice(1);
  const pluginId = (): string => `${marketplace().plugins[0]?.name}@${marketplace().name}`;

  test("comes right after Client configuration and its client sections, and before Limits", () => {
    const headings = MCP_DOC.split("\n").filter((line) => line.startsWith("## "));
    const at = headings.indexOf("## Plugin and skill");
    expect(at).toBeGreaterThan(0);
    expect(headings[at - 1]).toBe("## Client configuration");
    expect(headings[at + 1]).toBe("## Limits");
  });

  test("says what a recorded run verified, with its date and Claude Code version, or that none did", () => {
    expect(section).toMatch(
      /^(?:Verified live on \d{4}-\d{2}-\d{2} with Claude Code \d+\.\d+\.\d+\.|Not verified live\.)$/m,
    );
  });

  test("records the run on the plugin with its README, icon and listing links, and what that run did", () => {
    expect(section).toContain(
      "Verified live on 2026-11-06 with Claude Code 2.1.319.\nThat run, from a local checkout against a local Studio, validated both manifests, added the marketplace, installed the plugin with the address, saved the token through standard input, and saw `claude mcp list` connect with a minted token, fail after a wrong one replaced it and connect again with a new one; the token was then in `.credentials.json` alone, with mode 0600, and the address alone in `pluginConfigs`.\n",
    );
  });

  test("names every step a recorded run did not take: the in-session commands, the GitHub source, the read recipe and the updates", () => {
    if (/^Verified live on/m.test(section)) {
      expect(section).toContain(
        "The in-session commands, the GitHub source with `--sparse`, the `read` recipe and the update commands below were not part of that run.\n",
      );
    }
  });

  test("installs from this repository's marketplace by the names its manifest declares", () => {
    expect(section).toContain(`/plugin marketplace add ${repository}\n/plugin install ${pluginId()}\n`);
    expect(section).toContain(`claude plugin install ${pluginId()} --config mcp_url=${DOC_URL}\n`);
    expect(section).toContain(`claude plugin configure ${pluginId()} --values-stdin`);
  });

  test("checks out only the directories that hold the marketplace and its plugins", () => {
    const sparse = section
      .split("\n")
      .find((line) => line.startsWith(`claude plugin marketplace add ${repository} --sparse `));
    const roots = new Set(marketplace().plugins.map((entry) => entry.source.replace(/^\.\//, "").split("/")[0]));
    expect(sparse?.split(" --sparse ")[1]?.split(" ")).toEqual([".claude-plugin", ...roots]);
  });

  test("names the read-only copy a workflow keeps for Anthropic's directory, next to the one place the plugin is published", () => {
    expect(section).toContain(
      "this repository's own marketplace, `libredb`, is the one place it is published.\nA workflow copies the plugin folder and the repository's LICENSE to the root of [libredb/libredb-studio-claude-plugin](https://github.com/libredb/libredb-studio-claude-plugin) whenever either changes on `main`, because Anthropic's plugin directory validates only a repository of fewer than 10,000 files and folders, and this one holds more.\nThe copy is read-only and no marketplace: install the plugin from `libredb` as below, and change it here, never there.\n",
    );
  });

  test("names the plugin's README as what says what the plugin sends where, and as its privacy statement", () => {
    expect(section).toContain(
      "The plugin's [README](../plugins/libredb-studio/README.md) says what the plugin sends where, and its Privacy section is the plugin's privacy statement.\n",
    );
    expect(existsSync(path.join(ROOT, "plugins/libredb-studio/README.md"))).toBe(true);
  });

  test("asks for an https address unless Studio runs on the same computer, right after Claude Code asks for it", () => {
    expect(section).toContain(
      "which it masks as you type.\nGive an https address unless Studio runs on the same computer, because the token travels in the header of every request.\n",
    );
  });

  test("saves the token from standard input, never as a --config value", () => {
    expect(section).toContain("save the token from standard input, never as a `--config` value");
    expect(section).not.toMatch(/mcp_token=/);
  });

  test("says Claude Code's credential store keeps the token, and where the address goes", () => {
    expect(section).toContain(
      "Claude Code keeps the token in its credential store, the macOS Keychain or `.credentials.json` in its configuration directory, so it never goes into `settings.json`, `.mcp.json`, this repository or the chat, and since the plugin declares no hook, no process gets it in an environment variable; the address goes to `pluginConfigs` in your user `settings.json`.",
    );
  });

  test("says to use the plugin or a manual libredb entry, not both, the server key both declare", () => {
    expect(section).toContain("Use the plugin or a manual `libredb` entry, not both.");
    const snippet = mcpClientConfigs(DOC_URL).find((config) => config.id === "claude-code-json")?.snippet ?? "{}";
    const plugin = JSON.parse(read("plugins/libredb-studio/.claude-plugin/plugin.json"));
    expect(Object.keys(JSON.parse(snippet).mcpServers)).toEqual(["libredb"]);
    expect(Object.keys(plugin.mcpServers)).toEqual(["libredb"]);
  });

  test("names the skill directory other hosts copy, and has Codex take the skill rather than the plugin", () => {
    const directory = /copy `([^`]+\/)` into the host's skills directory/.exec(section)?.[1];
    expect(directory).toBeDefined();
    expect(existsSync(path.join(ROOT, directory ?? "", "SKILL.md"))).toBe(true);
    expect(section).toContain("so in Codex copy the skill directory rather than install the plugin");
  });

  test("is the section the skill sends its reader to", () => {
    expect(read("plugins/libredb-studio/skills/libredb-studio/SKILL.md")).toContain("its Plugin and skill section");
  });
});

describe("docs/MCP.md, Gemini CLI", () => {
  test("carries the dated note of Google's own announcement on individual sign-ins and Antigravity CLI", () => {
    const gemini = MCP_DOC.split(/^### /m).find((part) => part.startsWith("Gemini CLI\n")) ?? "";
    expect(gemini).toContain(
      "Google's announcement of 2026-05-19, [Transitioning Gemini CLI to Antigravity CLI](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/), says that from 2026-06-18 Gemini CLI no longer serves",
    );
    expect(gemini).toContain("Gemini Code Assist for individuals, and points those users to Antigravity CLI.\n");
    expect(gemini).toContain(
      "It also says Google keeps supporting Gemini CLI for paid Gemini API keys and Gemini Code Assist Standard or Enterprise licences.\n",
    );
    expect(gemini).toContain("Antigravity CLI has not been checked against Studio.");
  });
});
