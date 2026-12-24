import { CircleCheck, CircleX, type LucideIcon, TriangleAlert } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { type AdminSettings, changesOf } from "@/hooks/use-admin-settings";
import { type ModelTestView, useModelTest } from "@/hooks/use-model-test";
import type { ModelTestResult, SettingsRecord } from "@/lib/settings/answer";
import { cn } from "@/lib/utils";
import type { EditedRow } from "./SettingField";
import { LoadAgain } from "./SettingsNotices";

interface Verdict {
  readonly word: string;
  readonly tone: string;
  readonly Sign: LucideIcon;
}

const FAILED: Verdict = { word: "Failed", tone: "text-danger", Sign: CircleX };
/** Every other result is a failure. */
const WORKS: Partial<Record<ModelTestResult, Verdict>> = {
  ready: { word: "Works", tone: "text-success", Sign: CircleCheck },
  "no-tools": { word: "Works with a limit", tone: "text-warning", Sign: TriangleAlert },
};

const CANCELLED = {
  asked: "The test was cancelled.",
  changed: "The test was cancelled, because the settings changed.",
};

function VerdictLine({ verdict, sentence }: { verdict: Verdict; sentence: string }) {
  const { word, tone, Sign } = verdict;
  return (
    <p className={cn("flex items-start gap-2 text-sm", tone)}>
      <Sign aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">
        <span className="sr-only">{`${word}: `}</span>
        {sentence}
      </span>
    </p>
  );
}

/** What the page shows once the settings were read again. */
function readSentence({ state, version, by, sentence }: SettingsRecord): string {
  if (sentence !== null) return sentence;
  if (state !== "applied") return "The settings were read again.";
  return by === null ? `Version ${version} is shown now.` : `Version ${version}, saved by ${by}, is shown now.`;
}

/** What became of the test. `beside` says how the tested values stand to the page, where the model works with them. */
function Outcome({ view, beside, record }: { view: ModelTestView; beside: string; record: SettingsRecord }) {
  switch (view.kind) {
    case "idle":
      return null;
    case "running":
      return (
        <p className="text-sm text-fg-secondary">Testing. A model that has to be loaded first can take a minute.</p>
      );
    case "cancelled":
      return <p className="text-sm text-fg-secondary">{CANCELLED[view.because]}</p>;
    case "answered": {
      const { result, sentence } = view.answer;
      const works = WORKS[result];
      return <VerdictLine verdict={works ?? FAILED} sentence={works ? `${sentence}${beside}` : sentence} />;
    }
    case "failed":
      return <VerdictLine verdict={FAILED} sentence={view.sentence} />;
    case "read-again":
      return <p className="text-sm break-words text-fg-secondary">{readSentence(record)}</p>;
  }
}

/**
 * Ends the test. It goes away with the test, however that ended, and hands the keyboard to `backTo` if it has it then.
 * The page stays where it is, because a test can take longer than a person looks at it.
 */
function Cancel({ backTo, onClick }: { backTo: string; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const cancel = button.current;
    // Runs before the button leaves the page, so it still has the keyboard here.
    return () => {
      if (document.activeElement === cancel) document.getElementById(backTo)?.focus({ preventScroll: true });
    };
  }, [backTo]);
  return (
    <Button ref={button} type="button" variant="ghost" size="sm" className="text-fg-secondary" onClick={onClick}>
      Cancel
    </Button>
  );
}

/**
 * Test connection: asks the model once with what a save of the card would leave, before anything is saved. Where the
 * page cannot be changed it asks the model that is in use.
 */
export function ModelTest({
  settings,
  edit,
  isOff,
  record,
}: {
  settings: readonly EditedRow[];
  edit: AdminSettings;
  isOff: boolean;
  record: SettingsRecord;
}) {
  const typed = changesOf(edit.drafts, settings);
  const hasTyped = Object.keys(typed.set).length + typed.unset.length > 0;
  const names = settings.map(({ name }) => name);
  const shown = settings.map(({ value, lockedBy }) => ({ value, lockedBy }));
  const test = useModelTest(
    { change: isOff ? { set: {}, unset: [] } : typed, version: record.version, shown },
    (failure) => edit.takeRefusal(failure, names),
  );
  const isRunning = test.view.kind === "running";
  const id = useId();

  let beside = "";
  if (hasTyped) {
    beside = isOff
      ? " This is the model Studio uses now, without what you typed on the page."
      : " Nothing is saved yet.";
  }

  function start() {
    if (edit.saving) return;
    void test.run();
  }

  async function readAgain() {
    if (edit.saving) return;
    // Load again goes away with the refusal.
    document.getElementById(id)?.focus({ preventScroll: true });
    test.forget();
    if (await edit.readAgain(names)) test.sayReadAgain();
  }

  return (
    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex shrink-0 items-center gap-2">
        <Button
          id={id}
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={isRunning || edit.saving}
          className="border-hairline-strong dark:border-hairline-strong text-fg-secondary aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={start}
        >
          {isRunning && <Spinner aria-hidden />}
          Test connection
        </Button>
        {isRunning && <Cancel backTo={id} onClick={test.cancel} />}
      </div>
      {/* There before its first sentence, because a screen reader reads out only what appears in a region it knows. */}
      <div aria-live="polite" className="min-w-0 flex-1 empty:absolute">
        <Outcome view={test.view} beside={beside} record={record} />
      </div>
      {test.view.kind === "failed" && test.view.isOutdated && (
        <LoadAgain isBusy={edit.saving} onClick={() => void readAgain()} />
      )}
    </div>
  );
}
