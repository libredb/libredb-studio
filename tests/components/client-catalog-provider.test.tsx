/**
 * The app's engine catalog provider (src/components/client-catalog-provider.tsx): one read of GET /api/engines per mount
 * in the default cache mode, a loading view until it answers, a named error with a retry when it fails, and its
 * children rendered with the catalog once it answers.
 *
 * Every pending read is a promise the test settles itself, so no timer is awaited before an assertion.
 */
import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { EngineCatalogProvider, EngineCatalogReadError } from "@/components/client-catalog-provider";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { bundledClientCatalog } from "../helpers/engine-catalog";
import { type MockFetchResponse, mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";

/** A child that reads the catalog and draws the ids it serves. */
function CatalogReader({ onRead }: { onRead?: (catalog: ClientCatalog) => void }) {
  const catalog = useEngineCatalog();
  onRead?.(catalog);
  return <p data-testid="catalog-reader">{catalog.engines.map(({ id }) => id).join(",")}</p>;
}

/** A response the test answers when it chooses. */
function deferred(): { promise: Promise<MockFetchResponse>; resolve: (response: MockFetchResponse) => void } {
  let resolve: (response: MockFetchResponse) => void = () => undefined;
  const promise = new Promise<MockFetchResponse>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

describe("EngineCatalogProvider", () => {
  test("the provider reads GET /api/engines once in the default cache mode and renders its children with the catalog", async () => {
    const catalog = bundledClientCatalog();
    const fetchMock = mockGlobalFetch({ "/api/engines": { json: catalog } });
    let read: ClientCatalog | undefined;
    const { findByTestId } = render(
      <EngineCatalogProvider>
        <CatalogReader
          onRead={(value) => {
            read = value;
          }}
        />
      </EngineCatalogProvider>,
    );
    const reader = await findByTestId("catalog-reader");
    expect(reader.textContent).toBe(catalog.engines.map(({ id }) => id).join(","));
    expect(read).toEqual(catalog);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe("/api/engines");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init !== undefined && "cache" in init).toBe(false);
  });

  test("the provider shows a loading view until the catalog answers", async () => {
    const answer = deferred();
    mockGlobalFetch({ "/api/engines": () => answer.promise });
    const { getByTestId, queryByTestId, findByTestId } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    expect(getByTestId("view-loading").getAttribute("aria-label")).toBe("Loading the engine catalog");
    expect(queryByTestId("catalog-reader")).toBeNull();
    await act(async () => {
      answer.resolve({ json: bundledClientCatalog() });
    });
    expect(await findByTestId("catalog-reader")).not.toBeNull();
    expect(queryByTestId("view-loading")).toBeNull();
  });

  test("a failed read is shown by name with a retry that reads again", async () => {
    let reads = 0;
    const fetchMock = mockGlobalFetch({
      "/api/engines": () => {
        reads += 1;
        if (reads === 1) return { status: 500, json: { error: "The catalog failed.", code: "INTERNAL_ERROR" } };
        if (reads === 2) return { status: 401, json: { error: "Authentication required", code: "AUTH_REQUIRED" } };
        if (reads === 3) return { status: 502, text: "Bad gateway" };
        return { json: bundledClientCatalog() };
      },
    });
    const { findByRole, getByRole, findByTestId } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    const first = await findByRole("alert");
    expect(first.textContent).toContain("EngineCatalogReadError");
    expect(first.textContent).toContain("500");
    expect(first.textContent).toContain("INTERNAL_ERROR");
    expect(first.textContent).toContain("The catalog failed.");

    fireEvent.click(getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(getByRole("alert").textContent).toContain("401"));
    expect(getByRole("alert").textContent).toContain("AUTH_REQUIRED");

    fireEvent.click(getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(getByRole("alert").textContent).toContain("502"));
    expect(getByRole("alert").textContent).toContain("no JSON body");

    fireEvent.click(getByRole("button", { name: "Retry" }));
    expect(await findByTestId("catalog-reader")).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  test("a network failure is shown by name with its own message", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const { findByRole } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    const alert = await findByRole("alert");
    expect(alert.textContent).toContain("TypeError");
    expect(alert.textContent).toContain("Failed to fetch");
  });

  test("a read that fails with a value that is not an error shows that value as text", async () => {
    const thrown = `refused-${crypto.randomUUID()}`;
    globalThis.fetch = (() => Promise.reject(thrown)) as unknown as typeof fetch;
    const { findByRole } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    expect((await findByRole("alert")).textContent).toBe(thrown);
  });

  test("a body that is not a client catalog is refused by name", async () => {
    mockGlobalFetch({ "/api/engines": { json: { engines: [], unavailable: "none" } } });
    const { findByRole } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    const alert = await findByRole("alert");
    expect(alert.textContent).toContain("ClientCatalogShapeError");
    expect(alert.textContent).toContain("has no unavailable array");
  });

  test("a read still pending when the provider unmounts is aborted and changes nothing", async () => {
    const answer = deferred();
    let signal: AbortSignal | null | undefined;
    mockGlobalFetch({
      "/api/engines": (request) => {
        signal = request.signal;
        return answer.promise;
      },
    });
    const { unmount } = render(
      <EngineCatalogProvider>
        <CatalogReader />
      </EngineCatalogProvider>,
    );
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      answer.resolve({ json: bundledClientCatalog() });
    });
  });

  test("the read error names its status, its body's error and its code", () => {
    const error = new EngineCatalogReadError(500, { error: "Broken.", code: "INTERNAL_ERROR" });
    expect(error.name).toBe("EngineCatalogReadError");
    expect(error.status).toBe(500);
    expect(error.message).toBe(
      "GET /api/engines answered 500 (INTERNAL_ERROR: Broken.), so this page has no engine catalog to read.",
    );
    expect(new EngineCatalogReadError(503, null).message).toBe(
      "GET /api/engines answered 503 with no JSON body, so this page has no engine catalog to read.",
    );
    expect(new EngineCatalogReadError(500, { other: true }).message).toBe(
      "GET /api/engines answered 500 with no error in its body, so this page has no engine catalog to read.",
    );
  });
});
