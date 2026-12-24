import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SettingRow } from "@/lib/settings/answer";
import { PlaceLink } from "./PlaceLink";

const SOURCE_LABELS: Record<Exclude<SettingRow["source"], "unset" | "unknown">, string> = {
  environment: "Environment",
  store: "Saved here",
  generated: "Generated at first start",
  launcher: "Launcher",
  default: "Default",
};

/** Where the value comes from, or null for a setting without one. */
export function sourceText(setting: SettingRow): string | null {
  if (setting.source === "unset" || setting.source === "unknown") return null;
  return setting.fixedAtBuild ? "Built in" : SOURCE_LABELS[setting.source];
}

function SettingValue({ setting }: { setting: SettingRow }) {
  if (setting.value !== null) return <code className="font-mono text-xs break-all text-fg">{setting.value}</code>;
  if (setting.isSet) return <span className="text-fg">Set</span>;
  return <span className="text-fg-tertiary">{setting.source === "unknown" ? "Not known" : "Not set"}</span>;
}

/**
 * The settings of one group: each with its label, name and help, and beside them its value and source. One that a card
 * of the page changes points to it, where `changedIn` names the card.
 */
export function SettingsTable({
  labelledBy,
  settings,
  changedIn,
}: {
  labelledBy: string;
  settings: readonly SettingRow[];
  changedIn: { readonly id: string; readonly label: string } | null;
}) {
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
                  <p className="text-xs break-words text-fg-tertiary">{setting.help}</p>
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
                    <p className="text-xs text-fg-tertiary">Not shown, because it may hold a password or a key.</p>
                  )}
                  {setting.isSet && setting.default !== null && (
                    <p className="text-xs break-all text-fg-tertiary">{`Default: ${setting.default}`}</p>
                  )}
                  {setting.problem !== null && <p className="text-xs break-words text-warning">{setting.problem}</p>}
                  {setting.fixedAtBuild && <p className="text-xs text-fg-tertiary">Fixed when Studio is built.</p>}
                  {setting.control !== null && changedIn !== null && (
                    <PlaceLink place={changedIn.id} className="inline-block text-xs text-brand hover:underline">
                      {`Change it under ${changedIn.label}`}
                    </PlaceLink>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
