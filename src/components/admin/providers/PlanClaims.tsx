"use client";

import { CopyButton } from "@/components/copy-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PackageClaims } from "@/lib/provider-install/grant-claims";

/**
 * The claims a plan leaves at their restrictive value (src/lib/provider-install/grant-claims.ts): for each package and
 * engine the trial's lock left ungranted, each claim its manifest's grant states with its value, and the grant row an
 * operator would add to the grants file, to copy alone or with every other row as the file's JSON array. Studio never
 * writes a grant.
 */

function rowText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function PlanClaims({ claims }: { claims: readonly PackageClaims[] }) {
  if (claims.length === 0) {
    return (
      <p className="text-sm text-fg-muted">
        Every engine of the planned set is granted, so no claim stays restrictive.
      </p>
    );
  }
  const rows = claims.flatMap((pkg) => pkg.engines.flatMap(({ grantRow }) => (grantRow === null ? [] : [grantRow])));
  return (
    <div className="space-y-3 text-sm">
      <p className="text-fg-secondary">
        Studio never writes grants. These claims stay at their restrictive value until the operator adds the rows to the
        grants file named by LIBREDB_PROVIDER_GRANTS_FILE; plan again after that.
      </p>
      {rows.length > 0 && (
        <CopyButton text={rowText(rows)} testId="provider-plan-copy-all-rows" label="Copy all rows" />
      )}
      {claims.flatMap((pkg) =>
        pkg.engines.map(({ engine, claims: stated, grantRow }) => {
          const title = `${pkg.name}@${pkg.version}, engine ${engine}`;
          if (grantRow === null) {
            return (
              <p key={title} className="text-fg-muted">
                {`${title}: its manifest states no grant, so every claim stays at its restrictive value.`}
              </p>
            );
          }
          return (
            <div key={title} className="space-y-2 rounded-lg border border-hairline p-3">
              <Table aria-label={`Claims of ${title}`}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Claim</TableHead>
                    <TableHead>Stated value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stated.map(({ member, value }) => (
                    <TableRow key={member}>
                      <TableCell className="font-mono text-xs">{member}</TableCell>
                      <TableCell className="font-mono text-xs">{JSON.stringify(value)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="flex items-center justify-between">
                <span className="text-xs text-fg-muted">Grant row</span>
                <CopyButton text={rowText(grantRow)} testId="provider-plan-copy-row" label="Copy row" />
              </div>
              <pre className="max-h-48 overflow-auto rounded bg-fill p-2 font-mono text-xs text-fg select-all">
                {rowText(grantRow)}
              </pre>
            </div>
          );
        }),
      )}
    </div>
  );
}
