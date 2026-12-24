"use client";

import { useEffect, useState } from "react";
import { readScreenAnswer, unreachable } from "@/components/admin/providers/screen-answer";
import { appFetch } from "@/lib/config/base-path";
import type { SettingRow, SettingsAnswer } from "@/lib/settings/answer";

export type AdminSettingsView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly sentence: string }
  | { readonly kind: "ready"; readonly settings: readonly SettingRow[] };

async function readSettings(): Promise<AdminSettingsView> {
  try {
    const read = await readScreenAnswer<SettingsAnswer>(await appFetch("/api/admin/settings"));
    if (!read.ok) return { kind: "failed", sentence: read.failure.sentence };
    return { kind: "ready", settings: read.body.settings };
  } catch (error) {
    return { kind: "failed", sentence: unreachable(error).sentence };
  }
}

/** The settings of the server (GET /api/admin/settings) for Admin, Settings, read once and again on `refresh`. */
export function useAdminSettings() {
  const [view, setView] = useState<AdminSettingsView>({ kind: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let ignore = false;
    void readSettings().then((next) => {
      if (!ignore) setView(next);
    });
    return () => {
      ignore = true;
    };
  }, [reload]);

  function refresh() {
    setView({ kind: "loading" });
    setReload((value) => value + 1);
  }

  return { view, refresh };
}
