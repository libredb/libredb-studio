/**
 * The requests that ask a model server for its window, under one set of rules (#3883).
 *
 * Only the origin of the configured base URL, no redirect followed, the credential of the model call, 3 seconds and at
 * most 4 MiB for one answer. Whatever goes wrong with a request means one thing, that this source did not answer: a
 * gateway may allow the model call and refuse its list, and such a set-up works. A wrong key or an unreachable server
 * is reported by the model call itself, so nothing is hidden by asking the next source.
 */

import type { StatedWindow, WindowOverflow } from "./model-window";

/** How long one question about the window may take, its body included. Loading a model is bounded by the caller. */
const REQUEST_TIMEOUT_MS = 3_000;

/** The longest body read. A gateway's list of every model it knows is under 1 MiB. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The transport, structural for the reason `AgentFetch` in `provider-registry.ts` gives. */
export type WindowFetch = (input: string, init: RequestInit) => Promise<Response>;

/** Where the configured model is served, and what authenticates a request there. */
export interface WindowEndpoint {
  readonly model: string;
  /** The base URL of the model call, its version path included. */
  readonly baseUrl: string;
  /** The credential headers of the model call; empty for a server that takes none. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface WindowReadOptions {
  readonly fetch?: WindowFetch;
  /**
   * Given when a question is about to be asked: a model its server states no window for before it is in memory is
   * loaded, for at most this long. Absent, nothing is ever loaded.
   */
  readonly loadTimeoutMs?: number;
}

/** A model server whose answer tells it apart from the others, whatever kind it is configured as. */
export type ModelServerProduct = "ollama" | "llama.cpp";

/** What asking about a window established, and what was asked. */
export interface WindowReading {
  /** The origin that was asked, or the configured value where it is no URL. */
  readonly address: string;
  /** The paths that were asked, in order. */
  readonly asked: readonly string[];
  readonly overflow: WindowOverflow;
  /** `not-loaded` only without a `loadTimeoutMs`: the server decides the size when it loads the model. */
  readonly outcome: StatedWindow | "not-stated" | "not-loaded";
  /** Which server answered. Absent when its answer does not tell. */
  readonly server?: ModelServerProduct;
}

/** One server, asked path by path. */
export class WindowSource {
  readonly address: string;
  /** The path of the base URL, without a trailing slash. */
  readonly basePath: string;
  private readonly asked: string[] = [];

  constructor(
    private readonly endpoint: WindowEndpoint,
    private readonly options: WindowReadOptions,
  ) {
    const url = URL.canParse(endpoint.baseUrl) ? new URL(endpoint.baseUrl) : null;
    // `localhost:11434/v1` parses, as a scheme with no origin. The value is kept as it was written, so the requests
    // fail as the model call will and an administrator reads what is configured.
    const isAddress = url !== null && url.origin !== "null";
    this.address = isAddress ? url.origin : endpoint.baseUrl;
    this.basePath = isAddress ? url.pathname.replace(/\/+$/, "") : "";
  }

  get(path: string): Promise<unknown> {
    return this.ask(path, { method: "GET" }, REQUEST_TIMEOUT_MS);
  }

  post(path: string, body: Readonly<Record<string, string>>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    const init = { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } };
    return this.ask(path, init, timeoutMs);
  }

  reading(overflow: WindowOverflow, outcome: WindowReading["outcome"], server?: ModelServerProduct): WindowReading {
    const answered = server === undefined ? {} : { server };
    return { address: this.address, asked: this.asked, overflow, outcome, ...answered };
  }

  /** The parsed JSON of a successful answer, or undefined when this source did not answer. */
  private async ask(path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
    this.asked.push(path);
    const send: WindowFetch = this.options.fetch ?? fetch;
    try {
      const response = await send(`${this.address}${path}`, {
        ...init,
        headers: { ...init.headers, ...this.endpoint.headers },
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      return JSON.parse(await boundedText(response));
    } catch {
      // Every failure is the same answer here; the module's header says why.
      return undefined;
    }
  }
}

/** The body as text, given up on as soon as it is longer than `MAX_BODY_BYTES`. */
async function boundedText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    // Leaving the loop cancels the body, so the rest is not downloaded.
    if (size > MAX_BODY_BYTES) throw new Error("the answer is longer than a window reader takes");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
