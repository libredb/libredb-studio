/**
 * The accuracy gate for outward-facing marketplace copy.
 *
 * These seven files are copy submitted to somebody else's catalog: Railway,
 * DigitalOcean, SUSE PCSC (the canonical wording and the size-limited page body cut from
 * it), Azure Partner Center, the AWS Marketplace Management Portal, and the app-readme
 * overlay Rancher renders. Nobody in this repo reviews them again once they are
 * submitted - the first six by mail, the last by a pull request against
 * `rancher/partner-charts`, where no test here can reach the copy that ships - so the only
 * thing standing between a corrected claim and its return is a test.
 *
 * A previous revision replaced a false natural-language-to-SQL claim with two new
 * ones - "AI query explanation on any connection" (true on 7 of the 14 engines) and
 * "never executes what it recommends" (the consented hand-over runs exactly the
 * recommended statement) - which is why the gate is phrase-level rather than a review
 * note in the file itself: a file that audits itself against a false line is worse than
 * one that does not.
 *
 * The gates that held the engines a listing names in its explanation and data-management
 * claims to the providers' declarations left the repository (owner, 2026-12-04) and did not
 * return: a listing names a few engines and no count, and states the explanation and the agent
 * by the rule that decides them, so an engine switch edits no listing.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../..");

const LISTINGS = {
  railway: "deploy/railway/TEMPLATE_OVERVIEW.md",
  digitalocean: "deploy/digitalocean/assets/description-long.md",
  rancher: "deploy/rancher/CATALOG_LISTING.md",
  azure: "deploy/azure/listing/listing-fields.md",
  aws: "deploy/aws/listing/listing-fields.md",
  rancherAppReadme: "deploy/rancher/app-readme.md",
  rancherPcsc: "deploy/rancher/pcsc-listing.html",
} as const;

/**
 * The part of a file that is actually submitted, with the editorial matter around it cut
 * away. Only `CATALOG_LISTING.md` has any: its accuracy-gate blockquote and its
 * outstanding-corrections table exist to NAME the wrong claims, so a phrase ban applied
 * to the whole file would forbid the note that forbids the phrase. The gate itself is
 * checked separately, by what it must SAY.
 */
function submittedCopy(path: string): string {
  const content = readFileSync(join(REPO_ROOT, path), "utf8");
  // The PCSC page body is HTML, and every sentence splitter below reads line and bullet
  // boundaries. A list item is a boundary on the rendered page, so it is one here too;
  // without it a bullet ending in an engine name runs into the next bullet's claim.
  if (path === LISTINGS.rancherPcsc) return content.replace(/<\/?(?:ul|li)>/g, "\n\n");
  if (path !== LISTINGS.rancher) return content;
  const from = content.indexOf("## Short description");
  const to = content.indexOf("## Outstanding corrections");
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return content.slice(from, to);
}

describe("no listing says the agent runs in a read-only session", () => {
  for (const [name, path] of Object.entries(LISTINGS)) {
    test(`${name} does not put SQL Server in a read-only session`, () => {
      // True of PostgreSQL, SQLite and DuckDB, false of SQL Server, which has no read-only
      // transaction and no session-level read-only switch. The gate in CATALOG_LISTING.md bans the phrase by name;
      // "never writes" is the engine-independent sentence to use.
      expect(submittedCopy(path)).not.toMatch(/read-only session/i);
    });
  }
});

/**
 * The copy the boundary ban reads: every listing, and the Azure offer's HTML description, which is submitted beside
 * its listing fields and which once said the database itself enforced the boundary twice in one sentence.
 */
const BOUNDARY_COPY = { ...LISTINGS, azureDescription: "deploy/azure/listing/description.html" } as const;

describe("no listing says the database itself refuses the agent's writes", () => {
  for (const [name, path] of Object.entries(BOUNDARY_COPY)) {
    test(`${name} states the boundary without making it the database's`, () => {
      // True of the SQL engines and false of the others agent mode executes on: on Kubernetes Studio's request
      // allowlist and the identity's RBAC bound a run, and on MongoDB the connection's user does, proven at open,
      // behind Studio's command fence (each package's manifest states its boundary in its `agentExecution` reason).
      // "Under the read-only boundary documented for each engine" stays true as the list grows. The listings wrap their lines, so a phrase split by a line break is matched too.
      expect(submittedCopy(path).replace(/\s+/g, " ")).not.toMatch(
        /the database itself (enforces|proved)|the database, not the IDE/i,
      );
    });
  }
});

