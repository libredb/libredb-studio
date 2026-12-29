/**
 * A settings store in memory, for the tests of the service over it (src/lib/settings/stored.ts). It keeps the contract
 * of `SettingsStore`, which tests/helpers/settings-store-contract.ts holds the real ones to, and it can be made to
 * hang, to fail and to lose the answer to a commit.
 *
 * `rows` and `sealed` are open, so a test changes them as someone with SQL would.
 */
import { versionAfter } from "@/lib/storage/settings-row";
import {
  SettingsConflict,
  type SettingsStore,
  type SettingsVersionRow,
  type SettingsWrite,
  type StoredSettings,
} from "@/lib/storage/types";

export class FakeSettingsStore implements SettingsStore {
  rows: SettingsVersionRow[] = [];
  sealed: Record<string, string> = {};
  /** How many reads of the newest version began, and the most that ran at one moment. */
  reads = 0;
  mostReadsAtOnce = 0;
  /** How many reads of earlier versions began, of a list or of one. */
  versionReads = 0;
  private running = 0;
  private held: Promise<void> | null = null;
  private error: Error | null = null;
  private lost: "before" | "after" | null = null;

  /**
   * Every read that begins from now on waits until the answered function is called, and then answers what the store held
   * when the read began. A save does not wait.
   */
  hang(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = promise;
    return () => {
      if (this.held === promise) this.held = null;
      resolve();
    };
  }

  /** Every read from now on rejects with `error`, until null is given. A save does not fail. */
  failWith(error: Error | null): void {
    this.error = error;
  }

  /** The next save ends in an error, `before` anything was written or `after` all of it was. */
  loseNextCommit(when: "before" | "after"): void {
    this.lost = when;
  }

  async readNewestSettings(): Promise<StoredSettings> {
    this.reads += 1;
    this.running += 1;
    this.mostReadsAtOnce = Math.max(this.mostReadsAtOnce, this.running);
    try {
      return await this.answered({ newest: this.newest() ?? null, sealed: { ...this.sealed } });
    } finally {
      this.running -= 1;
    }
  }

  async saveSettings(write: SettingsWrite): Promise<void> {
    const version = versionAfter(write.base);
    const highest = this.newest()?.version ?? 0;
    if (highest !== write.base) throw new SettingsConflict(highest);
    const { lost } = this;
    this.lost = null;
    if (lost === "before") throw new Error("Connection terminated unexpectedly");
    this.rows.push({ version, document: write.document, signature: write.signature });
    Object.assign(this.sealed, write.seal);
    const { remove } = write;
    const goes = (name: string) => ("allBut" in remove ? !remove.allBut.includes(name) : remove.includes(name));
    for (const name of Object.keys(this.sealed)) if (goes(name)) delete this.sealed[name];
    if (lost === "after") throw new Error("Connection terminated unexpectedly");
  }

  async listSettingsVersions(limit: number): Promise<SettingsVersionRow[]> {
    this.versionReads += 1;
    return this.answered(this.rows.toSorted((a, b) => b.version - a.version).slice(0, limit));
  }

  async readSettingsVersion(version: number): Promise<SettingsVersionRow | null> {
    this.versionReads += 1;
    return this.answered(this.rows.find((row) => row.version === version) ?? null);
  }

  async storeRoleIsSuperuser(): Promise<null> {
    return null;
  }

  /** `answer` as a read gets it: after the hang, or not at all, by what the test had set when the read began. */
  private async answered<T>(answer: T): Promise<T> {
    const { error } = this;
    await this.held;
    if (error !== null) throw error;
    return answer;
  }

  private newest(): SettingsVersionRow | undefined {
    return this.rows.toSorted((a, b) => b.version - a.version)[0];
  }
}
