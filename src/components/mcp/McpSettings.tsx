"use client";

import React, { useEffect, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { appFetch } from "@/lib/config/base-path";
import {
  OWN_CONNECTIONS_PENDING,
  type OwnConnectionsKnown,
  ownConnectionsKnownOf,
  readConnectionPolicy,
} from "@/lib/connection-policy";
import { mcpClientConfigs } from "@/lib/mcp/client-config";
import {
  MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownConnectionsRefusal,
  ownConnectionsUnavailableSentence,
} from "@/lib/own-connections/sentences";

/**
 * The MCP settings screen (#246), in its simplest form; its visual design is later work.
 *
 * It shows whether MCP is ready on this server and, when it is not, who sets what; how
 * many opted-in connections the user reaches, with the empty-list explanation at zero; whether MCP may list the
 * user's own connections, read from the connection policy (#3632); a
 * token minted on request and shown once; and each client's configuration for the deployment's
 * URL. The token lives in component state only: never in browser storage and never in a URL.
 */

interface McpStatus {
  readonly state: "off" | "unknown" | "misconfigured" | "ready";
  /** Set where the only problem is that Studio could not read its settings. */
  readonly isUnread?: true;
  readonly problems: readonly string[];
  readonly url: string | null;
  readonly tokenTtlDays: number | null;
  readonly visibleConnections: number | null;
}

interface MintedToken {
  readonly token: string;
  readonly expiresAt: string;
  readonly url: string;
}

interface MintRefusal {
  readonly error: string;
  readonly problems: readonly string[];
}

type Status =
  { readonly kind: "loading" } | { readonly kind: "failed" } | { readonly kind: "loaded"; readonly status: McpStatus };

/**
 * The connection count's sentence; at zero it names the ways a connection is listed, the user's own tick only while
 * MCP may list the user's own connections (`ownAvailable`).
 */
function connectionsSentence(count: number | null, ownAvailable: boolean): string {
  if (count === null)
    return "The connections you can reach are unknown, because the seed file or your stored connections could not be read.";
  if (count === 0 && ownAvailable) {
    return "No connection is listed for you yet: an operator adds mcp: true to a seed connection, or you tick Expose to MCP clients in the AI access panel of a connection of your own, and until then list_connections answers an empty list.";
  }
  if (count === 0) {
    return "No connection is opted in for you: an operator adds mcp: true to a seed connection, and until then list_connections answers an empty list.";
  }
  return count === 1 ? "You can reach 1 opted-in connection." : `You can reach ${count} opted-in connections.`;
}

/** The own connections paragraph: how to expose one while available, else the sentence of every unmet condition. */
function ownConnectionsSentence(own: Exclude<OwnConnectionsKnown, { readonly state: "pending" }>): string {
  if (own.state === "unread") return ownConnectionsUnavailableSentence("POLICY_UNREAD");
  const { available, unmet } = own.availability;
  return available ? MCP_OWN_CONNECTIONS_AVAILABLE_SENTENCE : ownConnectionsRefusal(unmet);
}

export function McpSettings() {
  const [loaded, setLoaded] = useState<Status>({ kind: "loading" });
  const [minted, setMinted] = useState<MintedToken | null>(null);
  const [refusal, setRefusal] = useState<MintRefusal | null>(null);
  const [minting, setMinting] = useState(false);
  // Nothing is drawn of the user's own connections before the policy read answers (OWN_CONNECTIONS_PENDING).
  const [ownConnections, setOwnConnections] = useState<OwnConnectionsKnown>(OWN_CONNECTIONS_PENDING);

  useEffect(() => {
    let current = true;
    appFetch("/api/mcp/token")
      .then(async (response) => {
        if (!response.ok) throw new Error(`status ${response.status}`);
        return (await response.json()) as McpStatus;
      })
      .then((status) => current && setLoaded({ kind: "loaded", status }))
      .catch(() => current && setLoaded({ kind: "failed" }));
    // The policy read answers every failure as a policy without `ownConnections`, so it never rejects.
    void readConnectionPolicy().then((policy) => current && setOwnConnections(ownConnectionsKnownOf(policy)));
    return () => {
      current = false;
    };
  }, []);

  async function mint() {
    setMinting(true);
    setRefusal(null);
    try {
      const response = await appFetch("/api/mcp/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const body = (await response.json()) as MintedToken & Partial<MintRefusal>;
      if (response.ok) setMinted(body);
      else setRefusal({ error: body.error ?? "The token could not be created.", problems: body.problems ?? [] });
    } catch {
      setRefusal({ error: "The token could not be created. Try again.", problems: [] });
    } finally {
      setMinting(false);
    }
  }

  if (loaded.kind === "loading")
    return <main className="p-6 text-sm text-fg-secondary">Reading the MCP status...</main>;
  if (loaded.kind === "failed") {
    return (
      <main className="p-6 text-sm text-fg-secondary">
        The MCP status could not be read. Reload the page to try again.
      </main>
    );
  }
  const { status } = loaded;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6 text-sm text-fg-secondary">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold text-fg-bright">MCP</h1>
        <p>
          An AI client of your own reads the opted-in connections of this server and runs bounded, read-only statements
          in each engine&apos;s own language with a token minted for you.
        </p>
        <p>The model runs in your client, so MCP needs no LLM provider on this server.</p>
      </header>

      <section aria-labelledby="mcp-status" className="space-y-2">
        <h2 id="mcp-status" className="font-medium text-fg-bright">
          Status
        </h2>
        {status.state === "off" && (
          <p>
            MCP is off on this server. An administrator turns it on under Admin, Settings where that page can change it,
            or an operator sets LIBREDB_MCP_ENABLED to true, with LIBREDB_MCP_URL and LIBREDB_MCP_TOKEN_LABEL.
          </p>
        )}
        {status.state === "unknown" && (
          <p>Studio does not know whether MCP is on, so MCP is not served until it does.</p>
        )}
        {status.state === "misconfigured" && (
          <p>
            {status.isUnread
              ? "MCP is not ready on this server yet, because Studio could not read its settings."
              : "MCP is not ready on this server. An administrator or operator has to fix every problem below."}
          </p>
        )}
        {status.state === "ready" && (
          <p>
            MCP is ready at <code>{status.url}</code>
          </p>
        )}
        {status.problems.length > 0 && (
          <ul className="list-disc pl-5">
            {status.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        <p>
          {connectionsSentence(
            status.visibleConnections,
            ownConnections.state === "answered" && ownConnections.availability.available,
          )}
        </p>
        {ownConnections.state !== "pending" && (
          <p data-testid="mcp-own-connections">{ownConnectionsSentence(ownConnections)}</p>
        )}
      </section>

      {status.state === "ready" && (
        <section aria-labelledby="mcp-token" className="space-y-2">
          <h2 id="mcp-token" className="font-medium text-fg-bright">
            Your token
          </h2>
          {minted === null ? (
            <>
              <p>
                A token is valid for {status.tokenTtlDays} days and carries your current role. It is shown once, when
                you create it.
              </p>
              <Button type="button" onClick={() => void mint()} disabled={minting}>
                Create token
              </Button>
              {refusal !== null && (
                <div role="alert" className="space-y-1 text-danger">
                  <p>{refusal.error}</p>
                  {refusal.problems.map((problem) => (
                    <p key={problem}>{problem}</p>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <p>Copy this token now: it is not shown again, and nothing about it is stored.</p>
              <pre data-testid="mcp-token-value" className="overflow-x-auto rounded bg-raised p-2 font-mono">
                {minted.token}
              </pre>
              <CopyButton text={minted.token} testId="mcp-token-copy" label="Copy token" />
              <p>
                It expires on {minted.expiresAt.slice(0, 10)}. Changing the MCP token label (LIBREDB_MCP_TOKEN_LABEL)
                ends every MCP token at once.
              </p>
            </>
          )}
        </section>
      )}

      {status.url !== null && (
        <section aria-labelledby="mcp-clients" className="space-y-4">
          <h2 id="mcp-clients" className="font-medium text-fg-bright">
            Client configuration
          </h2>
          <p>Where a snippet reads LIBREDB_MCP_TOKEN, set that variable to your token. Never commit a token.</p>
          {mcpClientConfigs(status.url).map((config) => (
            <article key={config.id} className="space-y-1">
              <h3 className="text-fg-bright">{config.client}</h3>
              <p>In {config.file}:</p>
              <pre data-testid={`mcp-snippet-${config.id}`} className="overflow-x-auto rounded bg-raised p-2 font-mono">
                {config.snippet}
              </pre>
              <CopyButton text={config.snippet} testId={`mcp-snippet-copy-${config.id}`} />
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