describe("no listing claims the agent never runs what it recommends", () => {
  for (const [name, path] of Object.entries(LISTINGS)) {
    test(`${name} keeps the drafts/recommends distinction`, () => {
      // A run that may read data can run the rewrite it recommends, as a read, before it
      // recommends it (`recommendedQuery` in `turn-queries.ts`). The true form is that an agent
      // which only suggests "executes nothing it DRAFTS". "never writes" / "read-only" stay
      // accurate and are enough.
      expect(submittedCopy(path)).not.toMatch(/\bwhat it recommends\b|\bnothing it recommends\b/i);
    });
  }
});

/**
 * The storage mode the chart actually installs with, read from the chart rather than
 * restated here. The overlay is copy about THIS chart, so its "by default" sentences are
 * checkable against `values.yaml` in a way the other five listings' are not: the Azure and
 * DigitalOcean images configure SQLite themselves, and a chart-derived rule applied to them
 * would fail true copy.
 *
 * The chart's fourth mode, libredb, is left out: the checker ignores case, so it would read
 * the product's own name in "LibreDB Studio ... by default" as that mode.
 */
const STORAGE_MODES = ["local", "sqlite", "postgres"];

const CHART_STORAGE_DEFAULT = ((): string => {
  const values = readFileSync(join(REPO_ROOT, "charts/libredb-studio/values.yaml"), "utf8");
  const declared = /^\s*storageProvider:\s*"([a-z]+)"/m.exec(values)?.[1];
  // Thrown rather than defaulted. A chart whose default cannot be read is a chart this
  // gate cannot check, and a fallback would turn that into a passing test.
  if (!declared) {
    throw new Error("charts/libredb-studio/values.yaml: config.storageProvider is unreadable");
  }
  return declared;
})();

/** The storage mode a sentence calls the default, if it names one. */
function storageDefaultsClaimed(copy: string): string[] {
  return STORAGE_MODES.filter((mode) => new RegExp(`${mode}[^.]*\\bby default\\b`, "i").test(copy));
}

describe("the Rancher overlay names no storage default the chart does not set", () => {
  test("the chart's default is one of the modes, and the checker sees a wrong one", () => {
    // Without both halves the assertion below passes on a chart default nothing recognises
    // and on a checker that matches nothing.
    expect(STORAGE_MODES).toContain(CHART_STORAGE_DEFAULT);
    // The sentence that reached rancher/partner-charts#1168, verbatim. `values.yaml` sets
    // `config.storageProvider: "local"`; the copy promoted the SQLite mode to the default.
    expect(
      storageDefaultsClaimed(
        "Runs entirely on your own infrastructure with SQLite storage by default, so no external database is required to operate the IDE itself.",
      ),
    ).toEqual(["sqlite"]);
  });

  test("the submitted overlay claims only the chart's default, if any", () => {
    for (const mode of storageDefaultsClaimed(submittedCopy(LISTINGS.rancherAppReadme))) {
      expect(mode).toBe(CHART_STORAGE_DEFAULT);
    }
  });
});

describe("no listing promises that a run hands a statement to the editor", () => {
  test.each(Object.entries(LISTINGS))("%s", (_, path) => {
    // The hand-over went with the panel that offered it (#3891): a query reaches the editor by the person's own press.
    expect(readFileSync(join(REPO_ROOT, path), "utf8")).not.toMatch(/hand-?over/i);
  });
});

describe("the Rancher file's own accuracy gate audits against the corrected claims", () => {
  /**
   * The editorial blockquote, which is the half of the file that is NOT submitted, with its
   * `> ` prefixes and hard wraps flattened: every sentence it must carry is longer than the
   * column it is wrapped at, so matching the raw text would assert on where a line broke.
   */
  const rancher = readFileSync(join(REPO_ROOT, LISTINGS.rancher), "utf8");
  const gate = rancher.slice(0, rancher.indexOf("## Listing facts")).replace(/^> ?/gm, "").replace(/\s+/g, " ");

  test("it names the mechanism that scopes the explanation claim", () => {
    // A gate that repeats a corrected claim is worse than no gate: it certifies the
    // defect. So it has to point at the thing that decides, not at a remembered answer.
    expect(gate).toContain("explainFormat");
    expect(gate).toContain("BottomPanel.tsx");
  });

  test("it records why 'executes nothing it recommends' is an overclaim", () => {
    expect(gate).toContain("turn-queries.ts");
    expect(gate).toContain("permission-labels.ts");
    expect(gate).toMatch(/drafts/);
  });
});

/**
 * The buyer-facing copy of every channel whose provisioning writes `AUTH_COOKIE_SECURE=false`
 * unconditionally, keyed to the script that writes it.
 *
 * Both entries ship the same shape: a bare VM with no name of its own, reached over plain
 * HTTP at `:3000`, where the browser would otherwise discard the Secure cookie and login
 * would loop while every health probe passed. The override is the only thing that makes
 * login work there, and its cost is that the session cookie travels in cleartext - which is
 * a fact about the product the buyer is entitled to read BEFORE deploying, not after.
 *
 * `usage-instructions.md` and not `listing-fields.md` for AWS: the disclosure lives in the
 * usage instructions, and that file was in no gate at all, so it could have been deleted
 * without a single test turning red.
 */
