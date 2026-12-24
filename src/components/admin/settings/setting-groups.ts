import type { SettingGroup, SettingRow } from "@/lib/settings/answer";

/** The headings of the groups, in the order the page shows them. */
const GROUP_LABELS: Record<SettingGroup, string> = {
  ai: "AI model",
  agent: "Agent",
  mcp: "MCP",
  "rate-limits": "Rate limits",
  "file-limits": "File limits",
  policy: "Policy",
  "sign-in": "Sign-in",
  storage: "Storage",
  network: "Network and server",
  connections: "Operator connections",
  providers: "Provider packages",
  kubernetes: "Kubernetes and OpenShift",
  governance: "Governance",
};

export interface GroupedSettings {
  readonly group: SettingGroup;
  readonly label: string;
  readonly settings: readonly SettingRow[];
}

/** The settings by group, without the groups that have none. */
export function bySettingGroup(settings: readonly SettingRow[]): GroupedSettings[] {
  return (Object.entries(GROUP_LABELS) as [SettingGroup, string][])
    .map(([group, label]) => ({ group, label, settings: settings.filter((setting) => setting.group === group) }))
    .filter(({ settings: found }) => found.length > 0);
}

/** The settings whose name, label or help holds `query`, in any letter case. */
export function matchingSettings(settings: readonly SettingRow[], query: string): readonly SettingRow[] {
  const needle = query.trim().toLowerCase();
  return settings.filter(({ name, label, help }) =>
    [name, label, help].some((text) => text.toLowerCase().includes(needle)),
  );
}
