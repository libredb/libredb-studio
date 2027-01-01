"use client";

import { useState } from "react";
import { RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FailureNotice, Time } from "./screen-parts";
import { BUNDLED_NAME_RULE } from "@/lib/provider-install/screen-sentences";
import type { BundledInSet } from "@/lib/provider-install/screen";
import type { CatalogAnswer, CatalogAnswerRow, Loadable, PlanRequestBody } from "./screen-types";

/**
 * The newest provider catalog the installer verified (GET /api/admin/providers/catalog): one row per package, its version
 * picked from the catalog's own rows, newest first, so no version is typed by hand. Each row names what its action
 * plans: Install, Change to the picked version, or Remove a package the set holds. The packages that can be acted on
 * come first: the installable ones, then the ones the set holds, then the ones refused for a reason other than Studio
 * shipping them. A package Studio's bundled set holds is listed below them, in a section that starts collapsed, with the
 * version this Studio ships as text and no action, since it updates with Studio. A package the desired set holds is
 * always listed with Remove, also when the catalog no longer lists its version or its name, and when Studio ships it
 * (`bundledInSet`), with the version the set pins and the one Studio uses. A version this Studio would refuse
 * shows the installer's reasons,
 * sentence first and rule id second, and offers no action to plan it; whether a change is an upgrade or a downgrade is the server's
 * call, which asks for a downgrade to be confirmed.
 */

const SUCCESS = "bg-success-tint/10 text-success border border-success-tint/20 text-xs";
const MUTED = "bg-fill text-fg-muted border border-hairline text-xs";
const DANGER = "bg-danger-tint/10 text-danger border border-danger-tint/20 text-xs";

/** The numbers of a version's core and its prerelease, for ordering the picker only; the server compares for real. */
function versionKey(version: string): { core: number[]; pre: string | null } {
  const [core = "", ...pre] = version.split("-");
  return { core: core.split(".").map(Number), pre: pre.length === 0 ? null : pre.join("-") };
}

