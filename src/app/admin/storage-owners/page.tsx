import { StorageOwnersTab } from "@/components/admin/tabs/StorageOwnersTab";

export default function AdminStorageOwnersPage() {
  return (
    <div data-testid="admin-content-storage-owners" className="mx-auto max-w-7xl px-4 sm:px-6 py-6">
      <StorageOwnersTab />
    </div>
  );
}
