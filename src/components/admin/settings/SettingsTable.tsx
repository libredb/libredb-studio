import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SettingRow } from "@/lib/settings/answer";

const SOURCE_LABELS: Record<Exclude<SettingRow["source"], "unset">, string> = {
  environment: "Environment",
  generated: "Generated at first start",
  default: "Default",
};

/** Where the value comes from, or null for a setting without one. */
function sourceText(setting: SettingRow): string | null {
  if (setting.source === "unset") return null;
  return setting.fixedAtBuild ? "Built in" : SOURCE_LABELS[setting.source];
}

function SettingValue({ setting }: { setting: SettingRow }) {
  if (setting.value !== null) return <code className="font-mono text-xs break-all text-fg">{setting.value}</code>;
  return setting.isSet ? <span className="text-fg">Set</span> : <span className="text-fg-muted">Not set</span>;
}

/** The settings of one group: each with its label, name and help, and beside them its value, source and how to change it. */
export function SettingsTable({ labelledBy, settings }: { labelledBy: string; settings: readonly SettingRow[] }) {
  return (
    <div className="rounded-xl border border-hairline bg-panel">
      {/* Fixed columns, so that a search which leaves other rows moves none of them. */}
      <Table aria-labelledby={labelledBy} className="table-fixed">
        <TableHeader className="sr-only">
          <TableRow>
            <TableHead scope="col">Setting</TableHead>
            <TableHead scope="col">Value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {settings.map((setting) => {
            const source = sourceText(setting);
            return (
              <TableRow key={setting.name}>
                <TableHead scope="row" className="h-auto w-1/2 space-y-1 p-3 align-top font-normal whitespace-normal">
                  <div className="font-medium break-words text-fg">{setting.label}</div>
                  <code className="block font-mono text-xs break-all text-fg-tertiary">{setting.name}</code>
                  <p className="text-xs break-words text-fg-muted">{setting.help}</p>
                </TableHead>
                <TableCell className="space-y-1 p-3 align-top whitespace-normal">
                  <div className="flex flex-wrap items-center gap-2">
                    <SettingValue setting={setting} />
                    {source !== null && (
                      <Badge variant="outline" className="border-hairline-strong text-xs text-fg-tertiary">
                        {source}
                      </Badge>
                    )}
                  </div>
                  {setting.isSet && !setting.secret && setting.value === null && (
                    <p className="text-xs text-fg-muted">Not shown, because it may hold a user name or password.</p>
                  )}
                  {setting.isSet && setting.default !== null && (
                    <p className="text-xs break-all text-fg-muted">{`Default: ${setting.default}`}</p>
                  )}
                  {setting.problem !== null && (
                    <p className="text-xs break-words text-warning">{`${setting.problem}.`}</p>
                  )}
                  <p className="text-xs text-fg-muted">
                    {setting.fixedAtBuild
                      ? "Fixed when Studio is built."
                      : "Set it in the environment of the server and restart Studio."}
                  </p>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
