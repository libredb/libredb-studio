"use client";

import { RefreshCw, Search } from "lucide-react";
import { useRef, useState } from "react";
import { bySettingGroup, matchingSettings } from "@/components/admin/settings/setting-groups";
import { SettingsTable } from "@/components/admin/settings/SettingsTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { type AdminSettingsView, useAdminSettings } from "@/hooks/use-admin-settings";
import type { SettingRow } from "@/lib/settings/answer";

/**
 * Every setting of the server (GET /api/admin/settings), by group and with a search: its value or that it is set, where
 * the value comes from and how to change it. The page changes nothing itself.
 */
export function SettingsTab() {
  const { view, refresh } = useAdminSettings();
  const headingRef = useRef<HTMLHeadingElement>(null);

  function retry() {
    refresh();
    // The button goes away with the failure it stands under, and focus would fall to the page.
    headingRef.current?.focus();
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-none">
          Settings
        </h2>
        <p className="text-xs text-fg-muted">
          Every setting of this server: what it was given, or what applies without it. To change one, set its variable
          in the environment of the server and restart Studio.
        </p>
      </div>
      <SettingsBody view={view} onRetry={retry} />
    </div>
  );
}

function SettingsBody({ view, onRetry }: { view: AdminSettingsView; onRetry: () => void }) {
  if (view.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading settings</span>
        <Skeleton className="h-9 w-full bg-fill-strong sm:w-72" />
        <Skeleton className="h-64 w-full bg-fill-strong" />
      </div>
    );
  }

  if (view.kind === "failed") {
    return (
      // A key of its own, so that each failure is a new element, which a screen reader announces.
      <div key="failed" role="alert" className="space-y-3">
        <p className="text-sm text-danger">{`The settings could not be read. ${view.sentence}`}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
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
    <>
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
    </>
  );
}
