"use client";

import { ConnectionModal as StudioConnectionModal, type ConnectionModalProps } from "../components/ConnectionModal";
import { EngineCatalogValue } from "../hooks/use-client-catalog";
import { LIBRARY_CATALOG } from "../workspace/library-catalog";

/**
 * The published connection dialog: Studio's `ConnectionModal` inside the engine catalog the library serves
 * (`LIBRARY_CATALOG`, src/workspace/library-catalog.ts), as the published `StudioWorkspace` renders its readers.
 *
 * The dialog reads each engine's grants from the page's engine catalog (`useEngineCatalog`,
 * src/hooks/use-client-catalog.ts), and the package exports no catalog value, so a host renders the dialog inside none:
 * this wrapper serves the library's catalog, the bundled engines, to every reader under it.
 */
export function ConnectionModal(props: ConnectionModalProps) {
  return (
    <EngineCatalogValue catalog={LIBRARY_CATALOG}>
      <StudioConnectionModal {...props} />
    </EngineCatalogValue>
  );
}
