import type { OxiaConnection } from "@/lib/db/providers/keyvalue/oxia/connection-options";
import { OXIA_TYPE } from "@/lib/db/providers/keyvalue/oxia/constants";

/**
 * An Oxia connection to localhost:6648, namespace default, no token; `overrides` replaces fields, the data servers Oxia
 * declares for itself among them.
 */
export function oxiaConnection(overrides?: Partial<OxiaConnection>): OxiaConnection {
  return {
    id: "oxia-test",
    name: "Oxia test",
    type: OXIA_TYPE,
    host: "localhost",
    port: 6648,
    createdAt: new Date(0),
    ...overrides,
  };
}
