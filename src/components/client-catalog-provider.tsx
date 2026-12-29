"use client";

/**
 * The engine catalog of Studio's authenticated pages: one read of GET /api/engines per mount, its children rendered
 * inside `EngineCatalogValue` (src/hooks/use-client-catalog.ts) once the route answers.
 *
 * The read is a plain `appFetch` in the default cache mode, so the browser's HTTP cache revalidates it: the route
 * answers `Cache-Control: private, no-cache` with a strong entity tag, so the browser sends the stored tag with each
 * read and hands the stored body to the page when the route answers 304. The provider holds no tag and no catalog
 * across mounts.
 *
 * Until the route answers, the provider shows a loading view. A read that fails is shown by name with a Retry that
 * reads again: a status other than 200 is `EngineCatalogReadError`, naming the status and the body's code and error;
 * a body that is not a client catalog is `readClientCatalog`'s `ClientCatalogShapeError`; a network failure is the
 * fetch's own error. A 401 carrying the session-required code is also reported by `appFetch`, which sends the tab to
 * sign in. No failure is answered with a bundled catalog. A read still pending when the provider unmounts is aborted,
 * and its answer, if any, is dropped with the provider.
 */
import { type ReactNode, useEffect, useState } from "react";
import { ViewLoading } from "@/components/LazyView";
import { Button } from "@/components/ui/button";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import { type ClientCatalog, readClientCatalog } from "@/lib/catalog/client-catalog";
import { appFetch } from "@/lib/config/base-path";

/** The words of a body's `code` and `error`, when it has either as text. */
function bodyWords(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const { code, error } = body as { code?: unknown; error?: unknown };
  const words = [code, error].filter((word): word is string => typeof word === "string" && word !== "");
  return words.length === 0 ? null : words.join(": ");
}

/** GET /api/engines answered a status other than 200. */
export class EngineCatalogReadError extends Error {
  /**
   * @param status The status the route answered.
   * @param body The answer's JSON body, or null when it had none.
   */
  constructor(
    readonly status: number,
    body: unknown,
  ) {
    const words = bodyWords(body);
    const said = body === null ? " with no JSON body" : words === null ? " with no error in its body" : ` (${words})`;
    super(`GET /api/engines answered ${status}${said}, so this page has no engine catalog to read.`);
    this.name = "EngineCatalogReadError";
  }
}

/** Reads GET /api/engines once with `signal`. */
async function readEngineCatalog(signal: AbortSignal): Promise<ClientCatalog> {
  const response = await appFetch("/api/engines", { signal });
  if (response.status !== 200) {
    const body: unknown = await response.json().catch(() => null);
    throw new EngineCatalogReadError(response.status, body);
  }
  return readClientCatalog(await response.json());
}

type ReadState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly sentence: string }
  | { readonly kind: "ready"; readonly catalog: ClientCatalog };

/** The sentence a failed read is shown with: the error's name and message, or the thrown value as text. */
function failureSentence(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * One read of GET /api/engines, from its mount: `children` inside `EngineCatalogValue` once it answers, a loading view
 * until then, and the failure's sentence with a Retry, which `onRetry` answers by mounting a new read.
 */
function EngineCatalogRead({ children, onRetry }: { children: ReactNode; onRetry: () => void }): ReactNode {
  const [state, setState] = useState<ReadState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    readEngineCatalog(controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) setState({ kind: "ready", catalog });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ kind: "failed", sentence: failureSentence(error) });
      },
    );
    return () => controller.abort();
  }, []);

  if (state.kind === "ready") return <EngineCatalogValue catalog={state.catalog}>{children}</EngineCatalogValue>;
  if (state.kind === "loading") return <ViewLoading label="Loading the engine catalog" className="h-screen" />;
  return (
    <div className="h-screen w-full flex flex-col items-center justify-center gap-3 bg-sunken p-6 text-center">
      <p role="alert" className="max-w-xl text-sm text-danger">
        {state.sentence}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/**
 * Reads GET /api/engines once per mount and renders `children` inside `EngineCatalogValue` once it answers: a loading
 * view until then, and a named error with a retry if the read fails. Each retry mounts a new read, keyed by its count.
 */
export function EngineCatalogProvider({ children }: { children: ReactNode }): ReactNode {
  const [attempt, setAttempt] = useState(0);
  return (
    <EngineCatalogRead key={attempt} onRetry={() => setAttempt((count) => count + 1)}>
      {children}
    </EngineCatalogRead>
  );
}
