/**
 * Execution artifacts, each held for the run that produced it (#328).
 *
 * An allowed agent execution produces a result that a later turn may want to
 * reference without re-running the statement. Those results live here, in
 * process memory only: nothing is written through a storage provider, so this
 * milestone adds no new place where result data rests on disk and no new schema
 * to migrate. That is a deliberate limit, not an omission — persisting agent
 * results at rest raises encryption, retention and tenancy questions #328 does
 * not answer.
 *
 * Three bounds keep the map from growing without limit, in decreasing order of
 * determinism:
 *
 * 1. `releaseRun` — called with the budget tracker's own `endRun` when a run finishes.
 *    What the caller does not keep is gone at that moment. What it keeps stays
 *    readable, for the person and for the next question, until its time is over
 *    (#3886).
 * 2. TTL — counted from the moment a result was stored, and once more from the end
 *    of its run. An expired artifact is never served, whether or not anything has
 *    swept it yet, `put` sweeps before it stores, and the owner of the store sweeps
 *    on a timer, so rows do not outlive their time in memory either.
 * 3. `maxArtifacts` — a memory bound. A store at the cap first evicts what a run
 *    that ENDED left, oldest first, so a run that works never loses a result to one
 *    that ended. After that the bound is spent run-fairly: it evicts the OLDEST
 *    ARTIFACT OF THE RUN THAT IS STORING, not the oldest in the map. The store is
 *    process-wide, so oldest-in-the-map made a run that executed a lot pay with a
 *    quieter run's evidence, and the rail's "Show result" 404s mid-run on a run
 *    that had done nothing. A run that is storing
 *    its first artifact into a full store has nothing of its own to give up, and
 *    then — and only then — the store's oldest goes, because the entry count is
 *    the bound that must hold. It is explicitly NOT a security control: dropping
 *    an artifact loses a result, it never grants access to one. (Contrast the
 *    rate limiter's capacity eviction, which `budgets.ts` rejected for budget
 *    accounting because restarting a counter at zero fails open.) What it bounds
 *    is the number of entries the whole process holds at once, so the worst-case
 *    footprint is `maxArtifacts` times whatever the execution profile's
 *    `maxResultBytes` admitted — the byte cap is enforced where the rows are
 *    read, not here. Sizing that number against the per-run statement ceilings
 *    is the caller's job: see `AGENT_MAX_ARTIFACTS` in `src/lib/agent/runtime.ts`.
 *
 * There is no clock in this module, for the same reason `ExecutionBudgetTracker`
 * has none: every time-dependent method takes the caller's `nowMs`, which keeps
 * expiry deterministic under test instead of sleep-dependent.
 */

export class ArtifactStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactStoreError";
    Object.setPrototypeOf(this, ArtifactStoreError.prototype);
  }
}

export interface ExecutionArtifact<T = unknown> {
  /** The audit correlation id of the execution that produced it — the join key. */
  readonly correlationId: string;
  readonly runId: string;
  /** Registry-resolved operation id; never a caller-supplied string. */
  readonly operationId: string;
  readonly createdAtMs: number;
  readonly value: T;
}

export interface ExecutionArtifactStoreOptions {
  readonly ttlMs: number;
  readonly maxArtifacts: number;
}

function assertPositiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new ArtifactStoreError(`${label} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

function assertIdentifier(value: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ArtifactStoreError(`${label} must be a non-empty string`);
  }
  return value;
}

/** What outlives a run, and the moment the run ended. */
export interface KeptArtifacts {
  readonly correlationIds: ReadonlySet<string>;
  readonly nowMs: number;
}

/** One stored artifact, the moment its time counts from, and whether its run ended. */
interface HeldArtifact<T> {
  readonly artifact: ExecutionArtifact<T>;
  readonly heldFromMs: number;
  readonly runEnded: boolean;
}

export class ExecutionArtifactStore<T = unknown> {
  private readonly artifacts = new Map<string, HeldArtifact<T>>();
  private readonly ttlMs: number;
  private readonly maxArtifacts: number;
  /** Per-run entry allowances, set by the drive from the run's own ceiling. */
  private readonly runAllowances = new Map<string, number>();

  constructor(options: ExecutionArtifactStoreOptions) {
    this.ttlMs = assertPositiveInteger(options.ttlMs, "ttlMs");
    this.maxArtifacts = assertPositiveInteger(options.maxArtifacts, "maxArtifacts");
  }

  put(artifact: ExecutionArtifact<T>, nowMs: number): void {
    assertIdentifier(artifact.correlationId, "correlationId");
    assertIdentifier(artifact.runId, "runId");
    if (typeof artifact.createdAtMs !== "number" || !Number.isFinite(artifact.createdAtMs)) {
      throw new ArtifactStoreError(`createdAtMs must be a finite number, got ${String(artifact.createdAtMs)}`);
    }
    // Sweep before the uniqueness check, not after: an entry that has already
    // expired is not a live artifact, so it must not be what refuses a new one.
    this.sweep(nowMs);
    if (this.artifacts.has(artifact.correlationId)) {
      throw new ArtifactStoreError(`artifact "${artifact.correlationId}" already exists — correlation ids are unique`);
    }
    // The check leads rather than follows, so a store under the cap evicts
    // nothing. One eviction is always enough: `put` is the only way the map
    // grows and it enforces this every time, so the size never exceeds the cap.
    if (this.artifacts.size >= this.maxArtifacts) {
      this.makeRoomFor(artifact.runId);
    }
    this.enforceRunAllowance(artifact.runId);
    this.artifacts.set(artifact.correlationId, { artifact, heldFromMs: artifact.createdAtMs, runEnded: false });
  }

  /**
   * Sets how many artifacts ONE run may hold at once, across drives. Derived
   * from the run's own workflow ceiling rather than from a per-drive constant,
   * so a resumed run never evicts the evidence an earlier drive cited (#999). A
   * run without an allowance is bounded only by the global cap, which is the
   * pre-existing behaviour.
   */
  setRunAllowance(runId: string, allowance: number): void {
    const id = assertIdentifier(runId, "runId");
    this.runAllowances.set(id, assertPositiveInteger(allowance, "allowance"));
  }

  /** Pure read: an expired artifact is invisible here and reclaimed by `sweep`. */
  get(correlationId: string, nowMs: number): ExecutionArtifact<T> | undefined {
    const held = this.artifacts.get(correlationId);
    if (!held) return undefined;
    return this.hasExpired(held, nowMs) ? undefined : held.artifact;
  }

  /**
   * A run ended: what it produced is released, except the artifacts `kept` names. Those are held for the whole TTL
   * again, counted from the end of the run, and they are the first to go at the cap. An artifact whose time was already over is
   * released with the rest, because an expired result never comes back.
   *
   * @returns How many were released.
   */
  releaseRun(runId: string, kept?: KeptArtifacts): number {
    const id = assertIdentifier(runId, "runId");
    let released = 0;
    for (const [correlationId, held] of this.artifacts) {
      if (held.artifact.runId !== id) continue;
      if (kept?.correlationIds.has(correlationId) === true && !this.hasExpired(held, kept.nowMs)) {
        this.artifacts.set(correlationId, { ...held, heldFromMs: kept.nowMs, runEnded: true });
      } else {
        this.artifacts.delete(correlationId);
        released += 1;
      }
    }
    this.runAllowances.delete(id);
    return released;
  }

  /** Drops one artifact whose reader has taken what it needs, so its rows stop counting against the store at once. */
  release(correlationId: string): void {
    this.artifacts.delete(correlationId);
  }

  sweep(nowMs: number): number {
    let swept = 0;
    for (const [correlationId, held] of this.artifacts) {
      if (this.hasExpired(held, nowMs)) {
        this.artifacts.delete(correlationId);
        swept += 1;
      }
    }
    return swept;
  }

  get size(): number {
    return this.artifacts.size;
  }

  /**
   * Drops one entry to make room, preferring `runId`'s own oldest.
   *
   * Map iteration is insertion order and executions are stored as they finish,
   * so keys arrive oldest-first and the first match is the run's oldest.
   * Deleting the entry the loop is currently on is well-defined for a Map
   * iterator.
   *
   * A run holding nothing gives up the store's own oldest instead, and that one
   * is read from the iterator directly rather than through a loop that returns
   * on its first pass — which is what it is, and which a static analyser reads
   * as a loop that cannot iterate. The map is never empty here: this runs only
   * once the size has reached a cap of at least one, so the guard is a type
   * narrowing rather than a case that occurs.
   */
  /**
   * Enforces the run's per-run allowance, when one is set. The run has at least
   * one entry here whenever it has reached its allowance (an allowance is at
   * least one), so `evictOldestOf` always finds the run's own oldest and never
   * falls through to the store-wide oldest.
   */
  private enforceRunAllowance(runId: string): void {
    const allowance = this.runAllowances.get(runId);
    if (allowance === undefined) return;
    let held = 0;
    for (const { artifact } of this.artifacts.values()) {
      if (artifact.runId === runId) held += 1;
    }
    if (held >= allowance) {
      this.evictOldestOf(runId);
    }
  }

  /** Room for one entry at the cap: the oldest result of a run that ended, and without one an entry of a live run. */
  private makeRoomFor(runId: string): void {
    for (const [correlationId, held] of this.artifacts) {
      if (held.runEnded) {
        this.artifacts.delete(correlationId);
        return;
      }
    }
    this.evictOldestOf(runId);
  }

  private evictOldestOf(runId: string): void {
    for (const [correlationId, held] of this.artifacts) {
      if (held.artifact.runId === runId) {
        this.artifacts.delete(correlationId);
        return;
      }
    }
    const oldest = this.artifacts.keys().next().value;
    if (oldest !== undefined) this.artifacts.delete(oldest);
  }

  private hasExpired(held: HeldArtifact<T>, nowMs: number): boolean {
    return nowMs - held.heldFromMs >= this.ttlMs;
  }
}
