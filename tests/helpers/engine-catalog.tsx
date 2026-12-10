/**
 * The browser's engine catalog for hook and component tests.
 *
 * `useEngineCatalog()` throws outside an `EngineCatalogValue`, as the app and the library render one around every reader
 * (src/hooks/use-client-catalog.ts). A test that renders a reader of the catalog imports `renderWithEngineCatalog` and
 * `renderHookWithEngineCatalog` under the testing library's own names (`as render`, `as renderHook`), so each of its
 * render calls is wrapped in the catalog without a change at the call site: the published catalog, the one GET
 * /api/engines answers in a distribution (the bundled engines, then every package `distribution/bundled-providers.json`
 * lists, admitted from its committed manifest), unless the call names another in `catalog`. A wrapper the call passes
 * renders inside the catalog. The bundled catalog alone, the one the route answers with nothing installed, is
 * `bundledClientCatalog`, which a call names in `catalog` when its subject is a legacy record.
 *
 * The catalog is the browser's copy: the composed catalog's canonical text parsed back, as `fetch` hands the page the
 * route's body (./planted-client-catalog `publishedClientCatalog`, ./bundled-client-catalog). A catalog with planted
 * package engines is in ./planted-client-catalog.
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
import { EngineCatalogValue } from "@/hooks/use-client-catalog";
import { bundledClientCatalog } from "./bundled-client-catalog";
import { publishedClientCatalog } from "./planted-client-catalog";

export { bundledClientCatalog };

/**
 * The published catalog's text, composed on the first render that names no catalog and kept for the process: the
 * composition reads every listed manifest, so composing it once per render would cost each file seconds.
 */
let publishedCatalogText: string | undefined;

/** A new parse of the published client catalog on each call, so a caller's catalog is never another caller's object. */
export function defaultClientCatalog(): ClientCatalog {
  publishedCatalogText ??= JSON.stringify(publishedClientCatalog());
  return JSON.parse(publishedCatalogText);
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

/** The testing library's `render`, inside `options.catalog` (the published catalog by default). */
export function renderWithEngineCatalog(
  ui: ReactElement,
  options: Omit<RenderOptions, "queries"> & { readonly catalog?: ClientCatalog } = {},
): RenderResult {
  const { catalog = defaultClientCatalog(), wrapper, ...rest } = options;
  return render(ui, { ...rest, wrapper: catalogWrapper(catalog, wrapper) });
}

/** The testing library's `renderHook`, inside `options.catalog` (the published catalog by default). */
export function renderHookWithEngineCatalog<Result, Props>(
  callback: (props: Props) => Result,
  options: RenderHookOptions<Props> & { readonly catalog?: ClientCatalog } = {},
): RenderHookResult<Result, Props> {
  const { catalog = defaultClientCatalog(), wrapper, ...rest } = options;
  return renderHook(callback, { ...rest, wrapper: catalogWrapper(catalog, wrapper) } as RenderHookOptions<Props>);
}
