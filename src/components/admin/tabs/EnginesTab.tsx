"use client";

import { EarlierChoices } from "@/components/admin/engines/EarlierChoices";
import { EnginesCard } from "@/components/admin/engines/EnginesCard";
import { useEngines } from "@/hooks/use-engines";
import { ProviderPackagesTab } from "./ProviderPackagesTab";

/**
 * Admin, Engines: which engines the server uses (docs/PROVIDER_HOST.md, "Choosing the engines"), the choices made so far
 * and the provider packages behind them. The two parts read their own routes and fail alone. Both write versions of one
 * provider set, so what one of them saved has the other read again.
 */
export function EnginesTab() {
  const engines = useEngines();
  return (
    <div className="space-y-6">
      <EnginesCard engines={engines} />
      <EarlierChoices engines={engines} />
      <div className="pt-4">
        <ProviderPackagesTab changes={engines.changes} onApplied={() => void engines.readAgain("card")} />
      </div>
    </div>
  );
}
