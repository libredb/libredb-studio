import { ProviderPackagesTab } from "@/components/admin/tabs/ProviderPackagesTab";

export default function AdminProvidersPage() {
  return (
    <div data-testid="admin-content-providers" className="mx-auto max-w-7xl px-4 sm:px-6 py-6">
      <ProviderPackagesTab />
    </div>
  );
}
