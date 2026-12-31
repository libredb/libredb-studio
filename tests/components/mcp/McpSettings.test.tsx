import "../../setup-dom";

import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { McpSettings } from "@/components/mcp/McpSettings";
import { mcpClientConfigs } from "@/lib/mcp/client-config";
import { logger } from "@/lib/logger";
import {
  MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownConnectionsUnavailableSentence,
} from "@/lib/own-connections/sentences";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";

/**
 * The MCP settings screen (#246), in its simplest form: the channel's states, the zero-state
 * explanation, a token shown once with a copy button and written nowhere, and the client snippets
 * exactly as client-config.ts builds them for the deployment's URL.
 */

const URL = "https://studio.example.com/api/mcp";
const READY = { state: "ready", problems: [], url: URL, tokenTtlDays: 30, visibleConnections: 2 };
const TOKEN = "minted-token-value-written-in-words";
const MINTED = { token: TOKEN, expiresAt: "2026-10-26T12:00:00.000Z", url: URL };
const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");

function serve(
  status: object,
  mint: { status: number; json: unknown } = { status: 200, json: MINTED },
  policy: MockFetchResponse | (() => Promise<MockFetchResponse>) = { status: 404, json: { error: "Not found" } },
) {
  return mockGlobalFetch({
    "/api/mcp/token": (request) => (request.method === "POST" ? mint : { json: status }),
    "/api/connections/policy": typeof policy === "function" ? policy : () => policy,
  });
}

/** A policy answer whose `ownConnections` member is `ownConnections`. */
const policyWith = (ownConnections: object): MockFetchResponse => ({
  json: { customConnections: true, ownConnections },
});

beforeEach(() => {
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: { writeText: mock(async () => {}) },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  if (originalClipboard) Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
});

describe("the states", () => {
  test("off says who turns it on, and offers no token", async () => {
    serve({
      state: "off",
      problems: ["LIBREDB_MCP_ENABLED is off: set it to true, on or 1 to enable MCP"],
      url: null,
      tokenTtlDays: 30,
      visibleConnections: 1,
    });
    const { findByText, queryByRole } = render(<McpSettings />);
    const sentence =
      "MCP is off on this server. An administrator turns it on under Admin, Settings where that page can change it, or an operator sets LIBREDB_MCP_ENABLED to true, with LIBREDB_MCP_URL and LIBREDB_MCP_TOKEN_LABEL.";
    expect(await findByText(sentence)).toBeTruthy();
    expect(await findByText("LIBREDB_MCP_ENABLED is off: set it to true, on or 1 to enable MCP")).toBeTruthy();
    expect(queryByRole("button", { name: "Create token" })).toBeNull();
  });

  test("misconfigured lists every problem, and offers no token", async () => {
    const problems = [
      "LIBREDB_MCP_URL is not set: set it to the address clients use, such as https://studio.example.com/api/mcp",
      "LIBREDB_MCP_TOKEN_LABEL is not set: set it to any value, and change it to revoke every MCP token at once",
    ];
    serve({ state: "misconfigured", problems, url: null, tokenTtlDays: 30, visibleConnections: 0 });
    const { findByText, getByText, queryByRole } = render(<McpSettings />);
    const sentence = "MCP is not ready on this server. An administrator or operator has to fix every problem below.";
    expect(await findByText(sentence)).toBeTruthy();
    for (const problem of problems) expect(getByText(problem)).toBeTruthy();
    expect(queryByRole("button", { name: "Create token" })).toBeNull();
  });

  test("settings that could not be read are nobody's to fix, and no token is offered", async () => {
    const problem = unknownSettingSentence("LIBREDB_MCP_TOKEN_LABEL", "unread");
    const status = { url: null, tokenTtlDays: 30, visibleConnections: 0 };
    serve({ ...status, state: "misconfigured", isUnread: true, problems: [problem] });
    const { findByText, getByText, queryByText, queryByRole } = render(<McpSettings />);
    expect(
      await findByText("MCP is not ready on this server yet, because Studio could not read its settings."),
    ).toBeTruthy();
    expect(getByText(problem)).toBeTruthy();
    expect(queryByText(/has to fix/)).toBeNull();
    expect(queryByRole("button", { name: "Create token" })).toBeNull();
  });

  test("a switch that is not known says so, tells nobody to set a variable, and offers no token", async () => {
    const problem = unknownSettingSentence("LIBREDB_MCP_ENABLED", "unread");
    serve({ state: "unknown", problems: [problem], url: null, tokenTtlDays: null, visibleConnections: 1 });
    const { findByText, getByText, queryByText, queryByRole } = render(<McpSettings />);
    expect(
      await findByText("Studio does not know whether MCP is on, so MCP is not served until it does."),
    ).toBeTruthy();
    expect(getByText(problem)).toBeTruthy();
    expect(queryByText(/An operator/)).toBeNull();
    expect(queryByRole("button", { name: "Create token" })).toBeNull();
  });

  test("ready shows the address, the connection count and the Create token button", async () => {
    serve(READY);
    const { findByText, findByRole } = render(<McpSettings />);
    expect(await findByText(URL)).toBeTruthy();
    expect(await findByText("You can reach 2 opted-in connections.")).toBeTruthy();
    expect(await findByRole("button", { name: "Create token" })).toBeTruthy();
  });
});

