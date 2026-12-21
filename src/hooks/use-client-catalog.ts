"use client";

/**
 * The page's engine catalog: the client catalog the browser's readers decide with (`ClientCatalog`,
 * src/lib/catalog/client-catalog.ts).
 *
 * `EngineCatalogValue` holds one catalog for the components under it, and `useEngineCatalog` reads it. Studio's
 * authenticated pages render `EngineCatalogProvider` (src/components/client-catalog-provider.tsx), which reads
 * GET /api/engines and renders this value once it answers; the published `StudioWorkspace`, and each published
 * component that reads the catalog (src/workspace/library-components.tsx), renders it with the catalog its bundle
 * composes (src/workspace/library-catalog.ts). The context holds no default catalog: a reader rendered
 * outside a value is refused by name, never answered without the server's catalog, so a page that does not read the server's
 * catalog cannot pass for one that does. The catalog object is fixed for the life of its value, so an effect that lists
 * it among its dependencies runs as it did before.
 */
import { createContext, createElement, type ReactNode, useContext } from "react";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";

const EngineCatalogContext = createContext<ClientCatalog | null>(null);

/** A reader of the engine catalog rendered outside an `EngineCatalogValue`. */
export class EngineCatalogOutsideProviderError extends Error {
  constructor() {
    super(
      "useEngineCatalog was called outside an engine catalog provider: Studio's authenticated pages render EngineCatalogProvider and the published StudioWorkspace and each published component that reads the catalog render the library's catalog, so this is a defect of the calling component's place.",
    );
    this.name = "EngineCatalogOutsideProviderError";
  }
}

/** Renders `children` with `catalog` as the page's engine catalog. The app's provider and the library both render it. */
export function EngineCatalogValue({ catalog, children }: { catalog: ClientCatalog; children: ReactNode }): ReactNode {
  return createElement(EngineCatalogContext.Provider, { value: catalog }, children);
}

/**
 * The page's engine catalog.
 *
 * @throws {EngineCatalogOutsideProviderError} Outside an `EngineCatalogValue`.
 */
export function useEngineCatalog(): ClientCatalog {
  const catalog = useContext(EngineCatalogContext);
  if (catalog === null) throw new EngineCatalogOutsideProviderError();
  return catalog;
}
