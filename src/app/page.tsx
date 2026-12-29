import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { EngineCatalogProvider } from "@/components/client-catalog-provider";
import Studio from "@/components/Studio";

export default function Page() {
  return (
    <WorkspaceOwnerGate>
      <EngineCatalogProvider>
        <Studio />
      </EngineCatalogProvider>
    </WorkspaceOwnerGate>
  );
}