describe("the introduction", () => {
  test("says what an AI client runs through MCP, and that MCP needs no LLM provider", async () => {
    serve(READY);
    const { findByText, getByText, queryByText } = render(<McpSettings />);
    expect(
      await findByText(
        "An AI client of your own reads the opted-in connections of this server and runs bounded, read-only statements in each engine's own language with a token minted for you.",
      ),
    ).toBeTruthy();
    expect(getByText("The model runs in your client, so MCP needs no LLM provider on this server.")).toBeTruthy();
    expect(queryByText(/read-only SQL/)).toBeNull();
  });
});

describe("the connection count", () => {
  test("at zero explains the empty list and the fix", async () => {
    serve({ ...READY, visibleConnections: 0 });
    const { findByText } = render(<McpSettings />);
    expect(
      await findByText(
        "No connection is opted in for you: an operator adds mcp: true to a seed connection, and until then list_connections answers an empty list.",
      ),
    ).toBeTruthy();
  });

  test("at zero, while your own connections are unavailable, names the operator's seed connection alone", async () => {
    serve({ ...READY, visibleConnections: 0 }, undefined, policyWith({ available: false, unmet: ["SWITCH_OFF"] }));
    const { findByText } = render(<McpSettings />);
    expect(await findByText(ownConnectionsUnavailableSentence("SWITCH_OFF"))).toBeTruthy();
    expect(
      await findByText(
        "No connection is opted in for you: an operator adds mcp: true to a seed connection, and until then list_connections answers an empty list.",
      ),
    ).toBeTruthy();
  });

  test("at zero, while your own connections are available, names both ways a connection is listed", async () => {
    serve({ ...READY, visibleConnections: 0 }, undefined, policyWith({ available: true, unmet: [] }));
    const { findByText, queryByText } = render(<McpSettings />);
    expect(
      await findByText(
        "No connection is listed for you yet: an operator adds mcp: true to a seed connection, or you tick Expose to MCP clients in the AI access panel of a connection of your own, and until then list_connections answers an empty list.",
      ),
    ).toBeTruthy();
    expect(queryByText(/^No connection is opted in for you/)).toBeNull();
  });

  test("counts one connection in the singular", async () => {
    serve({ ...READY, visibleConnections: 1 });
    const { findByText } = render(<McpSettings />);
    expect(await findByText("You can reach 1 opted-in connection.")).toBeTruthy();
  });

  test("says it is unknown when the seed file or the stored connections cannot be read", async () => {
    serve({ ...READY, visibleConnections: null });
    const { findByText } = render(<McpSettings />);
    expect(
      await findByText(
        "The connections you can reach are unknown, because the seed file or your stored connections could not be read.",
      ),
    ).toBeTruthy();
  });
});

