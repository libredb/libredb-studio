"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ProviderSetVersionSummary } from "@/lib/storage/types";
import { ShortHash, Time } from "./screen-parts";

/**
 * Every provider set version applied, newest first (the rollout answer's `versions`), with who applied which action
 * when; any version but the desired one can be planned as a revert.
 */

const ACTIONS = {
  install: "Install",
  upgrade: "Upgrade",
  remove: "Remove",
  revert: "Revert",
  choose: "Engines",
  begin: "First list",
} as const;

/** The versions this Studio cannot read, as one sentence. */
function unreadableSentence(versions: readonly number[]): string {
  const numbers = new Intl.ListFormat("en-GB").format(versions.map(String));
  return `${versions.length === 1 ? "Version" : "Versions"} ${numbers} cannot be read: a newer Studio wrote ${versions.length === 1 ? "it" : "them"}, or ${versions.length === 1 ? "it was" : "they were"} changed by hand.`;
}

export function ProviderSetHistory({
  versions,
  unreadableVersions,
  desiredVersion,
  busy,
  onRevert,
}: {
  versions: readonly ProviderSetVersionSummary[];
  /** The versions that are in the store and whose rows cannot be read, which no revert goes back to. */
  unreadableVersions: readonly number[];
  desiredVersion: number | null;
  busy: boolean;
  onRevert: (version: number) => void;
}) {
  if (versions.length === 0) {
    return <p className="text-sm text-fg-muted">No set version has been applied yet.</p>;
  }
  return (
    <div className="space-y-3">
      {unreadableVersions.length > 0 && (
        <p className="text-sm text-fg-muted">{unreadableSentence(unreadableVersions)}</p>
      )}
      <div className="overflow-x-auto rounded-xl border border-hairline bg-panel">
        <Table aria-label="Provider set versions">
          <TableHeader>
            <TableRow>
              <TableHead>Version</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead>Author</TableHead>
              <TableHead>Applied</TableHead>
              <TableHead>Digest</TableHead>
              <TableHead>
                <span className="sr-only">Revert</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((row) => (
              <TableRow key={row.version} data-testid="provider-set-version-row">
                <TableCell className="font-mono text-xs">{row.version}</TableCell>
                <TableCell className="text-xs">{ACTIONS[row.action]}</TableCell>
                <TableCell className="font-mono text-xs">{row.subject}</TableCell>
                <TableCell className="text-xs">{row.author}</TableCell>
                <TableCell className="text-xs">
                  <Time iso={row.createdAt} />
                </TableCell>
                <TableCell className="text-xs">
                  <ShortHash value={row.digest} />
                </TableCell>
                <TableCell className="text-right">
                  {row.version === desiredVersion ? (
                    <Badge className="border border-success-tint/20 bg-success-tint/10 text-xs text-success">
                      Desired
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="border-hairline-strong dark:border-hairline-strong"
                      disabled={busy}
                      onClick={() => onRevert(row.version)}
                    >
                      {`Revert to version ${row.version}`}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
