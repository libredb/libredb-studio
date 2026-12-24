"use client";

import { RefreshCw, Search } from "lucide-react";
import { useState } from "react";
import { bySettingGroup, matchingSettings } from "@/components/admin/settings/setting-groups";
import { SettingsTable } from "@/components/admin/settings/SettingsTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminSettings } from "@/hooks/use-admin-settings";
import type { SettingRow } from "@/lib/settings/answer";

/**
 * Every setting of the server (GET /api/admin/settings), by group and with a search: its value or that it is set, where
 * the value comes from and how to change it. The page changes nothing itself.
 */
export function SettingsTab() {
  const { view, refresh } = useAdminSettings();

  if (view.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading settings</span>
        <Skeleton className="h-6 w-48 bg-fill-strong" />
        <Skeleton className="h-9 w-full bg-fill-strong sm:w-72" />
        <Skeleton className="h-64 w-full bg-fill-strong" />
      </div>
    );
  }

  if (view.kind === "failed") {
    return (
      <div role="alert" className="space-y-3">
        <p className="text-sm text-danger">{`The settings could not be read. ${view.sentence}`}</p>
        <Button variant="outline" size="sm" onClick={refresh}>
          <RefreshCw aria-hidden className="size-3.5" />
          Try again
        </Button>
      </div>
    );
  }

  return <SettingsList settings={view.settings} />;
}

function SettingsList({ settings }: { settings: readonly SettingRow[] }) {
  const [query, setQuery] = useState("");
  const found = matchingSettings(settings, query);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-fg">Settings</h2>
        <p className="text-xs text-fg-muted">What this server runs with. Nothing is changed on this page.</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
          />
          <Input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 border-hairline-strong bg-panel dark:bg-panel pl-9"
          />
        </div>
        <p aria-live="polite" className="text-xs text-fg-muted sm:ml-auto">
          {found.length === settings.length
            ? `${settings.length} settings`
            : `${found.length} of ${settings.length} settings`}
        </p>
      </div>
      {found.length === 0 && (
        <p className="text-sm break-words text-fg-muted">{`No setting matches "${query.trim()}".`}</p>
      )}
      {bySettingGroup(found).map(({ group, label, settings: rows }) => (
        <section key={group} className="space-y-2">
          <h3 id={`settings-${group}`} className="text-sm font-semibold text-fg">
            {label}
          </h3>
          <SettingsTable labelledBy={`settings-${group}`} settings={rows} />
        </section>
      ))}
    </div>
  );
}