describe("your own connections (#3632)", () => {
  test("while available, says how to expose a connection of your own", async () => {
    serve(READY, undefined, policyWith({ available: true, unmet: [] }));
    const { findByTestId } = render(<McpSettings />);
    expect((await findByTestId("mcp-own-connections")).textContent).toBe(MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE);
  });

  test("while unavailable, says every unmet condition, one sentence each", async () => {
    serve(READY, undefined, policyWith({ available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] }));
    const { findByTestId } = render(<McpSettings />);
    expect((await findByTestId("mcp-own-connections")).textContent).toBe(
      `${ownConnectionsUnavailableSentence("STORAGE_LOCAL")} ${ownConnectionsUnavailableSentence("SWITCH_OFF")}`,
    );
  });

  test.each([
    ["the policy read failed", { status: 500, json: { error: "down" } }],
    ["the policy carries no ownConnections", { json: { customConnections: true } }],
  ] as const)("says it could not read the policy when %s", async (_, policy) => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      serve(READY, undefined, policy);
      const { findByTestId } = render(<McpSettings />);
      expect((await findByTestId("mcp-own-connections")).textContent).toBe(
        ownConnectionsUnavailableSentence("POLICY_UNREAD"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("draws no paragraph of its own while the policy read has not answered", async () => {
    const held = Promise.withResolvers<MockFetchResponse>();
    serve(READY, undefined, () => held.promise);
    const { findByText, queryByTestId } = render(<McpSettings />);
    expect(await findByText("You can reach 2 opted-in connections.")).toBeTruthy();
    expect(queryByTestId("mcp-own-connections")).toBeNull();
    held.resolve(policyWith({ available: true, unmet: [] }));
    await waitFor(() => expect(queryByTestId("mcp-own-connections")).not.toBeNull());
  });
});

describe("minting", () => {
  test("shows the token once with a copy button and its expiry, and writes it to no storage and no URL", async () => {
    const fetches = serve(READY);
    const localWrites = spyOn(globalThis.localStorage, "setItem");
    try {
      const { findByRole, findByTestId, findByText } = render(<McpSettings />);
      fireEvent.click(await findByRole("button", { name: "Create token" }));
      expect((await findByTestId("mcp-token-value")).textContent).toBe(TOKEN);
      expect(
        await findByText(
          "It expires on 2026-10-26. Changing the MCP token label (LIBREDB_MCP_TOKEN_LABEL) ends every MCP token at once.",
        ),
      ).toBeTruthy();
      expect(await findByText(/it is not shown again/)).toBeTruthy();
      fireEvent.click(await findByTestId("mcp-token-copy"));
      await waitFor(() => expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith(TOKEN));
      expect(fetches.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
      expect(localWrites).not.toHaveBeenCalled();
      expect(globalThis.location.href).not.toContain(TOKEN);
    } finally {
      localWrites.mockRestore();
    }
  });

  test("the component's source names no browser storage", () => {
    const source = readFileSync(join(import.meta.dir, "../../../src/components/mcp/McpSettings.tsx"), "utf8");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });

  test("shows the server's reason and problems when minting is refused", async () => {
    serve(READY, {
      status: 409,
      json: {
        error: "MCP tokens cannot be issued on this server",
        problems: [
          "LIBREDB_MCP_TOKEN_LABEL is not set: set it to any value, and change it to revoke every MCP token at once",
        ],
      },
    });
    const { findByRole, findByText } = render(<McpSettings />);
    fireEvent.click(await findByRole("button", { name: "Create token" }));
    expect((await findByRole("alert")).textContent).toContain("MCP tokens cannot be issued on this server");
    expect(await findByText(/LIBREDB_MCP_TOKEN_LABEL is not set/)).toBeTruthy();
  });

  test("says the status could not be read when the status request fails", async () => {
    mockGlobalFetch({ "/api/mcp/token": { status: 500, json: { error: "server fault" } } });
    const { findByText } = render(<McpSettings />);
    expect(await findByText("The MCP status could not be read. Reload the page to try again.")).toBeTruthy();
  });

  test("says the token could not be created when the minting request itself fails", async () => {
    mockGlobalFetch({
      "/api/mcp/token": (request) => {
        if (request.method === "POST") throw new TypeError("the network is unreachable");
        return { json: READY };
      },
    });
    const { findByRole, queryByTestId } = render(<McpSettings />);
    fireEvent.click(await findByRole("button", { name: "Create token" }));
    expect((await findByRole("alert")).textContent).toBe("The token could not be created. Try again.");
    expect(queryByTestId("mcp-token-value")).toBeNull();
  });
});

describe("the client configuration", () => {
  test("renders every snippet exactly as client-config.ts builds it for the deployment's URL", async () => {
    serve(READY);
    const { findByText, getByTestId } = render(<McpSettings />);
    expect(await findByText("Client configuration")).toBeTruthy();
    const configs = mcpClientConfigs(URL);
    expect(configs.length).toBeGreaterThan(0);
    for (const config of configs) {
      expect(getByTestId(`mcp-snippet-${config.id}`).textContent).toBe(config.snippet);
    }
  });

  test("shows OpenCode's opencode.json snippet with its heading and file", async () => {
    serve(READY);
    const { findByTestId } = render(<McpSettings />);
    const snippet = await findByTestId("mcp-snippet-opencode");
    expect(JSON.parse(snippet.textContent ?? "")).toMatchObject({
      mcp: { servers: { libredb: { type: "remote", url: URL } } },
    });
    const article = snippet.closest("article");
    expect(article?.querySelector("h3")?.textContent).toBe("OpenCode");
    expect(article?.textContent).toContain("In opencode.json:");
  });
});
