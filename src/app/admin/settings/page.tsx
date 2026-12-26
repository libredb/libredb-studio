import { SettingsTab } from "@/components/admin/tabs/SettingsTab";

export default function AdminSettingsPage() {
  return (
    <div data-testid="admin-content-settings" className="mx-auto max-w-7xl px-4 sm:px-6 py-6">
      <SettingsTab />
    </div>
  );
}