const PLAIN_HTTP_CHANNELS = {
  digitalocean: {
    provisioner: "deploy/digitalocean/droplet/files/var/lib/cloud/scripts/per-instance/99-libredb-first-boot.sh",
    copy: LISTINGS.digitalocean,
  },
  aws: {
    provisioner: "deploy/aws/ami/files/usr/local/sbin/libredb-firstboot",
    copy: "deploy/aws/listing/usage-instructions.md",
  },
} as const;

/**
 * A provisioning script that writes the override UNCONDITIONALLY, which is what obliges the
 * channel to disclose it.
 *
 * Anchored to the start of a line, with the `printf` form AWS uses admitted. That anchor is
 * the whole discriminator: Azure writes the same assignment guarded by
 * `if [ "$SITE_ADDRESS" = ":80" ]`, so its line starts with `if` and it is correctly left
 * out - its plain-HTTP mode is opt-in and its README documents it where the operator picks
 * the mode. A reformat that moved Azure's assignment to its own line would pull it INTO the
 * set and fail this gate, which is the safe direction: the fix is then to disclose it or to
 * record the exemption here, and neither is silent.
 */
const WRITES_OVERRIDE_UNCONDITIONALLY = /^[ \t]*(?:printf ')?AUTH_COOKIE_SECURE=false/m;

/** Every shell script under `deploy/`, at any depth, extensionless ones included. */
function deployScripts(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return deployScripts(full);
    return /\.(sh|bash)$/.test(entry) || !entry.includes(".") ? [full] : [];
  });
}

/**
 * A repo-relative path with POSIX separators, so the discovered set reads the same on
 * Windows, where `join` produces `\` and the mapped paths below would never match.
 */
const repoRelative = (full: string): string => relative(REPO_ROOT, full).split(sep).join("/");

/** The provisioners that write the override, as repo-relative paths. */
const plainHttpProvisioners: string[] = deployScripts(join(REPO_ROOT, "deploy"))
  .filter((file) => WRITES_OVERRIDE_UNCONDITIONALLY.test(readFileSync(file, "utf8")))
  .map(repoRelative)
  .sort();

describe("every plain-HTTP channel discloses the cleartext cookie in its listing", () => {
  test("the discovered provisioner set is real and matches the mapped channels", () => {
    // Without this the two assertions below could both pass on an empty discovery: a regex
    // that matched nothing would make the completeness check vacuous, and a map read
    // straight from the same regex would agree with itself.
    expect(plainHttpProvisioners.length).toBeGreaterThan(0);
    expect(plainHttpProvisioners).toEqual(
      Object.values(PLAIN_HTTP_CHANNELS)
        .map((c) => c.provisioner)
        .sort(),
    );
  });

  test("the regex reads Azure's guarded write as conditional, not unconditional", () => {
    // The distinction the whole gate rests on, pinned against both real forms rather than
    // against a sentence about them.
    expect(
      WRITES_OVERRIDE_UNCONDITIONALLY.test(
        `if [ "$SITE_ADDRESS" = ":80" ]; then printf 'AUTH_COOKIE_SECURE=false\\n'; fi`,
      ),
    ).toBe(false);
    expect(WRITES_OVERRIDE_UNCONDITIONALLY.test("    printf 'AUTH_COOKIE_SECURE=false\\n'")).toBe(true);
    expect(WRITES_OVERRIDE_UNCONDITIONALLY.test("AUTH_COOKIE_SECURE=false")).toBe(true);
  });

  for (const [name, channel] of Object.entries(PLAIN_HTTP_CHANNELS)) {
    test(`${name} still writes the override, so the disclosure is still owed`, () => {
      // Binds the two halves. A channel that gains TLS and drops the override should fail
      // here and have its disclosure revisited, rather than keep a warning that is no
      // longer true.
      expect(readFileSync(join(REPO_ROOT, channel.provisioner), "utf8")).toMatch(WRITES_OVERRIDE_UNCONDITIONALLY);
    });

    test(`${name} discloses it in the copy the buyer reads`, () => {
      const copy = submittedCopy(channel.copy);
      expect(copy).toContain("AUTH_COOKIE_SECURE");
      // Naming the variable is not the disclosure: the buyer has to be told what it costs.
      expect(copy).toMatch(/cleartext|unencrypted|not encrypted/i);
    });
  }
});