function newestFirst(a: string, b: string): number {
  const ka = versionKey(a);
  const kb = versionKey(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (kb.core[i] ?? 0) - (ka.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (ka.pre === kb.pre) return 0;
  if (ka.pre === null) return -1;
  if (kb.pre === null) return 1;
  return kb.pre.localeCompare(ka.pre);
}

/** An installer sentence, which starts in lower case and has no full stop, as a sentence of the screen. */
function asSentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Whether a package of the catalog is one Studio's bundled set holds, which the installer refuses by its rule. */
function isBundled(rows: readonly CatalogAnswerRow[]): boolean {
  return rows.some(({ reasons }) => reasons.some(({ rule }) => rule === BUNDLED_NAME_RULE));
}

/** A package's place among the ones that can be acted on: installable, then in the set, then refused. */
function actionRank(rows: readonly CatalogAnswerRow[]): number {
  if (rows.some(({ inSet }) => inSet !== null)) return 1;
  return rows.some(({ installable }) => installable) ? 0 : 2;
}

function BundledRow({ name, version, engines }: { name: string; version: string | undefined; engines: string }) {
  return (
    <TableRow data-testid="provider-catalog-bundled-row">
      <TableCell className="font-mono text-xs">{name}</TableCell>
      <TableCell className="font-mono text-xs">
        {version ?? <span className="font-sans text-fg-muted">Not among this replica&apos;s packages</span>}
      </TableCell>
      <TableCell className="font-mono text-xs">{engines}</TableCell>
    </TableRow>
  );
}

function RemoveButton({
  name,
  version,
  busy,
  onPlan,
}: {
  name: string;
  version: string;
  busy: boolean;
  onPlan: (body: PlanRequestBody, subject: string) => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="border-hairline-strong dark:border-hairline-strong"
      disabled={busy}
      aria-label={`Remove ${name}`}
      onClick={() => onPlan({ action: "remove", name }, `${name}@${version}`)}
    >
      Remove
    </Button>
  );
}

/** A desired set package shown by its name and pinned version alone, with why as a badge and a sentence, and Remove. */
interface HeldPackage {
  readonly name: string;
  readonly version: string;
  readonly badge: string;
  readonly sentence: string;
}

function HeldRow({
  pkg,
  busy,
  onPlan,
}: {
  pkg: HeldPackage;
  busy: boolean;
  onPlan: (body: PlanRequestBody, subject: string) => void;
}) {
  return (
    <TableRow data-testid="provider-catalog-row">
      <TableCell className="font-mono text-xs align-top">{pkg.name}</TableCell>
      <TableCell className="font-mono text-xs align-top">{pkg.version}</TableCell>
      <TableCell colSpan={4} />
      <TableCell className="text-xs whitespace-normal align-top">
        <Badge className={MUTED}>{pkg.badge}</Badge>
        <p className="mt-1 text-fg-muted">{pkg.sentence}</p>
      </TableCell>
      <TableCell className="text-right align-top whitespace-nowrap">
        <RemoveButton name={pkg.name} version={pkg.version} busy={busy} onPlan={onPlan} />
      </TableCell>
    </TableRow>
  );
}

function PackageRow({
  rows,
  unlistedVersion,
  busy,
  onPlan,
}: {
  rows: readonly CatalogAnswerRow[];
  /** The version the desired set holds of this package when the catalog no longer lists it, else null. */
  unlistedVersion: string | null;
  busy: boolean;
  onPlan: (body: PlanRequestBody, subject: string) => void;
}) {
  const versions = [...rows].sort((a, b) => newestFirst(a.version, b.version));
  const held = versions.find((row) => row.inSet === "same");
  const inSet = versions.some((row) => row.inSet !== null);
  const [picked, setPicked] = useState(
    () => (held ?? versions.find((row) => row.installable) ?? (versions[0] as CatalogAnswerRow)).version,
  );
  const row = versions.find((candidate) => candidate.version === picked) as CatalogAnswerRow;
  const { name } = row;
  let status: React.ReactNode = null;
  if (row.withdrawn !== null) status = <Badge className={DANGER}>Withdrawn</Badge>;
  else if (row.inSet === "same") status = <Badge className={SUCCESS}>In set</Badge>;
  else if (inSet) status = <Badge className={MUTED}>Other version in set</Badge>;
  else if (!row.installable) status = <Badge className={MUTED}>Not installable</Badge>;
  const planVersion = () => onPlan({ action: "install", name, version: row.version }, `${name}@${row.version}`);
  return (
    <TableRow data-testid="provider-catalog-row">
      <TableCell className="font-mono text-xs align-top">{name}</TableCell>
      <TableCell className="align-top">
        <Select value={picked} onValueChange={setPicked}>
          <SelectTrigger
            aria-label={`Version of ${name}`}
            className="h-8 w-36 border-hairline-strong font-mono text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {versions.map(({ version }) => (
              <SelectItem key={version} value={version} className="font-mono text-xs">
                {version}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </TableCell>
      <TableCell className="font-mono text-xs align-top">{row.engines.join(", ")}</TableCell>
      <TableCell className="text-xs align-top">{megabytes(row.unpackedSize)}</TableCell>
      <TableCell className="text-xs align-top">{row.native ? "Yes" : "No"}</TableCell>
      <TableCell className="text-xs align-top">{row.stateDirectory ? "Yes" : "No"}</TableCell>
      <TableCell className="text-xs whitespace-normal align-top">
        {status}
        {unlistedVersion !== null && (
          <p className="mt-1 text-fg-muted">{`Version ${unlistedVersion} is in the set and no longer in the catalog.`}</p>
        )}
        {row.reasons.length > 0 && (
          <ul className="mt-1 space-y-1 text-fg-muted">
            {row.reasons.map(({ rule, sentence }) => (
              <li key={rule}>
                <span className="block">{asSentence(sentence)}</span>
                <code className="block font-mono text-[11px] text-fg-subtle">{rule}</code>
              </li>
            ))}
          </ul>
        )}
      </TableCell>
      <TableCell className="space-x-2 text-right align-top whitespace-nowrap">
        {row.inSet !== "same" && row.installable && (
          <Button
            type="button"
            size="sm"
            className="bg-brand-solid text-white hover:bg-brand-solid-hover"
            disabled={busy}
            aria-label={inSet ? `Change ${name} to ${row.version}` : `Install ${name} ${row.version}`}
            onClick={planVersion}
          >
            {inSet ? "Change version" : "Install"}
          </Button>
        )}
        {held !== undefined && <RemoveButton name={name} version={held.version} busy={busy} onPlan={onPlan} />}
        {unlistedVersion !== null && <RemoveButton name={name} version={unlistedVersion} busy={busy} onPlan={onPlan} />}
      </TableCell>
    </TableRow>
  );
}

export function ProviderCatalogTable({
  bundledVersions,
  bundledInSet,
  state,
  busy,
  onPlan,
  onRefresh,
}: {
  /** The version of each package Studio's bundled providers directory holds, by name, as this replica's boot read it. */
  bundledVersions: Readonly<Record<string, string>>;
  /** The packages of the desired set that Studio ships. */
  bundledInSet: readonly BundledInSet[];
  state: Loadable<CatalogAnswer>;
  /** A plan is running: nothing else is planned meanwhile. */
  busy: boolean;
  onPlan: (body: PlanRequestBody, subject: string) => void;
  onRefresh: () => void;
}) {
  if (state.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-2">
        <span className="sr-only">Loading the provider catalog</span>
        <Skeleton className="h-9 w-full bg-fill-strong" />
        <Skeleton className="h-9 w-full bg-fill-strong" />
      </div>
    );
  }
  if (state.kind === "failed") {
    return (
      <FailureNotice
        failure={state.failure}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-hairline-strong dark:border-hairline-strong"
            onClick={onRefresh}
          >
            <RotateCw />
            Try again
          </Button>
        }
      />
    );
  }
  const { catalog, readAt, rows, unlisted } = state.answer;
  const byName = new Map<string, CatalogAnswerRow[]>();
  for (const row of rows) byName.set(row.name, [...(byName.get(row.name) ?? []), row]);
  const names = [...byName.keys()].sort();
  const bundled = names.filter((name) => isBundled(byName.get(name) as CatalogAnswerRow[]));
  const unlistedVersions = new Map(
    unlisted.filter(({ missing }) => missing === "version").map(({ name, version }) => [name, version]),
  );
  const shipped = new Set(bundledInSet.map(({ name }) => name));
  const held: HeldPackage[] = [
    ...bundledInSet.map(({ name, setVersion, bundledVersion }) => ({
      name,
      version: setVersion,
      badge: "Ships with Studio",
      sentence: `The set asks for ${setVersion}. Studio ships ${bundledVersion} and uses that one.`,
    })),
    ...unlisted
      .filter(({ name, missing }) => missing === "name" && !shipped.has(name))
      .map(({ name, version }) => ({
        name,
        version,
        badge: "Not in the catalog",
        sentence: "The set holds it, and the catalog no longer lists its name.",
      })),
  ];
  // Each actionable entry: a package of the catalog, or a set package that Studio ships or whose name the catalog no
  // longer lists, which ranks with the packages the set holds.
  const actionable: { readonly name: string; readonly rank: number; readonly held: HeldPackage | null }[] = [
    ...names
      .filter((name) => !bundled.includes(name) && !shipped.has(name))
      .map((name) => ({ name, rank: actionRank(byName.get(name) as CatalogAnswerRow[]), held: null })),
    ...held.map((pkg) => ({ name: pkg.name, rank: 1, held: pkg })),
  ].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-fg-muted">
          {`Catalog ${catalog.version}, sequence ${catalog.sequence}, read at `}
          <Time iso={readAt} />
          {". The installer verified it as an install does."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-hairline-strong dark:border-hairline-strong"
          aria-label="Refresh the catalog"
          onClick={onRefresh}
        >
          <RotateCw />
          Refresh
        </Button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-hairline bg-panel">
        <Table aria-label="Provider catalog">
          <TableHeader>
            <TableRow>
              <TableHead>Package</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Engines</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Native addon</TableHead>
              <TableHead>State directory</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {actionable.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-sm text-fg-muted">
                  {names.length === 0
                    ? "The catalog holds no package."
                    : "The catalog holds no package beyond the ones bundled with this image."}
                </TableCell>
              </TableRow>
            ) : (
              actionable.map(({ name, held: pkg }) =>
                pkg === null ? (
                  <PackageRow
                    key={name}
                    rows={byName.get(name) as CatalogAnswerRow[]}
                    unlistedVersion={unlistedVersions.get(name) ?? null}
                    busy={busy}
                    onPlan={onPlan}
                  />
                ) : (
                  <HeldRow key={name} pkg={pkg} busy={busy} onPlan={onPlan} />
                ),
              )
            )}
          </TableBody>
        </Table>
      </div>
      {bundled.length > 0 && (
        <details className="rounded-xl border border-hairline bg-panel">
          <summary className="cursor-pointer px-4 py-2 text-sm font-medium text-fg">
            {`Bundled with this image (${bundled.length})`}
          </summary>
          <div className="space-y-2 px-4 pb-3">
            <p className="text-xs text-fg-muted">Ships with Studio; it updates when Studio is updated.</p>
            <Table aria-label="Providers bundled with this image">
              <TableHeader>
                <TableRow>
                  <TableHead>Package</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Engines</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bundled.map((name) => (
                  <BundledRow
                    key={name}
                    name={name}
                    version={bundledVersions[name]}
                    engines={(byName.get(name) as CatalogAnswerRow[])[0]!.engines.join(", ")}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        </details>
      )}
    </div>
  );
}
