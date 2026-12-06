// The child entry, and its composition root: it installs the process's one provider host core
// (src/lib/provider-host/instance.ts, docs/providers/CONTRACT.md clause C-52), then starts the backend with its
// admission step (`admitChannelEngines` in ./channel.ts), which admits the bundled provider packages its host names,
// installs the server catalog they compose and sets the process's enabled set once, the external engines of that
// catalog less the channel's held-back ones, before the backend answers any request, so every query/run and
// query/cancel reads that core and every open and engines/list that catalog and set. The floor's one source is the
// root package.json's engines.node: a named JSON import, so esbuild bundles only the engines property of that file.
import { testConnection } from "@/lib/api/test-connection";
import {
  clearProviderCache,
  enabledProviderTypes,
  findCachedCatalogEntries,
  getOrCreateCatalogSession,
  getOrCreateEditorSession,
  getOrCreateMetadataSession,
  getOrCreateServerSession,
  removeProvider,
} from "@/lib/db/factory";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { engines } from "../../../package.json";
import { admitChannelEngines } from "./channel";
import { startBackend } from "./start";

installHostCore(createHostCore(), "vscode-backend");
startBackend(
  process,
  {
    getOrCreateEditorSession,
    getOrCreateMetadataSession,
    getOrCreateServerSession,
    getOrCreateCatalogSession,
    findCachedCatalogEntries,
    removeProvider,
    clearProviderCache,
    enabledProviderTypes,
    testConnection,
  },
  engines.node,
  admitChannelEngines,
);
