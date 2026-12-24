/**
 * The transport of every model call: the chat providers and the agent's SDK clients send through it.
 *
 * A key is set for one address, so it stays with that address's origin. Providers name their key header as they like,
 * so the rule names the headers another origin gets and not the ones it does not: a header that is not listed stays
 * behind, whichever provider sets it.
 *
 * Everything else is as the Fetch standard and the runtime have it: which status keeps the method and the body, and that
 * an origin is scheme, host and port.
 */

import { logger } from "@/lib/logger";
import type { LLMConfig } from "../types";
import { withoutModelSecrets } from "./model-secrets";

export type ModelFetch = (address: string | URL, init?: RequestInit) => Promise<Response>;

/** What another origin may have: how to read the body and the answer, and which program asks. */
const HEADERS_FOR_ANOTHER_ORIGIN = ["accept", "content-type", "user-agent"];

const REDIRECTS = [301, 302, 303, 307, 308];

/** The limit of the Fetch standard. */
const MAX_REDIRECTS = 20;

/** The failure in the form Node's fetch gives it, which the providers and the SDK read as a server not reached. */
const notReached = (reason: string): TypeError => new TypeError("fetch failed", { cause: new Error(reason) });

/**
 * @param config - what the calls are made with, so that the log line about another origin holds nothing secret of it
 * @param send - carries each single request; the runtime's `fetch` when absent
 */
export function modelFetch(config: LLMConfig, send: ModelFetch = (address, init) => fetch(address, init)): ModelFetch {
  return async (address, init) => {
    let url = address;
    let request: RequestInit = { ...init, redirect: "manual" };
    for (let followed = 0; ; followed++) {
      const response = await send(url, request);
      const location = response.headers.get("location");
      if (!REDIRECTS.includes(response.status) || location === null) return response;

      // Not awaited: Next splits the body of a GET that has no signal and keeps one half, and the cancel of the other
      // half ends only when both are given up.
      void response.body?.cancel().catch(() => undefined);
      if (followed === MAX_REDIRECTS) throw notReached("redirect count exceeded");
      const next = URL.parse(location, url);
      // Checked here because `fetch` also opens `data:` addresses, and Bun's opens files.
      if (next === null || !["http:", "https:"].includes(next.protocol)) {
        throw notReached("redirect to an address that is not http or https");
      }
      const from = new URL(url);
      const sameOrigin = next.origin === from.origin;
      if (!sameOrigin) {
        logger.warn("The model server redirects to another origin, which gets no key", {
          provider: config.provider,
          from: shownOrigin(from, config),
          to: shownOrigin(next, config),
        });
      }
      // The user name of an address is a credential of its origin too, and none is taken from a redirect.
      next.username = sameOrigin ? from.username : "";
      next.password = sameOrigin ? from.password : "";
      request = requestAfter(response.status, request, sameOrigin);
      url = next;
    }
  };
}

/**
 * An origin as a log line shows it. The server that redirects names the next host, and it knows what it was called with,
 * so the name is read as its texts are, in the small letters a URL writes a host in.
 */
function shownOrigin({ origin }: URL, config: LLMConfig): string {
  const { apiKey, apiUrl } = config;
  return withoutModelSecrets(origin, {
    ...config,
    apiKey: apiKey?.toLowerCase(),
    apiUrl: apiUrl?.toLowerCase(),
  });
}

/** The request a redirect with this status asks for. */
function requestAfter(status: number, request: RequestInit, sameOrigin: boolean): RequestInit {
  const method = request.method ?? "GET";
  const becomesGet = status === 303 ? !["GET", "HEAD"].includes(method) : status < 303 && method === "POST";
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const staysBehind = !sameOrigin && !HEADERS_FOR_ANOTHER_ORIGIN.includes(name);
    if (staysBehind || (becomesGet && name.startsWith("content-"))) headers.delete(name);
  }
  return { ...request, headers, ...(becomesGet ? { method: "GET", body: undefined } : {}) };
}
