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
  cluster: "Kubernetes and OpenShift",
  governance: "Governance",
};

export interface GroupedSettings<Row extends SettingRow> {
  readonly group: SettingGroup;
  readonly label: string;
  readonly settings: readonly Row[];
}

/** The settings by group, without the groups that have none. */
export function bySettingGroup<Row extends SettingRow>(settings: readonly Row[]): GroupedSettings<Row>[] {
  return (Object.entries(GROUP_LABELS) as [SettingGroup, string][])
    .map(([group, label]) => ({ group, label, settings: settings.filter((setting) => setting.group === group) }))
    .filter(({ settings: found }) => found.length > 0);
}

/**
 * The settings of a card by the line they stand on: a limit with the window it is counted in, whose names differ only in
 * their ends, and any other setting alone.
 */
export function cardLines<Row extends SettingRow>(settings: readonly Row[]): readonly (readonly Row[])[] {
  const windowOf = ({ name }: Row) =>
    name.endsWith("_MAX") ? settings.find((other) => other.name === name.replace(/_MAX$/, "_WINDOW_SEC")) : undefined;
  const windows = new Set(settings.map(windowOf));
  return settings
    .filter((setting) => !windows.has(setting))
    .map((setting) => [setting, windowOf(setting)].filter((row) => row !== undefined));
}

/** The settings whose name, label or help holds `query`, in any letter case. */
export function matchingSettings(settings: readonly SettingRow[], query: string): readonly SettingRow[] {
  const needle = query.trim().toLowerCase();
  return settings.filter(({ name, label, help }) =>
    [name, label, help].some((text) => text.toLowerCase().includes(needle)),
  );
}
