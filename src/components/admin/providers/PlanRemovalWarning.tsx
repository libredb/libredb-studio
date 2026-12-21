"use client";

import type { PlanAnswer } from "./screen-types";

/**
 * The connections a removal plan leaves without an engine (src/lib/provider-install/removal-warning.ts): the stored
 * ones by owner, owners whose connection list could not be read, the seeded ones, or that none uses the engines.
 */

type Removal = NonNullable<PlanAnswer["removal"]>;

/**
 * Whether removing asks for the package's name typed first: when a connection is named, an owner's list could not be
 * read, or the engines are not known, so the reader cannot see that nothing breaks.
 */
export function removalNeedsTypedName(removal: Removal): boolean {
  return (
    !removal.enginesKnown || removal.stored.length > 0 || removal.unreadable.length > 0 || removal.seeded.length > 0
  );
}

export function PlanRemovalWarning({ removal }: { removal: Removal }) {
  if (!removal.enginesKnown) {
    return (
      <p className="text-sm text-warning">
        The engines of this package are not known here, so Studio cannot name the connections that stop opening.
      </p>
    );
  }
  const none = removal.stored.length === 0 && removal.unreadable.length === 0 && removal.seeded.length === 0;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-fg-secondary">{`Engines removed: ${removal.engines.join(", ")}.`}</p>
      {none && <p className="text-fg-muted">No stored or seeded connection uses these engines.</p>}
      {removal.stored.length > 0 && (
        <ul aria-label="Stored connections that stop opening" className="list-disc pl-5 text-warning">
          {removal.stored.map(({ owner, connections }) => (
            <li key={owner}>{`${owner}: ${connections.map(({ name }) => name ?? "(no name)").join(", ")}`}</li>
          ))}
        </ul>
      )}
      {removal.unreadable.map(({ owner }) => (
        <p
          key={owner}
          className="text-warning"
        >{`The connections of ${owner} could not be read and may use these engines.`}</p>
      ))}
      {removal.seeded.length > 0 && (
        <ul aria-label="Seeded connections that stop opening" className="list-disc pl-5 text-warning">
          {removal.seeded.map(({ id, name }) => (
            <li key={id}>{name}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
