// The child entry, and its composition root: it installs the process's one provider host core
// (src/lib/provider-host/instance.ts, docs/providers/CONTRACT.md clause C-52) and sets the process's enabled set once,
// the external engines of the catalog it serves less the channel's held-back ones (./channel.ts), before it starts the
// backend, so every query/run and query/cancel reads that core and every open and engines/list that set. The floor's
// one source is the root package.json's engines.node: a named JSON import, so esbuild bundles only the engines property
// of that file.
import { testConnection } from "@/lib/api/test-connection";
import { setEnabledProviders } from "@/lib/db/enabled-providers";
import {
  clearProviderCache,
  enabledProviderTypes,
  getOrCreateMetadataProvider,
  getOrCreateProvider,
  removeProvider,
} from "@/lib/db/factory";
import { servedEngines } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { engines } from "../../../package.json";
import { channelEnabledEngines } from "./channel";
import { startBackend } from "./start";

installHostCore(createHostCore(), "vscode-backend");
setEnabledProviders(channelEnabledEngines(servedEngines()));
startBackend(
  process,
  {
    getOrCreateProvider,
    getOrCreateMetadataProvider,
    removeProvider,
    clearProviderCache,
    enabledProviderTypes,
    testConnection,
  },
  engines.node,
);
