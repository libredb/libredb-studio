"use client";

import { CopyButton } from "@/components/copy-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PackageClaims } from "@/lib/provider-install/grant-claims";

/**
 * The claims a plan leaves at their restrictive value (src/lib/provider-install/grant-claims.ts): for each package and
 * engine the trial's lock left ungranted, each claim the engine's grant row would loosen, read as boot reads an
 * operator grant, with what the package states, what Studio holds it at until the operator adds the row, and the row's
 * member that grants it, to copy alone; and the whole grant row, to copy alone or with every other row as the grants
 * file's JSON array. A claim the manifest states at its restrictive value loosens nothing and is not listed. Studio
 * never writes a grant.
 */

function rowText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** A value cell: JSON that wraps anywhere, so a long value never widens the table past the dialog. */
const VALUE_CELL = "align-top font-mono text-xs whitespace-normal [overflow-wrap:anywhere]";

/** A row member as a line of the row's `grants` object. */
function memberText(member: string, value: unknown): string {
  return `${JSON.stringify(member)}: ${JSON.stringify(value)}`;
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
        Studio never writes grants. Each claim below is held at its restrictive value until the operator adds its
        engine&apos;s row to the grants file named by LIBREDB_PROVIDER_GRANTS_FILE; plan again after that.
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
              {stated.length === 0 ? (
                <p className="text-fg-muted">
                  {`${title}: its row loosens no claim, so every claim already stands as granted.`}
                </p>
              ) : (
                <Table aria-label={`Claims of ${title}`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Claim</TableHead>
                      <TableHead>The package states</TableHead>
                      <TableHead>Studio holds it at until granted</TableHead>
                      <TableHead>Grant row member</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stated.map(({ member, stated: value, restrictive, rowMember }) => (
                      <TableRow key={member}>
                        <TableCell className="align-top font-mono text-xs">{member}</TableCell>
                        <TableCell className={VALUE_CELL}>{JSON.stringify(value)}</TableCell>
                        <TableCell className={VALUE_CELL}>{JSON.stringify(restrictive)}</TableCell>
                        <TableCell className="align-top text-xs whitespace-normal">
                          {rowMember === null ? (
                            <span className="text-fg-muted">Granted by the whole row</span>
                          ) : (
                            <span className="flex flex-col items-start gap-1">
                              <code className="font-mono [overflow-wrap:anywhere]">{memberText(rowMember, value)}</code>
                              <CopyButton
                                text={memberText(rowMember, value)}
                                testId="provider-plan-copy-member"
                                label={`Copy ${rowMember}`}
                              />
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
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
