/**
 * The browser's engine catalog for hook and component tests.
 *
 * `useEngineCatalog()` throws outside an `EngineCatalogValue`, as the app and the library render one around every reader
 * (src/hooks/use-client-catalog.ts). A test that renders a reader of the catalog imports `renderWithEngineCatalog` and
 * `renderHookWithEngineCatalog` under the testing library's own names (`as render`, `as renderHook`), so each of its
 * render calls is wrapped in the catalog without a change at the call site: the bundled catalog, the one GET /api/engines
 * answers with nothing installed, unless the call names another in `catalog`. A wrapper the call passes renders inside
 * the catalog.
 *
 * The catalog is the browser's copy: the composed catalog's canonical text parsed back, as `fetch` hands the page the
 * route's body. A catalog with planted package engines is in ./planted-client-catalog.
 */
import {
  type RenderHookOptions,
  type RenderHookResult,
  type RenderOptions,
  type RenderResult,
  render,
  renderHook,
} from "@testing-library/react";
import type { JSXElementConstructor, ReactElement, ReactNode } from "react";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { EngineCatalogValue } from "@/hooks/use-client-catalog";

/** The browser's copy of the bundled catalog: the legacy records' client catalog, through its canonical text. */
export function bundledClientCatalog(): ClientCatalog {
  return JSON.parse(canonicalJsonText(clientCatalogOf(LEGACY_ENGINES, new Map()), "bundled client catalog"));
}

/** The wrapper that renders `wrapper` (or the children alone) inside `catalog`. */
function catalogWrapper(
  catalog: ClientCatalog,
  wrapper: JSXElementConstructor<{ children: ReactNode }> | undefined,
): JSXElementConstructor<{ children: ReactNode }> {
  const Inner = wrapper;
  return function EngineCatalogTestWrapper({ children }: { children: ReactNode }) {
    return (
      <EngineCatalogValue catalog={catalog}>
        {Inner === undefined ? children : <Inner>{children}</Inner>}
      </EngineCatalogValue>
    );
  };
}

/** The testing library's `render`, inside `options.catalog` (the bundled catalog by default). */
export function renderWithEngineCatalog(
  ui: ReactElement,
  options: Omit<RenderOptions, "queries"> & { readonly catalog?: ClientCatalog } = {},
): RenderResult {
  const { catalog = bundledClientCatalog(), wrapper, ...rest } = options;
  return render(ui, { ...rest, wrapper: catalogWrapper(catalog, wrapper) });
}

/** The testing library's `renderHook`, inside `options.catalog` (the bundled catalog by default). */
export function renderHookWithEngineCatalog<Result, Props>(
  callback: (props: Props) => Result,
  options: RenderHookOptions<Props> & { readonly catalog?: ClientCatalog } = {},
): RenderHookResult<Result, Props> {
  const { catalog = bundledClientCatalog(), wrapper, ...rest } = options;
  return renderHook(callback, { ...rest, wrapper: catalogWrapper(catalog, wrapper) } as RenderHookOptions<Props>);
}
