/**
 * The client configuration the settings screen renders, which docs/MCP.md sends the reader to (#246), one
 * snippet per client in that client's own documented keys, with the token read from the
 * environment where the client expands a variable and a plain placeholder where it does not.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  MCP_TOKEN_ENV_NAME,
  MCP_TOKEN_PLACEHOLDER,
  MCP_VSCODE_INPUT_ID,
  mcpClientConfigs,
} from "@/lib/mcp/client-config";
import { mcpAddress } from "@/lib/mcp/setting-rules";
import { platformTimeoutMs } from "../../helpers/platform-timeout";
import { missingPosixShell, posixShell, testIf } from "../../helpers/posix-tools";

setDefaultTimeout(platformTimeoutMs(40_000));

const URL = "https://studio.example.com/tools/libredb/api/mcp";
const configs = mcpClientConfigs(URL);
const snippet = (id: string) => configs.find((config) => config.id === id)?.snippet ?? "";

describe("the snippets", () => {
  test("cover six clients in the order the screen shows them", () => {
    expect(configs.map((config) => [config.id, config.client, config.language])).toEqual([
      ["claude-code-json", "Claude Code", "json"],
      ["claude-code-cli", "Claude Code", "bash"],
      ["codex", "Codex", "toml"],
      ["cursor", "Cursor", "json"],
      ["vscode", "VS Code", "json"],
      ["gemini-cli", "Gemini CLI", "json"],
      ["opencode", "OpenCode", "json"],
    ]);
  });

  test("Claude Code takes type http, the URL and a bearer header from LIBREDB_MCP_TOKEN", () => {
    expect(JSON.parse(snippet("claude-code-json"))).toEqual({
      mcpServers: { libredb: { type: "http", url: URL, headers: { Authorization: "Bearer ${LIBREDB_MCP_TOKEN}" } } },
    });
    expect(snippet("claude-code-cli")).toBe(
      `claude mcp add --transport http libredb '${URL}' --header "Authorization: Bearer \${LIBREDB_MCP_TOKEN}"`,
    );
  });

  test("Codex takes url and bearer_token_env_var", () => {
    expect(snippet("codex")).toBe(`[mcp_servers.libredb]\nurl = "${URL}"\nbearer_token_env_var = "LIBREDB_MCP_TOKEN"`);
  });

  test("Cursor takes url and a header expanded from ${env:LIBREDB_MCP_TOKEN}", () => {
    expect(JSON.parse(snippet("cursor"))).toEqual({
      mcpServers: { libredb: { url: URL, headers: { Authorization: "Bearer ${env:LIBREDB_MCP_TOKEN}" } } },
    });
  });

  test("VS Code takes type http and a password input the header names", () => {
    expect(JSON.parse(snippet("vscode"))).toEqual({
      inputs: [
        { type: "promptString", id: "libredb-mcp-token", description: "LibreDB Studio MCP token", password: true },
      ],
      servers: { libredb: { type: "http", url: URL, headers: { Authorization: "Bearer ${input:libredb-mcp-token}" } } },
    });
  });

  test("Gemini CLI takes httpUrl, never url, and the literal placeholder", () => {
    const parsed = JSON.parse(snippet("gemini-cli"));
    expect(parsed).toEqual({
      mcpServers: { libredb: { httpUrl: URL, headers: { Authorization: "Bearer <your-mcp-token>" } } },
    });
    expect(parsed.mcpServers.libredb).not.toHaveProperty("url");
  });

  // Under mcp.servers, the shape OpenCode 2 documents, which OpenCode 1 reads as well; no
  // `enabled`, which OpenCode 2 replaced with `disabled` in its own configuration documentation.
  test("OpenCode takes a remote server under mcp.servers with OAuth off and a header from {env:LIBREDB_MCP_TOKEN}", () => {
    expect(configs.find((config) => config.id === "opencode")?.file).toBe("opencode.json");
    expect(JSON.parse(snippet("opencode"))).toEqual({
      $schema: "https://opencode.ai/config.json",
      mcp: {
        servers: {
          libredb: {
            type: "remote",
            url: URL,
            oauth: false,
            headers: { Authorization: "Bearer {env:LIBREDB_MCP_TOKEN}" },
          },
        },
      },
    });
  });

  test("no snippet carries a token in a URL or anything shaped like a JWT", () => {
    for (const config of configs) {
      expect(config.snippet).not.toMatch(/[?&](?:token|access_token)=/);
      expect(config.snippet).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
    }
  });

  test("the names the snippets share", () => {
    expect([MCP_TOKEN_ENV_NAME, MCP_TOKEN_PLACEHOLDER, MCP_VSCODE_INPUT_ID]).toEqual([
      "LIBREDB_MCP_TOKEN",
      "<your-mcp-token>",
      "libredb-mcp-token",
    ]);
  });
});

describe("an address of any characters a path may hold", () => {
  const read = mcpAddress(`https://studio.test/;echo$IFS'RAN'|tee$IFS'/dev/stderr';"\\\${HOME}\`id\`&/api/mcp`);
  const address = "address" in read ? read.address : "";
  const given = mcpClientConfigs(address);
  const of = (id: string) => given.find((config) => config.id === id)!.snippet;

  // The characters of a shell stay in the path of an address, and a double quote, a backslash and a brace do not. So the
  // quoted text of TOML ends where it should, and no client finds a variable of its own in the address.
  test("stands in JSON and TOML as it is", () => {
    expect(address).toStartWith("https://studio.test/;echo$IFS'RAN'|tee$IFS'/dev/stderr';");
    expect(address).not.toMatch(/["\\{}]/);
    expect(Bun.TOML.parse(of("codex"))).toMatchObject({ mcp_servers: { libredb: { url: address } } });
    for (const { language, snippet: text } of given) {
      if (language === "json") expect(JSON.stringify(JSON.parse(text))).toContain(JSON.stringify(address));
    }
  });

  testIf(missingPosixShell("bash"), "is one argument of the shell line, and nothing but claude runs", () => {
    const token = randomUUID();
    const { stdout, stderr, status } = spawnSync(
      posixShell("bash")!,
      ["-c", `claude() { printf '%s\\n' "$@"; }\n${of("claude-code-cli")}`],
      {
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: process.env.PATH, [MCP_TOKEN_ENV_NAME]: token },
        timeout: 20_000,
      },
    );
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout.trimEnd().split("\n")).toEqual([
      ...["mcp", "add", "--transport", "http", "libredb"],
      address.replaceAll("'", "%27"),
      ...["--header", `Authorization: Bearer ${token}`],
    ]);
  });
});
